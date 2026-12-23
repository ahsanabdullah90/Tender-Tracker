import { getAppSetting, setAppSetting, pruneOldDailyVisionCounters } from '../db/repositories/systemRepo.js';
import {
  getPassedTendersPendingSlim,
  getExpiredUnreviewedTenderIds,
  getAgedOutPassedTenderIds,
  cleanExpiredDeletedTenderRecords,
  slimPassedTenders,
  deleteTenders,
  releaseStaleStagingTenders,
  getStaleAwaitingScopeTenderIds,
  getExpiredWatchingTenderIds,
  retireExpiredWatchingTenders,
  countAwaitingScopeTenders,
  countPendingFilePurges
} from '../db/repositories/tenderLifecycleRepo.js';
import { releaseExpiredLeases } from '../db/repositories/ingestJobsRepo.js';
import { cleanExpiredFilteredTenders } from '../db/repositories/filteredTendersRepo.js';
import { dropExcludingHolderRows, getExcludedTenderIds } from '../db/repositories/exclusionSweepRepo.js';
import type { TenderExclusionReason } from '../domain/tenderExclusions.js';
import { pruneOldAiUsageLogs } from '../db/repositories/aiUsageRepo.js';
import { pruneOldPortalScanRuns } from '../db/repositories/portalScanRunsRepo.js';
import { pruneOrphanAgencyNames } from '../db/repositories/agencyHistoryRepo.js';
import { retryPendingFilePurges, reconcileDossiers, ReconcileResult } from './dossierStore.js';
import { canRunHeavyNetworkTask } from './networkMonitor.js';
import { reportIgnoredError } from '../../shared/errors.js';

export interface RetentionReport {
  slimmedCount: number;
  expiredDeletedCount: number;
  expiredWatchingRetiredCount?: number;
  passedRetiredCount: number;
  purgesRetriedCount: number;
  staleAwaitingScopeDeletedCount?: number;
  /** Untouched M&R and PKR 25M-or-less tenders moved to the Filtered out list (MATCH-12). */
  excludedMovedCount?: number;
  reconcileResult: ReconcileResult;
  timestamp: string;
  dryRun: boolean;
  skipped?: boolean;
}

export interface RetentionStatus {
  enabled: boolean;
  graceDays: number;
  passedRetentionDays: number;
  pendingSlimCount: number;
  expiredUnreviewedCount: number;
  pendingExpiredWatchingCount?: number;
  agedOutPassedCount: number;
  pendingPurgesCount: number;
  awaitingScopeCount?: number;
  lastRun: RetentionReport | null;
}

/** Bounds for both retention day settings; the same as `retentionSettingsSchema` (`systemSchemas.ts`). */
const RETENTION_DAYS_MIN = 1;
const RETENTION_DAYS_MAX = 365;
/** `ai_usage_logs` rows older than this many days are pruned by the retention cycle. */
const AI_USAGE_LOG_RETENTION_DAYS = 90;

function clampRetentionDays(raw: number, fallback: number): number {
  if (!Number.isFinite(raw)) return fallback;
  return Math.min(RETENTION_DAYS_MAX, Math.max(RETENTION_DAYS_MIN, Math.round(raw)));
}

/** The grace and Passed retention days, read and clamped one way for the cycle and the status card. */
export function resolveRetentionSettings(overrideGraceDays?: number): {
  graceDays: number;
  passedRetentionDays: number;
} {
  const rawGrace = overrideGraceDays ?? parseInt(getAppSetting('retention_grace_days') || '2', 10);
  const rawPassed = parseInt(getAppSetting('retention_passed_days') || '10', 10);
  return { graceDays: clampRetentionDays(rawGrace, 2), passedRetentionDays: clampRetentionDays(rawPassed, 10) };
}

let retentionRunning = false;
let retentionLastRunAt: string | null = null;
let retentionLastReport: RetentionReport | null = null;

/** Returns current in-process retention cycle state. */
export function getRetentionRuntimeState(): {
  running: boolean;
  lastRunAt: string | null;
  lastReport: RetentionReport | null;
} {
  return {
    running: retentionRunning,
    lastRunAt: retentionLastRunAt,
    lastReport: retentionLastReport
  };
}

