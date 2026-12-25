import { Request, Response, Router } from 'express';
import {
  asyncHandler,
  decodeBase64Payload,
  getValidatedBody,
  getValidatedQuery,
  sendError,
  v,
  validateBody,
  validateQuery,
  type InferSchema
} from './routeUtils.js';
import type { Schema } from './validation.js';
import {
  getAllTenders,
  getTenderById,
  tenderExists,
  updateTenderStatus,
  recordTrackedDelete,
  recordTriageDecision,
  updateTenderNotes,
  updateTenderResultDate,
  toggleTenderBookmark,
  markTenderViewed,
  updateTenderFields,
  createManualTender,
  getMatchTracks,
  deleteTenders,
  getPortalTenderSummary,
  getTenderBidTeam,
  setTenderBidTeam,
  getAgencyHistorySummary,
  isAutoPrepareOnTrackEnabled
} from '../db/index.js';
import { confirmTenderDate } from '../db/repositories/dateReadingsRepo.js';
import { getDefaultRuntimeContext, type RuntimeContext } from '../runtime/context.js';
import { isPostSubmissionStatus, isPreSubmissionStatus, TENDER_STATUSES } from '../../shared/types.js';
import { TRIAGE_SOURCES } from '../../shared/triageTypes.js';
import { matchTracks } from '../domain/trackMatcher.js';
import { formatClosingDate } from '../domain/dateParser.js';
import { normalizeExtractedDate } from '../domain/dateParser.js';
import { saveManualDossier } from '../services/dossierManager.js';
import { extractSingleOpportunityFromUrl } from '../scrapers/singleOpportunityExtractor.js';
import { analyzeTenderComplianceGaps } from '../services/gapAnalyzer.js';
import { asErrorLike, reportIgnoredError } from '../../shared/errors.js';
import { registerTenderDocumentRoutes } from './tenderDocumentRoutes.js';
import { registerBidFolderRoutes } from './tenderBidFolderRoutes.js';
import { registerFilteredTenderRoutes } from './tenderFilteredRoutes.js';
import { registerFitTenderRoutes } from './tenderFitRoutes.js';
import { registerTenderChatRoutes } from './tenderChatRoutes.js';
import { registerEligibilityRoutes } from './tenderEligibilityRoutes.js';
import { registerBidControlRoutes } from './tenderBidControlRoutes.js';
import {
  outcomeDetailsSchema,
  outcomeProblem,
  recordOutcomeOfMove,
  registerOutcomeRoutes
} from './tenderOutcomeRoutes.js';
import { defaultBidFolderSync } from '../services/bidFolderSync.js';
import { prepareBidWorkspace } from '../services/bidPrepService.js';
import { seedTenderChecklist } from '../services/bidChecklistService.js';
import { seedTenderMilestones } from '../services/bidMilestonesService.js';

const listTendersQuerySchema = v.object({
  track: v.optional(v.string()),
  portal: v.optional(v.string()),
  portalId: v.optional(v.string()),
  status: v.optional(v.string()),
  search: v.optional(v.string()),
  bookmarkedOnly: v.optional(v.queryBoolean()),
  corrigendumOnly: v.optional(v.queryBoolean()),
  unreadOnly: v.optional(v.queryBoolean()),
  excludeExpired: v.optional(v.queryBoolean()),
  limit: v.optional(v.number({ coerce: true, integer: true, min: 1, max: 1000 })),
  fields: v.optional(v.oneOf(['full', 'summary'] as const))
});

const deleteTenderSchema = v.object({
  reason: v.nullish(v.string({ trim: true, maxLength: 500 }))
});

const updateStatusSchema = v.object({
  status: v.oneOf(TENDER_STATUSES, {
    requiredMessage: 'Status is required',
    invalidMessage: raw => `Invalid status: "${String(raw)}". Must be one of: ${TENDER_STATUSES.join(', ')}`
  }),
  notes: v.nullish(v.string()),
  pass_reason: v.nullish(v.string({ trim: true, maxLength: 500 })),
  outcome_details: v.nullish(outcomeDetailsSchema),
  // Optional Inbox context for the Track/Pass decision log; never changes the move itself.
  source: v.optional(v.oneOf(TRIAGE_SOURCES)),
  priority_score: v.nullish(v.number({ min: 0, max: 100 })),
  was_top_pick: v.optional(v.boolean())
});

const updateNotesSchema = v.object({
  notes: v.nullish(v.string())
});

const updateResultDateSchema = v.object({
  date: v.nullish(v.isoOrParsableDate('Invalid date'))
});

const updateViewedSchema = v.object({
  viewed: v.optional(v.boolean())
});

const externalHttpUrlSchema = v.externalHttpUrl({
  requiredMessage: 'direct_url must be a valid http(s) URL'
});

