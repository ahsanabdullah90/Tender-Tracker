import { Request, Response, Router } from 'express';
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
import { getProposalDraftById } from '../db/index.js';
import { deleteDraftWithFiles, openDraftFile, revealDraftFile } from '../services/proposal/proposalDraftActions.js';
import { ProposalDraftActionError, previewDraftFile } from '../services/proposal/proposalDraftFiles.js';

const KINDS = ['docx', 'working', 'xlsx'] as const;
const kindQuerySchema = v.object({ kind: v.optional(v.oneOf(KINDS)) });
const kindBodySchema = v.object({ kind: v.optional(v.oneOf(KINDS)) });

function respondError(res: Response, err: unknown): void {
  if (err instanceof ProposalDraftActionError) {
    if (err.status === 409) {
      res.status(409).json({ success: false, code: 'DRAFT_FROZEN', message: err.message });
      return;
    }
    sendError(res, err.status, err.message, err.status === 404 ? 'NOT_FOUND' : 'BAD_REQUEST');
    return;
  }
  throw err;
}

/** Draft actions of the Proposal Studio (S-2). Every route takes a draft id; the file path always comes from the draft. */
export function createProposalDraftActionsRouter(): Router {
  const router = Router();

  router.get(
    '/drafts/:draftId/preview',
    validateQuery(kindQuerySchema),
    asyncHandler(async (req: Request, res: Response) => {
      const draft = getProposalDraftById(req.params.draftId);
      if (!draft) return sendError(res, 404, 'Proposal draft not found', 'NOT_FOUND');
      const { kind } = getValidatedQuery<InferSchema<typeof kindQuerySchema>>(res);
      try {
        res.json({ success: true, preview: await previewDraftFile(draft, kind) });
      } catch (err) {
        respondError(res, err);
      }
    })
  );

  router.post('/drafts/:draftId/open', validateBody(kindBodySchema), (req: Request, res: Response) => {
    const { kind } = getValidatedBody<InferSchema<typeof kindBodySchema>>(res, req);
    try {
      res.json({ success: true, ...openDraftFile(req.params.draftId, kind) });
    } catch (err) {
      respondError(res, err);
    }
  });

  router.post('/drafts/:draftId/reveal', validateBody(kindBodySchema), (req: Request, res: Response) => {
    const { kind } = getValidatedBody<InferSchema<typeof kindBodySchema>>(res, req);
    try {
      res.json({ success: true, ...revealDraftFile(req.params.draftId, kind) });
    } catch (err) {
      respondError(res, err);
    }
  });

  router.delete(
    '/drafts/:draftId',
    asyncHandler(async (req: Request, res: Response) => {
      try {
        res.json({ success: true, ...(await deleteDraftWithFiles(req.params.draftId)) });
      } catch (err) {
        respondError(res, err);
      }
    })
  );

  return router;
}