/**
 * Runs the automated lifecycle retention daemon
 */
export function runRetentionCycle(
  options: { dryRun?: boolean; forceAll?: boolean; graceDays?: number; scheduled?: boolean } = {}
): RetentionReport {
  const isDryRun = Boolean(options.dryRun);
  const enabled = getAppSetting('retention_auto_clean') !== 'false';

  const report: RetentionReport = {
    slimmedCount: 0,
    expiredDeletedCount: 0,
    passedRetiredCount: 0,
    purgesRetriedCount: 0,
    reconcileResult: {
      orphanFoldersCount: 0,
      orphanFolders: [],
      missingFilesRemovedFromTenders: 0,
      trashCleanedBytes: 0
    },
    timestamp: new Date().toISOString(),
    dryRun: isDryRun
  };

  if (!enabled && !options.forceAll) {
    report.skipped = true;
    return report;
  }

  retentionRunning = true;
  try {
    const { graceDays, passedRetentionDays } = resolveRetentionSettings(options.graceDays);
    const batchCap = 200;

    // 0. Release tenders stuck in 'staging' (e.g. the process died mid-ingest) so they become
    // visible and subject to the expiry rules below.
    if (!isDryRun) {
      releaseStaleStagingTenders(60);
      // Return document jobs whose worker died mid-download to the queue.
      releaseExpiredLeases();
    }

    // 1. Slim Passed tenders (undo window: 2 minutes)
    const pendingSlim = getPassedTendersPendingSlim(2, batchCap);
    if (pendingSlim.length > 0) {
      if (!isDryRun) {
        const slimResult = slimPassedTenders(pendingSlim);
        report.slimmedCount = slimResult.slimmedCount;
      } else {
        report.slimmedCount = pendingSlim.length;
      }
    }

    // 2. Delete expired unreviewed New Opportunities (closing date + graceDays is past)
    const expiredUnreviewed = getExpiredUnreviewedTenderIds(graceDays, batchCap);
    if (expiredUnreviewed.length > 0) {
      if (!isDryRun) {
        const deleteResult = deleteTenders(expiredUnreviewed, 'auto-expired');
        report.expiredDeletedCount = deleteResult.deletedCount;
      } else {
        report.expiredDeletedCount = expiredUnreviewed.length;
      }
    }

    // 2b. Clean up stale awaiting_scope tenders older than 3 days (held for documents that never arrived or matched).
    // Never purge awaiting_scope rows while heavy document tasks are paused due to slow/offline network (G1).
    if (canRunHeavyNetworkTask()) {
      const staleAwaitingScope = getStaleAwaitingScopeTenderIds(3, batchCap);
      if (staleAwaitingScope.length > 0) {
        if (!isDryRun) {
          const deleteResult = deleteTenders(staleAwaitingScope, 'no-track-match', {
            filteredReason: 'documents_unread'
          });
          report.staleAwaitingScopeDeletedCount = deleteResult.deletedCount;
        } else {
          report.staleAwaitingScopeDeletedCount = staleAwaitingScope.length;
        }
      }
    }

    // 2b2. Move untouched M&R and low-value tenders (PKR 25M or less) to the Filtered out list
    // (MATCH-12). Catches tenders listed before the rule and values found later in documents.
    if (!isDryRun) dropExcludingHolderRows(); // P4A-3: a profile whose rules exclude a tender another holder wants lets go of it
    const excluded = getExcludedTenderIds(batchCap);
    for (const [filteredReason, ids] of Object.entries(excluded) as [TenderExclusionReason, string[]][]) {
      if (ids.length === 0) continue;
      if (!isDryRun) {
        const result = deleteTenders(ids, 'no-track-match', { filteredReason, skipEngagedCheck: true });
        report.excludedMovedCount = (report.excludedMovedCount ?? 0) + result.deletedCount;
      } else {
        report.excludedMovedCount = (report.excludedMovedCount ?? 0) + ids.length;
      }
    }

    // 2c. Retire expired Watching tenders (closing date + 7 days has passed without extension)
    const expiredWatching = getExpiredWatchingTenderIds(7, batchCap);
    if (expiredWatching.length > 0) {
      if (!isDryRun) {
        const retireResult = retireExpiredWatchingTenders(expiredWatching);
        report.expiredWatchingRetiredCount = retireResult.retiredCount;
      } else {
        report.expiredWatchingRetiredCount = expiredWatching.length;
      }
    }

    // 3. Retire aged-out slim Passed records (closing_date / passed_at + 10 days is past)
    const agedOutPassed = getAgedOutPassedTenderIds(passedRetentionDays, batchCap);
    if (agedOutPassed.length > 0) {
      if (!isDryRun) {
        const retireResult = deleteTenders(agedOutPassed, 'passed-aged-out');
        report.passedRetiredCount = retireResult.deletedCount;
      } else {
        report.passedRetiredCount = agedOutPassed.length;
      }
    }

    // 4. Clean expired suppression records, Filtered out rows past their keep time, old daily Vision
    // counters and AI usage logs older than 90 days
    if (!isDryRun) {
      cleanExpiredDeletedTenderRecords();
      cleanExpiredFilteredTenders();
      pruneOldDailyVisionCounters(7);
      pruneOldAiUsageLogs(AI_USAGE_LOG_RETENTION_DAYS);
      pruneOldPortalScanRuns(90);
      pruneOrphanAgencyNames();
    }

    // 5. Retry pending locked-file purges
    if (!isDryRun) {
      report.purgesRetriedCount = retryPendingFilePurges();
    }

    // 6. Reconcile dossiers on disk with DB
    // D4-3: the scheduled 5-minute cycle checks every document file hourly, or at once after it slimmed or removed tenders
    const filesChanged = report.slimmedCount + report.expiredDeletedCount + report.passedRetiredCount > 0;
    report.reconcileResult = reconcileDossiers({
      dryRun: isDryRun,
      graceMinutes: 60,
      ...(options.scheduled && !filesChanged ? { fileCheckEveryMs: 60 * 60 * 1000 } : {})
    });

    // Save last run metadata
    if (!isDryRun) {
      setAppSetting('last_retention_run', JSON.stringify(report));
      console.log(
        `[Retention] Cycle completed: ${report.slimmedCount} slimmed, ${report.expiredDeletedCount} expired deleted, ` +
          `${report.passedRetiredCount} passed retired, ${report.purgesRetriedCount} purges retried, ` +
          `${report.reconcileResult.orphanFoldersCount} orphan folders checked.`
      );
    }
  } finally {
    retentionRunning = false;
    retentionLastRunAt = report.timestamp;
    retentionLastReport = report;
  }

  return report;
}

