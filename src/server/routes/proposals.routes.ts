import { Request, Response, Router } from 'express';
import fs from 'fs';
import path from 'path';
import {
  asyncHandler,
  getValidatedBody,
  getValidatedQuery,
  sendError,
  v,
  validateBody,
  validateQuery,
  type InferSchema
} from './routeUtils.js';
import {
  PROPOSALS_DIR,
  countProposalDraftsByTender,
  getCompanyById,
  getProposalDraftById,
  getTenderBidTeam,
  listCompanies,
  tenderExists,
  listProposalDrafts,
  listProposalSnapshots,
  listRfpForms,
  setTenderBidTeam,
  updateRfpFormStatus
} from '../db/index.js';
import { detectRfpPrescribedFormsWithAi } from '../services/rfpFormsDetector.js';
import {
  approveAndBuildCustomDocument,
  createCustomOutlineDraftWithAi,
  ensureWorkingCopy,
  freezeSubmittedSnapshot,
  generateProposalPack,
  redraftProposalSection
} from '../services/proposalGenerator.js';
import { prepareBidWorkspace } from '../services/bidPrepService.js';
import {
  exportFrozenSnapshotToOneDrive,
  exportProposalDraftToOneDrive,
  ProposalOneDriveExportError,
  tryAutoSaveProposalDraftToOneDrive
} from '../services/proposalOneDriveExport.js';
import { buildTenderStudioPreflight } from '../services/proposal/proposalShared.js';
import { PROCUREMENT_TYPES } from '../domain/proposalNaming.js';
import { promoteDraftToVault } from '../services/vaultCardExtractor.js';
import { promoteDraftToLibrary } from '../services/proposal/promoteToLibrary.js';
import { PROPOSAL_PACK_TYPES } from '../../shared/types.js';
import { asErrorLike } from '../../shared/errors.js';

const updateFormStatusSchema = v.object({
  status: v.oneOf(['include', 'skip', 'manual'] as const, {
    requiredMessage: 'status must be include, skip, or manual'
  })
});

const generatePackSchema = v.object({
  packType: v.oneOf(PROPOSAL_PACK_TYPES, {
    requiredMessage: 'Valid packType is required'
  }),
  customTitle: v.optional(v.string({ trim: true })),
  procurementType: v.optional(v.oneOf(PROCUREMENT_TYPES))
});

const redraftSectionSchema = v.object({
  sectionHeading: v.nonEmptyString('sectionHeading is required'),
  instructions: v.nonEmptyString('instructions is required'),
  currentText: v.optional(v.string())
});

const createOutlineSchema = v.object({
  title: v.nonEmptyString('title is required'),
  topic: v.nonEmptyString('topic is required')
});

const approveOutlineSchema = v.object({
  outline: v.optional(
    v.array(
      v.object({
        heading: v.nonEmptyString('heading is required'),
        notes: v.string()
      })
    )
  )
});

const prepareBidSchema = v.object({
  force: v.optional(v.boolean()),
  includeTechnicalPack: v.optional(v.boolean())
});

const downloadQuerySchema = v.object({
  kind: v.optional(v.oneOf(['docx', 'working', 'xlsx'] as const))
});

const updateStudioBidTeamSchema = v.object({
  leadCompanyId: v.nullish(v.string({ trim: true })),
  jvPartnerIds: v.optional(v.array(v.string({ trim: true })))
});

