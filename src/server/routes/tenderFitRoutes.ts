/** AI tender fit check endpoints (docs/13 MATCH-10): the Settings card, and "Move to Inbox" on a Review tender. */
import { Router } from 'express';
import { getValidatedBody, sendError, v, validateBody, type InferSchema } from './routeUtils.js';
import {
  countAwaitingFit,
  countReviewTenders,
  describeFitEngine,
  getAiProcessingWindowConfig,
  getFitEngine,
  getFitLastRun,
  getFitMonthlyCapUsd,
  getFitMonthSpendUsd,
  getFitProfile,
  getTenderById,
  moveReviewTenderToInbox,
  planFitCall,
  recordReviewKeep,
  resetFitChecks,
  setFitMonthlyCapUsd,
  setFitProfile
} from '../db/index.js';
import { getNextAiWindowOpenLabel, isWithinDeepSeekOffPeakUtc } from '../../shared/aiSchedule.js';
import { FIT_MAX_MONTHLY_CAP_USD, FIT_PROFILE_MAX_CHARS, type TenderFitStatus } from '../../shared/tenderFit.js';
import { clearTenderFitBackoff, runTenderFitCheck, type FitChangeNotifier } from '../services/tenderFit.js';

const settingsSchema = v.object({
  profile: v.optional(v.string({ trim: true, maxLength: FIT_PROFILE_MAX_CHARS })),
  monthlyCapUsd: v.optional(v.number({ min: 0, max: FIT_MAX_MONTHLY_CAP_USD }))
});

/** The Settings card (`GET /api/storage` -> `ai_fit`). */
export function buildFitStatus(): TenderFitStatus {
  const engine = getFitEngine();
  const offPeakNow = isWithinDeepSeekOffPeakUtc();
  const windowConfig = getAiProcessingWindowConfig();
  const runsNow = planFitCall(engine, offPeakNow, windowConfig).allowed;
  return {
    state: engine.state,
    model: engine.model,
    engineLabel: describeFitEngine(engine),
    runsNow,
    profile: getFitProfile(),
    monthlyCapUsd: getFitMonthlyCapUsd(),
    monthSpendUsd: getFitMonthSpendUsd(),
    pending: countAwaitingFit(),
    reviewCount: countReviewTenders(),
    offPeakNow,
    nextOffPeakLabel: runsNow
      ? null
      : windowConfig.mode === 'custom'
        ? getNextAiWindowOpenLabel(windowConfig)
        : getNextAiWindowOpenLabel({ mode: 'deepseek_offpeak', windows: [] }),
    lastRun: getFitLastRun()
  };
}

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
