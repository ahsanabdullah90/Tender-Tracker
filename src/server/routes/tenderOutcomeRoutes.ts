import type { Router } from 'express';
import { getBidOutcome, getTenderById, saveBidOutcome } from '../db/index.js';
import { isBidOutcome, type BidOutcomeDetails } from '../../shared/bidOutcome.js';
import { sendError } from './httpErrors.js';
import { getValidatedBody, v, validateBody, type InferSchema } from './validation.js';

/** Score and winner fields, sent with the stage change (`PATCH /:id/status`) or on their own later. */
export const outcomeFields = {
  outcome_score: v.nullish(v.number({ min: 0, max: 100 })),
  outcome_winner: v.nullish(v.string({ trim: true, maxLength: 200 }))
};

const outcomeSchema = v.object(outcomeFields);

/** Records a result when a stage change made one; without either field the saved details are left as they are. */
export function recordOutcomeOfMove(tenderId: string, status: string, body: InferSchema<typeof outcomeSchema>): void {
  if (!isBidOutcome(status)) return;
  const given = body.outcome_score !== undefined || body.outcome_winner !== undefined;
  saveBidOutcome(tenderId, status, given ? detailsOf(body) : undefined);
}

function detailsOf(body: InferSchema<typeof outcomeSchema>): BidOutcomeDetails {
  return { score: body.outcome_score ?? null, winner: body.outcome_winner ?? null };
}

/** The result of a bid: read it, or add the score and winner once the buyer publishes them (EX-1b). */
export function registerOutcomeRoutes(router: Router): void {
  router.get('/:id/outcome', (req, res) => {
    if (!getTenderById(req.params.id)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    res.json(getBidOutcome(req.params.id));
  });

  router.put('/:id/outcome', validateBody(outcomeSchema), (req, res) => {
    const body = getValidatedBody<InferSchema<typeof outcomeSchema>>(res, req);
    const tender = getTenderById(req.params.id);
    if (!tender) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    if (!isBidOutcome(tender.pipeline_status)) {
      return sendError(res, 400, 'Mark the bid as Won, Lost or Cancelled first.', 'BAD_REQUEST');
    }
    saveBidOutcome(tender.id, tender.pipeline_status, detailsOf(body));
    res.json(getBidOutcome(tender.id));
  });
}