export function createProposalsRouter(): Router {
  const router = Router();

  // Registered before /:tenderId so it is not read as a tender id.
  router.get('/draft-counts', (_req: Request, res: Response) => {
    res.json({ counts: countProposalDraftsByTender() });
  });

  router.get('/:tenderId', (req: Request, res: Response) => {
    if (!tenderExists(req.params.tenderId)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    res.json({
      forms: listRfpForms(req.params.tenderId),
      drafts: listProposalDrafts(req.params.tenderId),
      snapshots: listProposalSnapshots(req.params.tenderId),
      bidTeam: getTenderBidTeam(req.params.tenderId),
      companies: listCompanies(),
      preflight: buildTenderStudioPreflight(req.params.tenderId)
    });
  });

  router.put('/:tenderId/bid-team', validateBody(updateStudioBidTeamSchema), (req: Request, res: Response) => {
    if (!tenderExists(req.params.tenderId)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    const body = getValidatedBody<InferSchema<typeof updateStudioBidTeamSchema>>(res, req);
    const leadCompanyId = body.leadCompanyId?.trim() || null;

    if (leadCompanyId) {
      const leadCompany = getCompanyById(leadCompanyId);
      if (!leadCompany) {
        return sendError(res, 400, `Unknown leadCompanyId: ${leadCompanyId}`, 'VALIDATION_ERROR');
      }
      if (leadCompany.firm_role === 'jv_partner') {
        return sendError(res, 400, 'A JV partner cannot be selected as the solo Lead Bidder', 'VALIDATION_ERROR');
      }
    }

    const seenJv = new Set<string>();
    const jvPartnerIds: string[] = [];
    for (const rawId of body.jvPartnerIds ?? []) {
      const id = rawId.trim();
      if (!id || id === leadCompanyId || seenJv.has(id)) continue;
      if (!getCompanyById(id)) {
        return sendError(res, 400, `Unknown company_id: ${id}`, 'VALIDATION_ERROR');
      }
      seenJv.add(id);
      jvPartnerIds.push(id);
    }

    const members: Array<{ company_id: string; role: 'lead' | 'jv_partner' }> = [
      ...(leadCompanyId ? [{ company_id: leadCompanyId, role: 'lead' as const }] : []),
      ...jvPartnerIds.map(company_id => ({ company_id, role: 'jv_partner' as const }))
    ];
    const bidTeam = setTenderBidTeam(req.params.tenderId, members);
    const preflight = buildTenderStudioPreflight(req.params.tenderId);
    res.json({ success: true, bidTeam, preflight });
  });

  router.post(
    '/:tenderId/forms/detect',
    asyncHandler(async (req: Request, res: Response) => {
      if (!tenderExists(req.params.tenderId)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
      const result = await detectRfpPrescribedFormsWithAi(req.params.tenderId);
      res.json({ success: true, forms: result.forms, mode: result.mode });
    })
  );

  router.post(
    '/:tenderId/prepare-bid',
    validateBody(prepareBidSchema),
    asyncHandler(async (req: Request, res: Response) => {
      const body = getValidatedBody<InferSchema<typeof prepareBidSchema>>(res, req);
      const result = await prepareBidWorkspace(req.params.tenderId, body);
      if (!result) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
      res.json({ success: true, ...result });
    })
  );

  router.patch('/forms/:formId', validateBody(updateFormStatusSchema), (req: Request, res: Response) => {
    const { status } = getValidatedBody<InferSchema<typeof updateFormStatusSchema>>(res, req);
    const updated = updateRfpFormStatus(req.params.formId, status);
    if (!updated) return sendError(res, 404, 'Prescribed form not found', 'NOT_FOUND');
    res.json({ success: true, form: updated });
  });

  router.post(
    '/:tenderId/generate',
    validateBody(generatePackSchema),
    asyncHandler(async (req: Request, res: Response) => {
      const { packType, customTitle, procurementType } = getValidatedBody<InferSchema<typeof generatePackSchema>>(
        res,
        req
      );
      if (packType === 'custom_document') {
        return sendError(
          res,
          400,
          'Use /custom-outline and /approve-outline to build custom documents',
          'VALIDATION_ERROR'
        );
      }
      let reused: Array<{ id: string; title: string }> = [];
      const draft = await generateProposalPack({
        tenderId: req.params.tenderId,
        packType,
        customTitle,
        procurementType,
        onReused: blocks => {
          reused = blocks.map(b => ({ id: b.id, title: b.title }));
        }
      });
      if (!draft) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
      res.status(201).json({ success: true, draft, reusedBlocks: reused });
    })
  );

  router.post(
    '/drafts/:draftId/working-copy',
    asyncHandler(async (req: Request, res: Response) => {
      const existing = getProposalDraftById(req.params.draftId);
      if (!existing) return sendError(res, 404, 'Proposal draft not found', 'NOT_FOUND');
      if (existing.status === 'submitted') {
        return sendError(res, 400, 'Submitted drafts are locked and cannot create a working copy', 'VALIDATION_ERROR');
      }
      const result = ensureWorkingCopy(req.params.draftId);
      if (!result) return sendError(res, 404, 'Word draft file not found', 'NOT_FOUND');
      if (result.created) {
        await tryAutoSaveProposalDraftToOneDrive(result.draft.id, { workingOnly: true });
      }
      res.json({ success: true, created: result.created, draft: result.draft });
    })
  );

  const promoteDraftSchema = v.object({
    companyId: v.optional(v.string({ trim: true })),
    // `text_block` writes into the approved text library (S4) instead of a Vault card.
    cardType: v.optional(
      v.oneOf(['methodology_block', 'project_credential', 'boilerplate_block', 'text_block'] as const)
    ),
    title: v.optional(v.string({ trim: true })),
    sectionHeading: v.optional(v.string({ trim: true })),
    bodyOverride: v.optional(v.string())
  });

  router.post(
    '/drafts/:draftId/promote-to-vault',
    validateBody(promoteDraftSchema),
    asyncHandler(async (req: Request, res: Response) => {
      const existing = getProposalDraftById(req.params.draftId);
      if (!existing) return sendError(res, 404, 'Proposal draft not found', 'NOT_FOUND');
      const body = getValidatedBody<InferSchema<typeof promoteDraftSchema>>(res, req);
      try {
        if (body.cardType === 'text_block') {
          const promoted = await promoteDraftToLibrary({
            draftId: req.params.draftId,
            title: body.title,
            sectionHeading: body.sectionHeading,
            bodyOverride: body.bodyOverride
          });
          if (!promoted) return sendError(res, 404, 'Proposal draft or tender not found', 'NOT_FOUND');
          return res.status(201).json({ success: true, block: promoted.block, source: promoted.source });
        }
        const result = await promoteDraftToVault({
          draftId: req.params.draftId,
          companyId: body.companyId,
          cardType: body.cardType,
          title: body.title,
          sectionHeading: body.sectionHeading,
          bodyOverride: body.bodyOverride
        });
        if (!result) return sendError(res, 404, 'Proposal draft or tender not found', 'NOT_FOUND');
        res.status(201).json({ success: true, card: result.card, source: result.source });
      } catch (errCaught) {
        const err = asErrorLike(errCaught);
        if (err?.code === 'NOT_FOUND') {
          return sendError(res, 404, err.message || 'Target company not found', 'NOT_FOUND');
        }
        if (err?.code === 'NO_COMPANY') {
          return sendError(res, 400, err.message || 'Create a company in Firm Vault first', 'VALIDATION_ERROR');
        }
        throw err;
      }
    })
  );

  router.post(
    '/:tenderId/custom-outline',
    validateBody(createOutlineSchema),
    asyncHandler(async (req: Request, res: Response) => {
      const { title, topic } = getValidatedBody<InferSchema<typeof createOutlineSchema>>(res, req);
      const result = await createCustomOutlineDraftWithAi({ tenderId: req.params.tenderId, title, topic });
      if (!result) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
      res.status(201).json({ success: true, draft: result.draft, mode: result.mode });
    })
  );

  router.post(
    '/drafts/:draftId/approve-outline',
    validateBody(approveOutlineSchema),
    asyncHandler(async (req: Request, res: Response) => {
      const existing = getProposalDraftById(req.params.draftId);
      if (!existing) return sendError(res, 404, 'Custom outline draft not found', 'NOT_FOUND');
      if (existing.pack_type !== 'custom_document' || existing.status === 'submitted') {
        return sendError(res, 400, 'Draft is not an editable custom_document outline', 'VALIDATION_ERROR');
      }
      const { outline } = getValidatedBody<InferSchema<typeof approveOutlineSchema>>(res, req);
      const finalOutline = outline && outline.length > 0 ? outline : existing.outline_json || [];
      if (finalOutline.length === 0) {
        return sendError(res, 400, 'Custom outline cannot be empty', 'VALIDATION_ERROR');
      }
      const draft = await approveAndBuildCustomDocument(req.params.draftId, outline);
      if (!draft) return sendError(res, 404, 'Custom outline draft not found', 'NOT_FOUND');
      res.json({ success: true, draft });
    })
  );

  router.get('/drafts/:draftId/download', validateQuery(downloadQuerySchema), (req: Request, res: Response) => {
    const draft = getProposalDraftById(req.params.draftId);
    if (!draft) return sendError(res, 404, 'Proposal draft not found', 'NOT_FOUND');
    const { kind } = getValidatedQuery<InferSchema<typeof downloadQuerySchema>>(res);
    const targetPath =
      kind === 'working'
        ? draft.working_docx_path
        : kind === 'xlsx'
          ? draft.xlsx_path
          : kind === 'docx'
            ? draft.docx_path
            : draft.docx_path || draft.xlsx_path;

    if (!targetPath) {
      return sendError(res, 404, 'Generated file not found on disk', 'NOT_FOUND');
    }
    const proposalsRoot = path.resolve(PROPOSALS_DIR);
    const resolvedTarget = path.resolve(targetPath);
    if (!resolvedTarget.startsWith(proposalsRoot + path.sep)) {
      return sendError(res, 400, 'Invalid proposal file path', 'BAD_REQUEST');
    }
    try {
      if (!fs.statSync(resolvedTarget).isFile()) {
        return sendError(res, 404, 'Generated file not found on disk', 'NOT_FOUND');
      }
    } catch {
      return sendError(res, 404, 'Generated file not found on disk', 'NOT_FOUND');
    }
    res.download(resolvedTarget, path.basename(resolvedTarget));
  });

  router.post(
    '/drafts/:draftId/export-onedrive',
    asyncHandler(async (req: Request, res: Response) => {
      try {
        const result = await exportProposalDraftToOneDrive(req.params.draftId);
        res.json({ success: true, ...result });
      } catch (err) {
        if (err instanceof ProposalOneDriveExportError) {
          return sendError(res, err.status, err.message, err.status === 404 ? 'NOT_FOUND' : 'BAD_REQUEST');
        }
        throw err;
      }
    })
  );

  router.post(
    '/:tenderId/snapshot',
    asyncHandler(async (req: Request, res: Response) => {
      if (!tenderExists(req.params.tenderId)) {
        return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
      }
      const snapshot = freezeSubmittedSnapshot(req.params.tenderId);
      if (!snapshot) {
        return sendError(
          res,
          400,
          'No generated proposal files are available to freeze into a snapshot',
          'VALIDATION_ERROR'
        );
      }
      await exportFrozenSnapshotToOneDrive(req.params.tenderId, snapshot);
      res.status(201).json({ success: true, snapshot });
    })
  );

  // 3.2 Section-Level AI Redrafting & Paste-In Snippets
  router.post(
    '/:tenderId/redraft-section',
    validateBody(redraftSectionSchema),
    asyncHandler(async (req: Request, res: Response) => {
      const body = getValidatedBody<InferSchema<typeof redraftSectionSchema>>(res, req);
      const result = await redraftProposalSection({
        tenderId: req.params.tenderId,
        sectionHeading: body.sectionHeading,
        instructions: body.instructions,
        currentText: body.currentText
      });
      if (!result) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
      res.json({ success: true, ...result });
    })
  );

  router.get('/:tenderId/snippets/:filename', (req: Request, res: Response) => {
    const { tenderId, filename } = req.params;
    if (
      !tenderId ||
      !filename ||
      tenderId.includes('..') ||
      filename.includes('..') ||
      /[\\/:]/.test(tenderId) ||
      /[\\/:]/.test(filename) ||
      !filename.endsWith('.docx')
    ) {
      return sendError(res, 400, 'Invalid snippet path', 'BAD_REQUEST');
    }
    const proposalsRoot = path.resolve(PROPOSALS_DIR);
    const targetPath = path.resolve(proposalsRoot, tenderId, filename);
    if (!targetPath.startsWith(proposalsRoot + path.sep)) {
      return sendError(res, 400, 'Invalid snippet path', 'BAD_REQUEST');
    }
    try {
      if (!fs.statSync(targetPath).isFile()) {
        return sendError(res, 404, 'Snippet file not found', 'NOT_FOUND');
      }
    } catch {
      return sendError(res, 404, 'Snippet file not found', 'NOT_FOUND');
    }
    res.download(targetPath, path.basename(targetPath));
  });

  return router;
}
