/** AI tender fit check endpoints (docs/13 MATCH-10): the Settings card, and "Move to Inbox" on a Review tender. */
import { Router } from 'express';
import {
  getValidatedBody,
  getValidatedQuery,
  sendError,
  v,
  validateBody,
  validateQuery,
  type InferSchema
} from './routeUtils.js';
import {
  getFitEngine,
  getTenderById,
  listFitDisagreements,
  moveReviewTenderToInbox,
  recordReviewKeep,
  resetFitChecks,
  setFitMonthlyCapUsd,
  setFitProfile
} from '../db/index.js';
import { FIT_MAX_MONTHLY_CAP_USD, FIT_PROFILE_MAX_CHARS } from '../../shared/tenderFit.js';
import {
  buildFitStatus,
  clearTenderFitBackoff,
  runTenderFitCheck,
  type FitChangeNotifier
} from '../services/tenderFit.js';

export { buildFitStatus };

const settingsSchema = v.object({
  profile: v.optional(v.string({ trim: true, maxLength: FIT_PROFILE_MAX_CHARS })),
  monthlyCapUsd: v.optional(v.number({ min: 0, max: FIT_MAX_MONTHLY_CAP_USD }))
});

const disagreementsQuerySchema = v.object({
  kind: v.optional(v.oneOf(['false_negative', 'false_positive'] as const)),
  limit: v.optional(v.string({ trim: true, maxLength: 4 }))
});

/** Starts a run without making the request wait for it; the run itself waits for off-peak hours. */
function startFitCheck(scanState?: FitChangeNotifier): void {
  void runTenderFitCheck({ scanState }).catch(err => console.warn('[TenderFit] Check failed:', err));
}

export function registerFitSettingsRoutes(router: Router, scanState?: FitChangeNotifier): void {
  router.put('/ai/fit', validateBody(settingsSchema), (req, res) => {
    const body = getValidatedBody<InferSchema<typeof settingsSchema>>(res, req);
    if (body.profile !== undefined) setFitProfile(body.profile);
    if (body.monthlyCapUsd !== undefined) setFitMonthlyCapUsd(body.monthlyCapUsd);
    res.json(buildFitStatus());
  });

  // "Re-check open tenders": after editing the line-of-work text.
  router.post('/ai/fit/recheck', (_req, res) => {
    if (getFitEngine().state !== 'ok') {
      return res.json(buildFitStatus());
    }
    clearTenderFitBackoff();
    resetFitChecks();
    const status = buildFitStatus();
    startFitCheck(scanState);
    res.json(status);
  });

  router.get('/ai/fit/disagreements', validateQuery(disagreementsQuerySchema), (_req, res) => {
    const query = getValidatedQuery<InferSchema<typeof disagreementsQuerySchema>>(res);
    const parsedLimit = parseInt(query.limit ?? '', 10);
    const limit = Number.isFinite(parsedLimit) && parsedLimit >= 1 ? Math.min(200, parsedLimit) : 50;
    res.json(listFitDisagreements({ kind: query.kind, limit }));
  });
}

/** Registers `/:id/fit-keep` on the tenders router. */
export function registerFitTenderRoutes(router: Router): void {
  router.post('/:id/fit-keep', (req, res) => {
    const before = getTenderById(req.params.id);
    if (!before) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    if (moveReviewTenderToInbox(before.id)) recordReviewKeep(before);
    res.json({ success: true, tender: getTenderById(before.id) });
  });
}
