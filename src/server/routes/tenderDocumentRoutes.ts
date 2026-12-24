/** Tender document and AI endpoints (analyze, refresh, fetch/retry documents, review confirm, manual attachments) of the tenders router. */
import { Router } from 'express';
import {
  asyncHandler,
  decodeBase64Payload,
  getValidatedBody,
  sendError,
  v,
  validateBody,
  type InferSchema
} from './routeUtils.js';
import {
  getTenderById,
  tenderExists,
  updateTenderFields,
  clearTenderReviewFlag,
  requeueFailedJobs,
  refreshTenderDocFetchStatus,
  getPortalById,
  retryMissingDocuments
} from '../db/index.js';
import { recordDateReading } from '../db/repositories/dateReadingsRepo.js';
import type { RuntimeContext } from '../runtime/context.js';
import { analyzeTenderById, fetchDocumentsForTender } from '../scrapers/tenderAnalysis.js';
import { parseDateString, formatClosingDate } from '../domain/dateParser.js';
import { normalizeExtractedDate } from '../domain/dateParser.js';
import { saveManualDossier } from '../services/dossierManager.js';
import { extractTenderFromImage, hasTextAiEngine } from '../services/ocrService.js';
import { hasAnyVisionEngineConfigured } from '../services/visionAiClient.js';

const EXPIRED_MESSAGE = 'Deadline has passed: tender removed from the Inbox.';

const fetchDocumentsSchema = v.object({
  forceRefresh: v.optional(v.boolean())
});

const retryMissingSchema = v.object({
  portalId: v.string({ trim: true })
});

const reviewTenderSchema = v.object({
  action: v.oneOf(['confirm'] as const, {
    requiredMessage: 'Unsupported review action. Use { "action": "confirm" }.',
    invalidMessage: () => 'Unsupported review action. Use { "action": "confirm" }.'
  })
});

const addAttachmentSchema = v.object(
  {
    filename: v.optional(v.string({ trim: true })),
    mimeType: v.optional(v.string({ trim: true })),
    base64Data: v.optional(v.nonEmptyString()),
    dataBase64: v.optional(v.nonEmptyString()),
    label: v.optional(v.string({ trim: true })),
    runAi: v.optional(v.boolean()),
    clientDocument: v.optional(v.boolean())
  },
  {
    refine: val =>
      !val.base64Data && !val.dataBase64 ? [{ field: 'base64Data', message: 'base64Data is required' }] : null
  }
);

