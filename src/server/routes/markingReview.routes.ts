import { Request, Response, Router } from 'express';
import { getTenderById } from '../db/index.js';
import {
  MarkingReviewError,
  getMarkingReviewState,
  runMarkingReview
} from '../services/compliance/markingReviewService.js';
import { asyncHandler, getValidatedBody, sendError, v, validateBody, type InferSchema } from './routeUtils.js';

const runSchema = v.object({ force: v.optional(v.boolean()) });

/** Marking-scheme review (S2): the draft proposal scored against the RFP's marked evaluation criteria. */
export function createMarkingReviewRouter(): Router {
  const router = Router();

  router.get('/tender/:tenderId', (req: Request, res: Response) => {
    if (!getTenderById(req.params.tenderId)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    res.json(getMarkingReviewState(req.params.tenderId));
  });

  router.post(
    '/tender/:tenderId/run',
    validateBody(runSchema),
    asyncHandler(async (req: Request, res: Response) => {
      const body = getValidatedBody<InferSchema<typeof runSchema>>(res, req);
      try {
        res.json(await runMarkingReview(req.params.tenderId, { force: body.force === true }));
      } catch (err) {
        if (err instanceof MarkingReviewError) {
          return err.code === 'NOT_FOUND'
            ? sendError(res, 404, err.message, 'NOT_FOUND')
            : sendError(res, 422, err.message, 'UNPROCESSABLE_ENTITY');
        }
        throw err;
      }
    })
  );

  return router;
}
