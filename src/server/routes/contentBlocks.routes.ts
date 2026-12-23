import { Request, Response, Router } from 'express';
import { getValidatedBody, sendError, v, validateBody, type InferSchema } from './routeUtils.js';
import {
  approveContentBlock,
  ContentBlockError,
  createContentBlock,
  deleteContentBlock,
  listContentBlocks,
  updateContentBlock,
  withdrawContentBlockApproval
} from '../db/index.js';
import { asErrorLike } from '../../shared/errors.js';
import { CONTENT_BLOCK_SECTION_TYPES, type ContentBlockInput } from '../../shared/contentBlocks.js';

/** The approved text library (S4), mounted at `/api/vault/blocks`. */

const blockFields = {
  title: v.nonEmptyString('Give the text a title.'),
  body: v.nonEmptyString('Write the text to reuse.'),
  section_type: v.oneOf(CONTENT_BLOCK_SECTION_TYPES),
  sector: v.nullish(v.string({ trim: true })),
  buyer: v.nullish(v.string({ trim: true })),
  company_id: v.nullish(v.string({ trim: true }))
};

const blockSchema = v.object(blockFields);
const approveSchema = v.object({ approved_by: v.nonEmptyString('Say who approved the text.') });

function failure(res: Response, err: unknown) {
  if (err instanceof ContentBlockError) return sendError(res, err.status, err.message);
  return sendError(res, 500, asErrorLike(err).message ?? 'Approved text library failed', 'INTERNAL_ERROR');
}

export function createContentBlocksRouter(): Router {
  const router = Router();

  router.get('/', (_req: Request, res: Response) => {
    res.json({ blocks: listContentBlocks() });
  });

  router.post('/', validateBody(blockSchema), (req: Request, res: Response) => {
    const body = getValidatedBody<InferSchema<typeof blockSchema>>(res, req);
    try {
      res.status(201).json({ success: true, block: createContentBlock(body as ContentBlockInput) });
    } catch (err) {
      failure(res, err);
    }
  });

  // Editing the wording or tags withdraws the approval; the response shows the block as it now stands.
  router.put('/:id', validateBody(blockSchema), (req: Request, res: Response) => {
    const body = getValidatedBody<InferSchema<typeof blockSchema>>(res, req);
    try {
      const block = updateContentBlock(req.params.id, body as ContentBlockInput);
      if (!block) return sendError(res, 404, 'Text not found', 'NOT_FOUND');
      res.json({ success: true, block });
    } catch (err) {
      failure(res, err);
    }
  });

  router.post('/:id/approve', validateBody(approveSchema), (req: Request, res: Response) => {
    const { approved_by } = getValidatedBody<InferSchema<typeof approveSchema>>(res, req);
    try {
      const block = approveContentBlock(req.params.id, approved_by);
      if (!block) return sendError(res, 404, 'Text not found', 'NOT_FOUND');
      res.json({ success: true, block });
    } catch (err) {
      failure(res, err);
    }
  });

  router.post('/:id/withdraw', (req: Request, res: Response) => {
    const block = withdrawContentBlockApproval(req.params.id);
    if (!block) return sendError(res, 404, 'Text not found', 'NOT_FOUND');
    res.json({ success: true, block });
  });

  router.delete('/:id', (req: Request, res: Response) => {
    if (!deleteContentBlock(req.params.id)) return sendError(res, 404, 'Text not found', 'NOT_FOUND');
    res.json({ success: true });
  });

  return router;
}