export function registerTenderDocumentRoutes(router: Router, ctx: RuntimeContext): void {
  // 3. On-Demand Tender AI Analysis & Live Refresh
  // When analysis finds the deadline has passed, the tender is auto-expired (deleted). Report that
  // explicitly so the Inbox removes the row, rather than a 404 that left a ghost row behind.
  router.post(
    '/:id/analyze',
    asyncHandler(async (req, res) => {
      if (!hasTextAiEngine('tender_summary')) {
        return sendError(
          res,
          400,
          'No AI is connected for tender summaries. Add a key in Settings & data > AI Tools.',
          'BAD_REQUEST'
        );
      }
      if (!tenderExists(req.params.id)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
      const tender = await analyzeTenderById(req.params.id);
      if (!tender) return res.json({ success: true, expired: true, id: req.params.id, message: EXPIRED_MESSAGE });
      res.json({ success: true, tender, message: 'Tender summarized with AI.' });
    })
  );

  router.post(
    '/:id/refresh',
    asyncHandler(async (req, res) => {
      if (!tenderExists(req.params.id)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
      const tender = await analyzeTenderById(req.params.id, { forceRefresh: true });
      if (!tender) return res.json({ success: true, expired: true, id: req.params.id, message: EXPIRED_MESSAGE });
      res.json({
        success: true,
        tender,
        message: hasTextAiEngine('tender_summary')
          ? 'Tender information refreshed from portal and summarized with AI.'
          : 'Tender information refreshed from portal.'
      });
    })
  );

  // "Retry all missing" on a portal tile (DR-4): only the portal id comes from the request.
  router.post('/retry-missing-documents', validateBody(retryMissingSchema), (req, res) => {
    const { portalId } = getValidatedBody<InferSchema<typeof retryMissingSchema>>(res, req);
    if (!getPortalById(portalId)) return sendError(res, 404, 'Portal not found', 'NOT_FOUND');
    const result = retryMissingDocuments(portalId);
    res.json({
      success: true,
      ...result,
      message:
        result.requeued > 0
          ? `Retrying documents for ${result.requeued} tender(s) in the background.`
          : 'Nothing to retry for this portal.'
    });
  });

  router.post(
    '/:id/fetch-documents',
    validateBody(fetchDocumentsSchema),
    asyncHandler(async (req, res) => {
      const existing = getTenderById(req.params.id);
      if (!existing) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
      const body = getValidatedBody<InferSchema<typeof fetchDocumentsSchema>>(res, req);
      const forceRefresh = body.forceRefresh !== false;
      const result = await fetchDocumentsForTender(req.params.id, {
        forceRefresh,
        scanState: ctx.scanState
      });
      if (result.expired) {
        return res.json({
          success: true,
          expired: true,
          id: req.params.id,
          newlyFetched: result.newlyFetched,
          message: EXPIRED_MESSAGE
        });
      }
      res.json({
        success: true,
        tender: result.tender,
        dossiers: result.dossiers,
        newlyFetched: result.newlyFetched,
        message:
          result.newlyFetched > 0
            ? `Successfully fetched ${result.newlyFetched} document(s) from portal.`
            : result.dossiers.length > 0
              ? 'Documents already downloaded and up to date.'
              : 'Checked portal; no new documents found.'
      });
    })
  );

  // Operator confirms a tender flagged for review (e.g. a corrigendum moved the deadline earlier).
  router.patch('/:id/review', validateBody(reviewTenderSchema), (req, res) => {
    const existing = getTenderById(req.params.id);
    if (!existing) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    clearTenderReviewFlag(existing.id);
    res.json({ success: true, tender: getTenderById(existing.id) });
  });

  // Re-queue a tender's failed document downloads and run the worker now.
  router.post('/:id/retry-documents', (req, res) => {
    const existing = getTenderById(req.params.id);
    if (!existing) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    const requeued = requeueFailedJobs(existing.id);
    refreshTenderDocFetchStatus(existing.id);
    if (requeued > 0) {
      void ctx
        .drainDocumentQueue({ maxBatches: 3, batchSize: 10 })
        .catch(err => console.warn('[Tenders] Document retry worker error:', err));
    }
    res.json({
      success: true,
      requeued,
      tender: getTenderById(existing.id),
      message: requeued > 0 ? `Retrying ${requeued} document(s) in the background.` : 'No failed documents to retry.'
    });
  });

  router.post(
    '/:id/attachments',
    validateBody(addAttachmentSchema),
    asyncHandler(async (req, res) => {
      const existing = getTenderById(req.params.id);
      if (!existing) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');

      const {
        filename,
        mimeType,
        base64Data,
        dataBase64,
        label,
        runAi = true,
        clientDocument = true
      } = getValidatedBody<InferSchema<typeof addAttachmentSchema>>(res, req);
      const rawBase64 = base64Data || dataBase64!;

      const buffer = decodeBase64Payload(rawBase64);
      const doc = saveManualDossier(
        existing.id,
        filename || 'notice.png',
        buffer,
        label || undefined,
        mimeType || undefined
      );
      // Unticked "Client's document": kept in the app, never copied into the OneDrive 01 folder.
      if (!clientDocument) doc.clientDocument = false;
      const updatedDossiers = [...(Array.isArray(existing.cached_dossiers) ? existing.cached_dossiers : []), doc];

      const fieldUpdates: Parameters<typeof updateTenderFields>[1] = {
        cached_dossiers: updatedDossiers
      };

      let aiExtracted = false;
      if (
        runAi &&
        hasAnyVisionEngineConfigured() &&
        (doc.mimeType.startsWith('image/') || doc.mimeType === 'application/pdf')
      ) {
        const aiRes = await extractTenderFromImage(buffer, doc.mimeType);
        if (aiRes) {
          aiExtracted = true;
          if (aiRes.summaryScope) fieldUpdates.description = aiRes.summaryScope;
          if (aiRes.referenceNo && !existing.reference_no) fieldUpdates.reference_no = aiRes.referenceNo;
          if (aiRes.estimatedValue && !existing.estimated_value) fieldUpdates.estimated_value = aiRes.estimatedValue;
          if (aiRes.closingDateISO) {
            const iso = normalizeExtractedDate(aiRes.closingDateISO) || parseDateString(aiRes.closingDateISO);
            recordDateReading(existing.id, 'primary_doc', doc.label || doc.originalName, iso, { key: doc.sha256 });
            if (iso && !existing.closing_date) {
              fieldUpdates.closing_date = iso;
              fieldUpdates.closing_date_formatted = aiRes.closingDateFormatted || formatClosingDate(iso);
            }
          }
        }
      }

      const tender = updateTenderFields(existing.id, fieldUpdates);
      res.json({ success: true, tender, attachment: doc, aiExtracted });
    })
  );
}