const optionalExternalUrlOrHash: Schema<string | null | undefined> = (input, field = 'direct_url') => {
  if (input === undefined || input === null) {
    return { ok: true, value: input };
  }
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed || trimmed === '#') {
      return { ok: true, value: trimmed };
    }
  }
  return externalHttpUrlSchema(input, field);
};

const updateTenderSchema = v.object({
  title: v.nullish(v.string()),
  organization: v.nullish(v.string()),
  reference_no: v.nullish(v.string()),
  closing_date: v.nullish(v.string()),
  estimated_value: v.nullish(v.string()),
  description: v.nullish(v.string()),
  direct_url: optionalExternalUrlOrHash,
  location: v.nullish(v.string())
});

const manualAttachmentSchema = v.object({
  base64Data: v.optional(v.nonEmptyString()),
  dataBase64: v.optional(v.nonEmptyString()),
  filename: v.optional(v.string({ trim: true })),
  mimeType: v.optional(v.string({ trim: true })),
  label: v.optional(v.string({ trim: true }))
});

const updateBidTeamSchema = v.object({
  members: v.array(
    v.object({
      company_id: v.nonEmptyString('company_id is required'),
      role: v.oneOf(['lead', 'jv_partner'] as const)
    })
  )
});

const extractUrlSchema = v.object({
  url: v.externalHttpUrl({ requiredMessage: 'Valid external http(s) URL is required' })
});

const createManualTenderSchema = v.object({
  title: v.nonEmptyString('Title is required'),
  organization: v.nullish(v.string()),
  reference_no: v.nullish(v.string()),
  portal_name: v.nullish(v.string()),
  direct_url: optionalExternalUrlOrHash,
  closing_date: v.nullish(v.string()),
  estimated_value: v.nullish(v.string()),
  location: v.nullish(v.string()),
  description: v.nullish(v.string()),
  attachment: v.nullish(manualAttachmentSchema),
  fileBase64: v.nullish(v.string()),
  filename: v.nullish(v.string()),
  mimeType: v.nullish(v.string())
});

