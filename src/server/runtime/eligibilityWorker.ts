import { getTenderIdsNeedingEligibility, hasTextAiKeyForTool, isAiToolEnabled } from '../db/index.js';
import { asErrorLike, reportIgnoredError } from '../../shared/errors.js';
import { checkTenderEligibility } from '../services/eligibilityService.js';

/** Tenders checked per background run; the next run takes the next ones. */
const BATCH_SIZE = 5;
/** A tender the AI could not read waits this long before it is tried again. */
const RETRY_AFTER_MS = 2 * 60 * 60 * 1000;

const retryAfter = new Map<string, number>();
const state = { running: false, lastRunAt: null as string | null, lastError: null as string | null, lastChecked: 0 };

export function getEligibilityRuntimeState(): Readonly<typeof state> {
  return { ...state };
}

/** Clears the in-memory state between tests. */
export function resetEligibilityWorkerForTests(): void {
  retryAfter.clear();
  Object.assign(state, { running: false, lastRunAt: null, lastError: null, lastChecked: 0 });
}

export interface EligibilityBatchReport {
  checked: number;
  skipped?: 'already_running' | 'ai_off';
  error?: string;
}

/**
 * Background gate (Phase 1B): reads the RFP of open tenders the fit check rated 60 or more and saves an
 * eligibility verdict on each, a few per run. Needs the AI; without one the operator can still press
 * Check eligibility on a tender, which falls back to the tender's own brief.
 */
export async function runEligibilityBatch(options: { limit?: number } = {}): Promise<EligibilityBatchReport> {
  if (state.running) return { checked: 0, skipped: 'already_running' };
  if (!isAiToolEnabled('eligibility_check') || !hasTextAiKeyForTool('eligibility_check')) {
    return { checked: 0, skipped: 'ai_off' };
  }
  const limit = options.limit ?? BATCH_SIZE;
  state.running = true;
  state.lastError = null;
  let checked = 0;
  let unread = 0;
  try {
    const now = Date.now();
    const ids = getTenderIdsNeedingEligibility(limit * 4).filter(id => (retryAfter.get(id) ?? 0) <= now);
    for (const id of ids) {
      if (checked >= limit || unread >= 2) break;
      try {
        const report = await checkTenderEligibility(id, { aiOnly: true });
        if (report) checked++;
        else {
          unread++;
          retryAfter.set(id, Date.now() + RETRY_AFTER_MS);
        }
      } catch (err) {
        unread++;
        retryAfter.set(id, Date.now() + RETRY_AFTER_MS);
        state.lastError = asErrorLike(err).message || 'Eligibility check failed';
        reportIgnoredError('Eligibility check', err);
      }
    }
    return { checked };
  } finally {
    state.running = false;
    state.lastRunAt = new Date().toISOString();
    state.lastChecked = checked;
  }
}
