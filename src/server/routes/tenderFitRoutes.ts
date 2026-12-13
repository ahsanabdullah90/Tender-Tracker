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
  getFitProfile,
  getTenderById,
  listFitDisagreements,
  moveReviewTenderToInbox,
  recordReviewKeep,
  resetFitChecks,
  setFitProfile
} from '../db/index.js';
import { FIT_PROFILE_MAX_CHARS } from '../../shared/tenderFit.js';
import {
  buildFitStatus,
  clearTenderFitBackoff,
  runTenderFitCheck,
  type FitChangeNotifier
} from '../services/tenderFit.js';
import {
  applyFitProfileSuggestion,
  discardFitProfileSuggestion,
  getFitProfileSuggestion
} from '../services/fitProfileTuner.js';

export { buildFitStatus };

const settingsSchema = v.object({
  profile: v.optional(v.string({ trim: true, maxLength: FIT_PROFILE_MAX_CHARS }))
});

/** Names the suggestion the operator is looking at, so a newer one is never applied unseen. */
const suggestionSchema = v.object({
  created_at: v.string({ trim: true, maxLength: 40 })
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
    if (body.profile !== undefined) {
      const before = getFitProfile();
      // A suggestion drafted from the old text would undo the operator's own edit.
      if (setFitProfile(body.profile) !== before) discardFitProfileSuggestion();
    }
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

  // The weekly suggested edit to the line of work; only "Use this" changes anything.
  router.get('/ai/fit/suggestion', (_req, res) => {
    res.json({ suggestion: getFitProfileSuggestion() });
  });

  router.post('/ai/fit/suggestion', validateBody(suggestionSchema), (req, res) => {
    const { created_at } = getValidatedBody<InferSchema<typeof suggestionSchema>>(res, req);
    if (!applyFitProfileSuggestion(created_at)) {
      return sendError(res, 404, 'That suggestion is no longer there', 'NOT_FOUND');
    }
    clearTenderFitBackoff();
    const status = buildFitStatus();
    startFitCheck(scanState);
    res.json(status);
  });

  router.post('/ai/fit/suggestion/dismiss', validateBody(suggestionSchema), (req, res) => {
    const { created_at } = getValidatedBody<InferSchema<typeof suggestionSchema>>(res, req);
    if (getFitProfileSuggestion()?.created_at === created_at) discardFitProfileSuggestion();
    res.json({ suggestion: getFitProfileSuggestion() });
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
