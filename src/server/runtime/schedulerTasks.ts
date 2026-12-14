import {
  updatePortalHealth,
  getScanningPortalIds,
  releaseExpiredLeases,
  reconcileStaleTenderDocFetchStatuses,
  pruneAlreadyCachedPendingJobs,
  backfillExistingTenderDocumentJobs,
  getEarlierDeadlineReviewTenders,
  setTenderDeadline,
  clearTenderReviewFlag
} from '../db/index.js';
import { getAppSetting, setAppSetting } from '../db/repositories/systemRepo.js';
import { formatClosingDate } from '../domain/dateParser.js';
import { findSubmissionDeadlines } from '../services/documentFieldExtractor.js';
import { migrateDossierFilenames } from '../services/dossierStore.js';
import { sweepRepublishedDuplicates } from '../services/republishedDuplicates.js';
import { runFitProfileTuneUp } from '../services/fitProfileTuner.js';
import { runTenderFitCheck, type FitChangeNotifier } from '../services/tenderFit.js';
import { reportIgnoredError } from '../../shared/errors.js';

/**
 * Re-runs local deadline parsing on flagged `deadline_moved_earlier` tenders whose stored
 * `extracted_text` already exists (for instance after a dateParser fix) and restores extended
 * deadlines while clearing stale review flags.
 */
export function recheckEarlierDeadlineReviewTenders(): number {
  let resolvedCount = 0;
  const rows = getEarlierDeadlineReviewTenders();
  for (const row of rows) {
    const deadlines = findSubmissionDeadlines(row.extracted_text);
    if (deadlines.length === 0) continue;
    const latestIso = deadlines[deadlines.length - 1];
    const latestMs = new Date(latestIso).getTime();
    const storedMs = row.closing_date ? new Date(row.closing_date).getTime() : NaN;
    if (Number.isFinite(latestMs) && (!Number.isFinite(storedMs) || latestMs > storedMs)) {
      const formatted = formatClosingDate(latestIso);
      const confidence = row.deadline_confidence || (deadlines.length === 1 ? 'high' : 'medium');
      setTenderDeadline(row.id, latestIso, formatted, row.deadline_source || 'corrigendum_doc', confidence);
      clearTenderReviewFlag(row.id);
      resolvedCount++;
    }
  }
  return resolvedCount;
}

/** 0. Reset any portals stuck in 'scanning' state from a previously interrupted process (Bug B3) */
export function resetStuckScanningPortals(): void {
  try {
    const stuckIds = getScanningPortalIds();
    for (const portalId of stuckIds) {
      updatePortalHealth(portalId, {
        status: 'error',
        last_error_message: 'Previous scan was interrupted'
      });
    }
  } catch (err) {
    console.warn('[Tender Tracker Scheduler] Failed to reset stuck scanning portals:', err);
  }
}

/**
 * The fit check, then the weekly line-of-work suggestion, which does nothing until its week is over
 * (MATCH-10). A failed fit check does not hold the suggestion back.
 */
export async function runFitTasks(scanState?: FitChangeNotifier): Promise<void> {
  try {
    await runTenderFitCheck({ scanState });
  } finally {
    await runFitProfileTuneUp();
  }
}

/** 0a. Merge tenders a portal re-published under the same reference; its own guard so a failure blocks no other step (DED-8). */
export function runRepublishedDuplicatesSweep(): void {
  try {
    const removed = sweepRepublishedDuplicates();
    if (removed > 0) console.log(`[Tender Tracker Scheduler] Merged ${removed} re-published duplicate tender(s).`);
  } catch (err) {
    reportIgnoredError('Scheduler', err);
  }
}
export const DOCUMENT_BACKFILL_SWEEP_KEY = 'migration_document_backfill_v1_2026_12';

/** 0b. Recover expired leases, migrate filenames, recheck earlier deadlines, prune cached pending jobs & queue backfill */
export function runDocumentQueueStartupHygiene(): void {
  runRepublishedDuplicatesSweep();
  try {
    const releasedLeases = releaseExpiredLeases();
    const { filesRenamed } = migrateDossierFilenames();
    const reviewedResolved = recheckEarlierDeadlineReviewTenders();
    const pruned = pruneAlreadyCachedPendingJobs();
    const resetToNone: string[] = [];
    const reconciledStatuses = reconcileStaleTenderDocFetchStatuses(resetToNone);
    // The full backfill ran once per install; later boots only re-queue the rows just reset (DA-10).
    const fullBackfillDone = getAppSetting(DOCUMENT_BACKFILL_SWEEP_KEY) === 'done';
    const backfilled = backfillExistingTenderDocumentJobs(undefined, fullBackfillDone ? resetToNone : undefined);
    if (!fullBackfillDone) setAppSetting(DOCUMENT_BACKFILL_SWEEP_KEY, 'done');
    if (
      releasedLeases > 0 ||
      filesRenamed > 0 ||
      reviewedResolved > 0 ||
      pruned > 0 ||
      reconciledStatuses > 0 ||
      backfilled > 0
    ) {
      console.log(
        `[Tender Tracker Scheduler] Document queue hygiene: released ${releasedLeases} expired lease(s), renamed ${filesRenamed} file(s), resolved ${reviewedResolved} corrigendum deadline(s), pruned ${pruned} already-cached job(s), reconciled ${reconciledStatuses} status(es), queued ${backfilled} backfill tender(s).`
      );
    }
  } catch (err) {
    console.warn('[Tender Tracker Scheduler] Document queue startup hygiene note:', err);
  }
}
