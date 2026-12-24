import type { Router } from 'express';
import { getBidOutcome, getTenderById, saveBidOutcome } from '../db/index.js';
import {
  SCORE_MAX_LIMIT,
  WINNER_MAX_CHARS,
  fillOutcomeDetails,
  isBidOutcome,
  outcomeDetailsProblem
} from '../../shared/bidOutcome.js';
import { sendError } from './httpErrors.js';
import { getValidatedBody, v, validateBody, type InferSchema } from './validation.js';

const score = v.nullish(v.number({ min: 0, max: SCORE_MAX_LIMIT }));
const total = v.nullish(v.number({ min: 1, max: SCORE_MAX_LIMIT }));

/** Scores and winner, sent with the stage change (`PATCH /:id/status`, `outcome_details`) or on their own later. */
export const outcomeDetailsSchema = v.object({
  technical_score: score,
  technical_max: total,
  financial_score: score,
  financial_max: total,
  technical_weight_pct: v.nullish(v.number({ min: 0, max: 100 })),
  combined_score: score,
  combined_max: total,
  winner: v.nullish(v.string({ trim: true, maxLength: WINNER_MAX_CHARS }))
});
type OutcomeInput = InferSchema<typeof outcomeDetailsSchema>;

/** The message for a score above its total, or null when the numbers are fine (or none were sent). */
export function outcomeProblem(given: OutcomeInput | null | undefined): string | null {
  return given ? outcomeDetailsProblem(fillOutcomeDetails(given)) : null;
}

/** Records a result when a stage change made one; without details the saved ones are left as they are. */
export function recordOutcomeOfMove(tenderId: string, status: string, given: OutcomeInput | null | undefined): void {
  if (isBidOutcome(status)) saveBidOutcome(tenderId, status, given ? fillOutcomeDetails(given) : undefined);
}

/** The result of a bid: read it, or add the scores and winner once the client publishes them (EX-1b). */
export function registerOutcomeRoutes(router: Router): void {
  router.get('/:id/outcome', (req, res) => {
    if (!getTenderById(req.params.id)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    res.json(getBidOutcome(req.params.id));
  });

  router.put('/:id/outcome', validateBody(outcomeDetailsSchema), (req, res) => {
    const body = getValidatedBody<OutcomeInput>(res, req);
    const problem = outcomeProblem(body);
    if (problem) return sendError(res, 400, problem, 'VALIDATION_ERROR');
    const tender = getTenderById(req.params.id);
    if (!tender) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    if (!isBidOutcome(tender.pipeline_status)) {
      return sendError(res, 400, 'Mark the bid as Won, Lost or Cancelled first.', 'BAD_REQUEST');
    }
    saveBidOutcome(tender.id, tender.pipeline_status, fillOutcomeDetails(body));
    res.json(getBidOutcome(tender.id));
  });
}
