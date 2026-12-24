/**
 * After an addendum alert is accepted (docs/10 "Alerts"): download the notice into the tender's
 * documents, then refresh the AI results that read them. Runs in the background, one tender at a
 * time, and only re-runs AI work the tender already had (a missing gap report or form list is not
 * created here), so an accepted alert costs at most one summary plus what was already in use.
 */
import { getProfileIdsForTender, getTenderById, listRfpForms, markTenderForFitRecheck } from '../db/index.js';
import { runWithProfile } from '../db/profileContext.js';
import { analyzeTenderById, fetchDocumentsForTender } from '../scrapers/tenderAnalysis.js';
import { hasTextAiEngine } from '../services/ocrService.js';
import { analyzeTenderComplianceGaps } from '../services/gapAnalyzer.js';
import { detectRfpPrescribedFormsWithAi } from '../services/rfpFormsDetector.js';
import { reportIgnoredError } from '../../shared/errors.js';
import type { ScanStateStore } from '../scrapers/scanState.js';

let queue: Promise<void> = Promise.resolve();
let runRefresh: (tenderId: string, scanState?: ScanStateStore) => Promise<unknown> = (id, state) =>
  refreshTenderAfterAlert(id, state);
const queued = new Set<string>();
let activeTenderId: string | null = null;
let lastRunAt: string | null = null;
let lastError: string | null = null;

/** Returns current in-process alert refresh queue state. */
export function getAlertRefreshRuntimeState(): {
  activeTenderId: string | null;
  queuedCount: number;
  lastRunAt: string | null;
  lastError: string | null;
} {
  return {
    activeTenderId,
    queuedCount: queued.size,
    lastRunAt,
    lastError
  };
}

interface AlertRefreshSteps {
  documents: boolean;
  fitMarked: boolean;
  gaps: boolean;
  forms: boolean;
}

/**
 * Re-reads the RFP form list of every profile that holds the tender and already has one (CI-A-2): the notice changed
 * for everyone, so no profile keeps the old list. Returns true when at least one profile was refreshed.
 */
export async function refreshRfpFormsForEveryProfile(tenderId: string): Promise<boolean> {
  let refreshed = false;
  for (const profileId of getProfileIdsForTender(tenderId)) {
    await runWithProfile(profileId, async () => {
      if (listRfpForms(tenderId).length === 0) return;
      await detectRfpPrescribedFormsWithAi(tenderId);
      refreshed = true;
    });
  }
  return refreshed;
}

/** The refresh itself; exported for tests. Each step failing is reported and the next one still runs. */
async function refreshTenderAfterAlert(tenderId: string, scanState?: ScanStateStore): Promise<AlertRefreshSteps> {
  const steps: AlertRefreshSteps = { documents: false, fitMarked: false, gaps: false, forms: false };
  try {
    // With an AI connected, "Refresh" re-reads the portal and summarizes; without one, documents only.
    if (hasTextAiEngine('tender_summary')) await analyzeTenderById(tenderId, { forceRefresh: true });
    else await fetchDocumentsForTender(tenderId, { forceRefresh: true, scanState });
    steps.documents = true;
  } catch (err) {
    reportIgnoredError('Alerts: refresh documents', err);
  }
  const tender = getTenderById(tenderId);
  if (!tender) return steps;
  steps.fitMarked = markTenderForFitRecheck(tenderId);
  try {
    if (tender.gap_report && typeof tender.gap_report === 'object') {
      steps.gaps = Boolean(await analyzeTenderComplianceGaps(tenderId));
    }
  } catch (err) {
    reportIgnoredError('Alerts: refresh compliance gaps', err);
  }
  try {
    steps.forms = await refreshRfpFormsForEveryProfile(tenderId);
  } catch (err) {
    reportIgnoredError('Alerts: refresh RFP forms', err);
  }
  return steps;
}

/** Queues the refresh; a tender already waiting is not queued twice. Returns false when it was. */
export function queueAlertRefresh(tenderId: string, scanState?: ScanStateStore): boolean {
  if (queued.has(tenderId)) return false;
  queued.add(tenderId);
  queue = queue
    .then(() => {
      activeTenderId = tenderId;
      return runRefresh(tenderId, scanState);
    })
    .then(
      () => {
        lastRunAt = new Date().toISOString();
        lastError = null;
      },
      err => {
        lastRunAt = new Date().toISOString();
        lastError = err instanceof Error ? err.message : String(err);
        reportIgnoredError('Alerts: refresh', err);
      }
    )
    .finally(() => {
      if (activeTenderId === tenderId) activeTenderId = null;
      queued.delete(tenderId);
    });
  return true;
}

/** Tests replace the refresh so accepting an addendum never reaches a portal or an AI. Passing null restores it. */
export function setAlertRefreshRunnerForTests(fn: ((tenderId: string) => Promise<unknown>) | null): void {
  runRefresh = fn ?? ((id, state) => refreshTenderAfterAlert(id, state));
}