/**
 * Returns current retention system status, configuration, and pending item counts
 */
export function getRetentionStatus(): RetentionStatus {
  const enabled = getAppSetting('retention_auto_clean') !== 'false';
  const { graceDays, passedRetentionDays } = resolveRetentionSettings();

  const pendingSlim = getPassedTendersPendingSlim(2, 500);
  const expiredUnreviewed = getExpiredUnreviewedTenderIds(graceDays, 500);
  const expiredWatching = getExpiredWatchingTenderIds(7, 500);
  const agedOutPassed = getAgedOutPassedTenderIds(passedRetentionDays, 500);

  const pendingPurgesCount = countPendingFilePurges(10);

  let lastRun: RetentionReport | null = null;
  const lastRunRaw = getAppSetting('last_retention_run');
  if (lastRunRaw) {
    try {
      lastRun = JSON.parse(lastRunRaw);
    } catch (err) {
      reportIgnoredError('Retention', err);
    }
  }

  return {
    enabled,
    graceDays,
    passedRetentionDays,
    pendingSlimCount: pendingSlim.length,
    expiredUnreviewedCount: expiredUnreviewed.length,
    pendingExpiredWatchingCount: expiredWatching.length,
    agedOutPassedCount: agedOutPassed.length,
    pendingPurgesCount,
    awaitingScopeCount: countAwaitingScopeTenders(),
    lastRun
  };
}