export function createTendersRouter(ctx: RuntimeContext = getDefaultRuntimeContext()): Router {
  const router = Router();

  // 1. Tenders Listing & Filtering
  router.get(
    '/',
    validateQuery(listTendersQuerySchema),
    asyncHandler(async (_req, res) => {
      const query = getValidatedQuery<InferSchema<typeof listTendersQuerySchema>>(res);
      const tenders = getAllTenders({
        track: query.track,
        portalId: query.portal || query.portalId,
        status: query.status,
        search: query.search,
        bookmarkedOnly: query.bookmarkedOnly,
        corrigendumOnly: query.corrigendumOnly,
        unreadOnly: query.unreadOnly,
        excludeExpired: query.excludeExpired,
        limit: query.limit,
        fields: query.fields
      });
      res.json(tenders);
    })
  );

  router.get(
    '/portal-summary',
    asyncHandler(async (_req, res) => {
      const summary = getPortalTenderSummary();
      res.json(summary);
    })
  );

  router.post(
    '/extract-url',
    validateBody(extractUrlSchema),
    asyncHandler(async (req, res) => {
      const { url } = getValidatedBody<InferSchema<typeof extractUrlSchema>>(res, req);
      const result = await extractSingleOpportunityFromUrl(url);
      if (!result.ok) {
        return sendError(
          res,
          result.status,
          result.error,
          result.status === 400 ? 'BAD_REQUEST' : 'UNPROCESSABLE_ENTITY'
        );
      }
      res.json({ success: true, extracted: result.extracted });
    })
  );

  registerBidFolderRoutes(router);
  registerFilteredTenderRoutes(router);
  registerFitTenderRoutes(router);
  registerTenderChatRoutes(router);
  registerEligibilityRoutes(router);
  registerBidControlRoutes(router);
  registerOutcomeRoutes(router);

  router.get('/:id', (req, res) => {
    const tender = getTenderById(req.params.id);
    if (!tender) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    res.json(tender);
  });

  // Upgrade 5.2: prior tenders and our outcomes with the same procuring agency
  router.get('/:id/agency-history', (req, res) => {
    const tender = getTenderById(req.params.id);
    if (!tender) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    res.json(getAgencyHistorySummary(tender.organization, tender.id));
  });

  router.delete('/:id', validateBody(deleteTenderSchema), (req, res) => {
    const before = getTenderById(req.params.id);
    if (!before) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    const body = getValidatedBody<InferSchema<typeof deleteTenderSchema>>(res, req);
    const deleteReason = body.reason?.trim() || undefined;
    if (isPostSubmissionStatus(before.pipeline_status) && !deleteReason) {
      return sendError(
        res,
        400,
        `A reason is required to delete a ${before.pipeline_status} bid.`,
        'VALIDATION_ERROR',
        [{ field: 'reason', message: `A reason is required to delete a ${before.pipeline_status} bid.` }]
      );
    }
    const result = deleteTenders([req.params.id], 'user', { userNote: deleteReason });
    if (result.deletedCount > 0) {
      recordTrackedDelete(before, deleteReason ?? null);
      void defaultBidFolderSync.onTenderDeleted(before).catch(err => reportIgnoredError('BidFolders', err));
    }
    res.json({ success: true, deleted: result.deletedCount, id: req.params.id });
  });

  // 2. Status & Pipeline Updates
  router.patch('/:id/status', validateBody(updateStatusSchema), (req, res) => {
    const body = getValidatedBody<InferSchema<typeof updateStatusSchema>>(res, req);
    const { status, notes } = body;
    const badResult = outcomeProblem(body.outcome_details);
    if (badResult) return sendError(res, 400, badResult, 'VALIDATION_ERROR');
    const before = getTenderById(req.params.id);
    if (!before) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    if (isPostSubmissionStatus(before.pipeline_status) && status === 'Passed') {
      return sendError(
        res,
        400,
        `Cannot move a ${before.pipeline_status} bid to Passed. Delete it permanently instead if it needs to be removed.`,
        'BAD_REQUEST'
      );
    }
    const success = updateTenderStatus(
      req.params.id,
      status,
      notes ?? undefined,
      undefined,
      body.pass_reason ?? undefined
    );
    if (!success) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    const after = getTenderById(req.params.id);
    recordOutcomeOfMove(req.params.id, status, body.outcome_details);
    // Best-effort learning log (Track / Pass / Drop / Watch / restore); a logging failure never fails the move.
    recordTriageDecision(before, status, {
      source: body.source,
      priority_score: body.priority_score,
      was_top_pick: body.was_top_pick,
      pass_reason: status === 'Passed' ? body.pass_reason?.trim() || body.notes?.trim() || null : null
    });
    // OneDrive bid folder follows the stage in the background; a folder problem never blocks tracking.
    void defaultBidFolderSync.onStatusChanged(req.params.id).catch(err => reportIgnoredError('BidFolders', err));
    if (status === 'Planned' || status === 'Preparing Bid') {
      try {
        seedTenderChecklist(req.params.id);
        seedTenderMilestones(req.params.id);
      } catch (err) {
        reportIgnoredError('BidControlSeed', err);
      }
    }
    // Opt-in one-click bid prep when moving into a pre-submission stage from outside the pipeline.
    const isTrackedStage = isPreSubmissionStatus(status);
    const wasTrackedStage = isPreSubmissionStatus(before.pipeline_status);
    if (isTrackedStage && !wasTrackedStage && isAutoPrepareOnTrackEnabled()) {
      void prepareBidWorkspace(req.params.id).catch(err => reportIgnoredError('BidPrep', err));
    }
    res.json({ success: true, status, status_notes: after?.status_notes ?? before.status_notes });
  });

  router.patch('/:id/notes', validateBody(updateNotesSchema), (req, res) => {
    const { notes } = getValidatedBody<InferSchema<typeof updateNotesSchema>>(res, req);
    const normalizedNotes = notes ?? '';
    const success = updateTenderNotes(req.params.id, normalizedNotes);
    if (!success) {
      return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    }
    res.json({ success: true, notes: normalizedNotes });
  });

  router.patch('/:id/result-date', validateBody(updateResultDateSchema), (req, res) => {
    const { date } = getValidatedBody<InferSchema<typeof updateResultDateSchema>>(res, req);
    const normalizedDate = date ?? null;
    if (!updateTenderResultDate(req.params.id, normalizedDate)) {
      return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    }
    res.json({ success: true, result_expected_date: normalizedDate });
  });

  router.patch('/:id/bookmark', (req, res) => {
    const result = toggleTenderBookmark(req.params.id);
    if (!result.success) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    res.json(result);
  });

  router.patch('/:id/viewed', validateBody(updateViewedSchema), (req, res) => {
    const body = getValidatedBody<InferSchema<typeof updateViewedSchema>>(res, req);
    const viewed = body.viewed ?? true;
    const success = markTenderViewed(req.params.id, viewed);
    if (!success) {
      return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    }
    res.json({ success: true, viewed: viewed ? 1 : 0 });
  });

  registerTenderDocumentRoutes(router, ctx);

  router.patch('/:id', validateBody(updateTenderSchema), (req, res) => {
    const existing = getTenderById(req.params.id);
    if (!existing) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');

    const body = getValidatedBody<InferSchema<typeof updateTenderSchema>>(res, req);
    const updates: Parameters<typeof updateTenderFields>[1] = {};

    if (body.title !== undefined) updates.title = (body.title ?? '').trim() || existing.title;
    if (body.organization !== undefined)
      updates.organization = (body.organization ?? '').trim() || existing.organization;
    if (body.reference_no !== undefined) updates.reference_no = body.reference_no?.trim() || null;
    if (body.estimated_value !== undefined) updates.estimated_value = body.estimated_value?.trim() || null;
    if (body.description !== undefined) updates.description = body.description ?? '';
    if (body.direct_url !== undefined) updates.direct_url = (body.direct_url ?? '').trim() || existing.direct_url;
    if (body.location !== undefined) updates.location = body.location?.trim() || null;
    if (body.closing_date !== undefined) {
      const rawClosing = body.closing_date?.trim() || '';
      if (rawClosing) {
        const parsedIso = normalizeExtractedDate(rawClosing);
        if (!parsedIso) {
          return sendError(res, 400, 'closing_date must be a valid parsable date', 'VALIDATION_ERROR');
        }
        updates.closing_date = parsedIso;
        updates.closing_date_formatted = formatClosingDate(parsedIso);
      } else {
        updates.closing_date = null;
        updates.closing_date_formatted = formatClosingDate(null);
      }
    }

    const tender = updateTenderFields(existing.id, updates);
    // A date the operator typed settles it (UP-6).
    if (body.closing_date !== undefined) confirmTenderDate(existing.id);
    res.json({ success: true, tender });
  });

  router.post('/', validateBody(createManualTenderSchema), (req, res) => {
    const body = getValidatedBody<InferSchema<typeof createManualTenderSchema>>(res, req);
    const orgName = body.organization?.trim() || 'Not Specified';
    const rawClosing = body.closing_date?.trim() || '';
    const parsedClosing = rawClosing ? normalizeExtractedDate(rawClosing) : null;
    if (rawClosing && !parsedClosing) {
      return sendError(res, 400, 'closing_date must be a valid parsable date', 'VALIDATION_ERROR');
    }
    const activeTracks = getMatchTracks();
    const { matchedTracks, matchedKeywords, matchScore } = matchTracks(
      {
        title: body.title,
        organization: orgName,
        referenceNo: body.reference_no?.trim() || undefined,
        description: body.description?.trim() || '',
        directUrl: body.direct_url?.trim() || '#'
      },
      activeTracks
    );

    let created = createManualTender({
      title: body.title,
      organization: orgName,
      reference_no: body.reference_no?.trim() || null,
      portal_name: body.portal_name?.trim() || 'Manual Entry',
      direct_url: body.direct_url?.trim() || '#',
      closing_date: parsedClosing,
      closing_date_formatted: formatClosingDate(parsedClosing),
      estimated_value: body.estimated_value?.trim() || null,
      location: body.location?.trim() || 'Pakistan',
      description: body.description?.trim() || '',
      domain_tracks: matchedTracks,
      matched_keywords: Array.from(new Set(matchedKeywords)),
      match_score: matchScore || 80
    });

    const attachBase64 =
      body.attachment?.base64Data || body.attachment?.dataBase64 || body.fileBase64?.trim() || undefined;
    if (attachBase64) {
      const buffer = decodeBase64Payload(attachBase64);
      const doc = saveManualDossier(
        created.id,
        body.attachment?.filename || body.filename?.trim() || 'notice.png',
        buffer,
        body.attachment?.label || body.filename?.trim() || 'Tender Notice',
        body.attachment?.mimeType || body.mimeType?.trim() || undefined
      );
      created = updateTenderFields(created.id, { cached_dossiers: [doc] }) || created;
    }

    res.status(201).json({ success: true, tender: created });
  });

  // Phase 4: Bid Team (Lead + JV) & Compliance Gap Analysis
  router.get('/:id/bid-team', (req: Request, res: Response) => {
    if (!tenderExists(req.params.id)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    res.json({ members: getTenderBidTeam(req.params.id) });
  });

  router.put('/:id/bid-team', validateBody(updateBidTeamSchema), (req: Request, res: Response) => {
    if (!tenderExists(req.params.id)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    const { members } = getValidatedBody<InferSchema<typeof updateBidTeamSchema>>(res, req);
    try {
      const updated = setTenderBidTeam(req.params.id, members);
      res.json({ success: true, members: updated });
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      if (typeof err?.message === 'string' && err.message.startsWith('Unknown company_id')) {
        return sendError(res, 400, err.message, 'VALIDATION_ERROR');
      }
      throw err;
    }
  });

  router.post(
    '/:id/gaps',
    asyncHandler(async (req: Request, res: Response) => {
      if (!tenderExists(req.params.id)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
      const report = await analyzeTenderComplianceGaps(req.params.id);
      if (!report) return sendError(res, 500, 'Could not generate compliance gap report', 'INTERNAL_ERROR');
      res.json({ success: true, gap_report: report, tender: getTenderById(req.params.id) });
    })
  );

  return router;
}
