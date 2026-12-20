import {
  updatePortalHealth,
  getScanningPortalIds,
  releaseExpiredLeases,
  reconcileStaleTenderDocFetchStatuses,
  pruneAlreadyCachedPendingJobs,
  backfillExistingTenderDocumentJobs,
  queueNotCheckedTenders,
  queueFixableTenders,
  getEarlierDeadlineReviewTenders,
  setTenderDeadline,
  clearTenderReviewFlag,
  getLastSuccessfulScanTimestamp,
  isRestoreInProgress,
  listBackups,
  countAwaitingFit,
  getFitEngine,
  getAiProcessingWindowConfig,
  planFitCall,
  type FitEngine
} from '../db/index.js';
import { getAppSetting, setAppSetting } from '../db/repositories/systemRepo.js';
import { isRotatingBackupName } from '../domain/backupPolicy.js';
import { formatClosingDate } from '../domain/dateParser.js';
import { findSubmissionDeadlines } from '../services/documentFieldExtractor.js';
import { migrateDossierFilenames } from '../services/dossierStore.js';
import { sweepRepublishedDuplicates } from '../services/republishedDuplicates.js';
import { runFitProfileTuneUp } from '../services/fitProfileTuner.js';
import { getTenderFitRuntimeState, runTenderFitCheck, type FitChangeNotifier } from '../services/tenderFit.js';
import { defaultNetworkMonitor, type NetworkMonitor } from '../services/networkMonitor.js';
import { isWithinDeepSeekOffPeakUtc, type AiProcessingWindowConfig } from '../../shared/aiSchedule.js';
import { getPktDateKey } from '../../shared/pktDate.js';
import { asErrorLike, reportIgnoredError } from '../../shared/errors.js';
import type { ScanDepth } from '../../shared/types.js';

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
const DOCUMENT_BACKFILL_SWEEP_KEY = 'migration_document_backfill_v1_2026_12';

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
    // Open tenders whose documents were never checked get queued once (DR-2, D-8).
    const notChecked = queueNotCheckedTenders();
    // After an update, open tenders whose files failed or were not published are asked again once (DR-5).
    const selfChecked = queueFixableTenders();
    if (
      releasedLeases > 0 ||
      filesRenamed > 0 ||
      reviewedResolved > 0 ||
      pruned > 0 ||
      reconciledStatuses > 0 ||
      backfilled > 0 ||
      notChecked > 0 ||
      selfChecked > 0
    ) {
      console.log(
        `[Tender Tracker Scheduler] Document queue hygiene: released ${releasedLeases} expired lease(s), renamed ${filesRenamed} file(s), resolved ${reviewedResolved} corrigendum deadline(s), pruned ${pruned} already-cached job(s), reconciled ${reconciledStatuses} status(es), queued ${backfilled} backfill, ${notChecked} not-checked and ${selfChecked} self-check tender(s).`
      );
    }
  } catch (err) {
    console.warn('[Tender Tracker Scheduler] Document queue startup hygiene note:', err);
  }
}

export const DEFAULT_SCAN_INTERVAL_HOURS = 12;
export const DEFAULT_DEEP_SCAN_INTERVAL_HOURS = 24;
export const DAILY_BACKUP_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const STARTUP_MISSED_JOBS_DELAY_MS = 1500;

export interface MissedScanDecision {
  due: boolean;
  depth: ScanDepth;
  reason: 'no_previous_scan' | 'invalid_timestamp' | 'overdue' | 'up_to_date';
  hoursSinceLastScan?: number;
}

export interface MissedBackupDecision {
  due: boolean;
  reason: 'no_backup' | 'invalid_timestamp' | 'prior_pkt_day' | 'older_than_24h' | 'up_to_date';
}

export interface MissedFitCheckDecision {
  due: boolean;
  pendingCount: number;
  reason: 'pending_items' | 'up_to_date' | 'off' | 'not_connected' | 'busy' | 'backing_off' | 'waiting_for_offpeak';
}

export interface MissedJobOutcome {
  triggered: boolean;
  reason: string;
  depth?: ScanDepth;
  pendingCount?: number;
  error?: string;
}

export interface MissedJobsLaunchReport {
  skippedAll?: 'already_running' | 'restore_in_progress';
  backup: MissedJobOutcome;
  scan: MissedJobOutcome;
  fitCheck: MissedJobOutcome;
  scanPromise?: Promise<unknown>;
}

export interface MissedJobsLaunchDeps {
  nowMs?: number;
  intervalHours?: number;
  deepIntervalHours?: number;
  networkMonitor?: NetworkMonitor;
  isScanning?: () => boolean;
  isBusy?: () => boolean;
  isRestoreInProgress?: () => boolean;
  getLastFullScanAt?: () => string | null;
  getLastDeepScanAt?: () => string | null;
  getLastSuccessfulScanAt?: () => string | null;
  getLatestDailyBackupAt?: (nowMs: number) => string | null;
  countAwaitingFit?: () => number;
  getFitEngine?: () => FitEngine;
  getAiProcessingWindowConfig?: () => AiProcessingWindowConfig;
  getTenderFitRuntimeState?: () => { running: boolean; retryAfterMs: number };
  backupDatabase: () => Promise<unknown>;
  startCrawlerScan: (portalId?: string, awaitCompletion?: boolean, opts?: { depth?: ScanDepth }) => Promise<unknown>;
  runTenderFitCheck: () => Promise<unknown>;
}

/** True when no deep scan is recorded or the last deep scan is at least `deepIntervalHours` old. */
export function isDeepScanDue(
  lastDeepScanAt: string | null,
  nowMs: number = Date.now(),
  deepIntervalHours: number = DEFAULT_DEEP_SCAN_INTERVAL_HOURS
): boolean {
  if (!lastDeepScanAt) return true;
  const lastDeepMs = Date.parse(lastDeepScanAt);
  return !Number.isFinite(lastDeepMs) || (nowMs - lastDeepMs) / (1000 * 60 * 60) >= deepIntervalHours;
}

/** Evaluates whether a scheduled catch-up scan is due based on the full-scan clock (OPS-2 / R-3a). */
export function evaluateMissedScan(opts: {
  lastFullScanAt: string | null;
  lastSuccessfulScanAt: string | null;
  lastDeepScanAt: string | null;
  nowMs?: number;
  intervalHours?: number;
  deepIntervalHours?: number;
}): MissedScanDecision {
  const nowMs = opts.nowMs ?? Date.now();
  const intervalHours = opts.intervalHours ?? DEFAULT_SCAN_INTERVAL_HOURS;
  const deepIntervalHours = opts.deepIntervalHours ?? DEFAULT_DEEP_SCAN_INTERVAL_HOURS;
  const depth: ScanDepth = isDeepScanDue(opts.lastDeepScanAt, nowMs, deepIntervalHours) ? 'deep' : 'quick';
  const lastScanStr = opts.lastFullScanAt || opts.lastSuccessfulScanAt;

  if (!lastScanStr) {
    return { due: true, depth, reason: 'no_previous_scan' };
  }
  const lastMs = Date.parse(lastScanStr);
  if (!Number.isFinite(lastMs)) {
    return { due: true, depth, reason: 'invalid_timestamp' };
  }
  const hoursSinceLastScan = (nowMs - lastMs) / (1000 * 60 * 60);
  if (hoursSinceLastScan >= intervalHours) {
    return { due: true, depth, reason: 'overdue', hoursSinceLastScan };
  }
  return { due: false, depth, reason: 'up_to_date', hoursSinceLastScan };
}

/** Evaluates whether today's PKT daily backup is missing or stale (> 24h or prior PKT day) (R-3a / G-21). */
export function evaluateMissedDailyBackup(opts: {
  latestDailyBackupAt: string | null;
  nowMs?: number;
}): MissedBackupDecision {
  if (!opts.latestDailyBackupAt) {
    return { due: true, reason: 'no_backup' };
  }
  const latestMs = Date.parse(opts.latestDailyBackupAt);
  if (!Number.isFinite(latestMs)) {
    return { due: true, reason: 'invalid_timestamp' };
  }
  const nowMs = opts.nowMs ?? Date.now();
  if (nowMs - latestMs >= DAILY_BACKUP_MAX_AGE_MS) {
    return { due: true, reason: 'older_than_24h' };
  }
  if (getPktDateKey(latestMs) !== getPktDateKey(nowMs)) {
    return { due: true, reason: 'prior_pkt_day' };
  }
  return { due: false, reason: 'up_to_date' };
}

/** Returns the ISO timestamp of the newest non-safety rotating backup, or `null` if none exists. */
export function getLatestDailyBackupTimestamp(nowMs: number = Date.now()): string | null {
  try {
    const backups = listBackups(nowMs);
    const latest = backups.find(b => b.kind !== 'safety' && isRotatingBackupName(b.name));
    return latest ? latest.created_at : null;
  } catch (err) {
    reportIgnoredError('Scheduler', err);
    return null;
  }
}

/** Evaluates whether the AI tender fit check should run at launch, respecting off-peak/schedule rules (R-3a / G-21). */
export function evaluateMissedFitCheck(opts: {
  pendingCount: number;
  engine: FitEngine;
  windowConfig: AiProcessingWindowConfig;
  runtimeState: { running: boolean; retryAfterMs: number };
  nowMs?: number;
}): MissedFitCheckDecision {
  const nowMs = opts.nowMs ?? Date.now();
  if (opts.pendingCount <= 0) {
    return { due: false, pendingCount: 0, reason: 'up_to_date' };
  }
  if (opts.engine.state !== 'ok') {
    return { due: false, pendingCount: opts.pendingCount, reason: opts.engine.state };
  }
  if (opts.runtimeState.running) {
    return { due: false, pendingCount: opts.pendingCount, reason: 'busy' };
  }
  if (nowMs < opts.runtimeState.retryAfterMs) {
    return { due: false, pendingCount: opts.pendingCount, reason: 'backing_off' };
  }
  const plan = planFitCall(opts.engine, isWithinDeepSeekOffPeakUtc(nowMs), opts.windowConfig, nowMs);
  if (!plan.allowed) {
    return { due: false, pendingCount: opts.pendingCount, reason: 'waiting_for_offpeak' };
  }
  return { due: true, pendingCount: opts.pendingCount, reason: 'pending_items' };
}

/**
 * R-3a / G-21: Runs any missed scheduled jobs on app launch (daily backup, scheduled scan, AI tender fit check).
 * Runs backup before kicking off a scan so the daily snapshot does not collide with an active crawl,
 * respects offline/degraded network, busy/restore guards, and DeepSeek off-peak / custom AI windows.
 */
export async function runMissedJobsAtLaunch(deps: MissedJobsLaunchDeps): Promise<MissedJobsLaunchReport> {
  const nowMs = deps.nowMs ?? Date.now();
  const checkRestore = deps.isRestoreInProgress ?? isRestoreInProgress;
  if (checkRestore()) {
    const skipped: MissedJobOutcome = { triggered: false, reason: 'restore_in_progress' };
    return { skippedAll: 'restore_in_progress', backup: skipped, scan: skipped, fitCheck: skipped };
  }

  const netMonitor = deps.networkMonitor ?? defaultNetworkMonitor;
  const isScanning = deps.isScanning ?? (() => false);
  const isBusy = deps.isBusy ?? (() => isScanning() || checkRestore());

  // 1. Daily backup catch-up (awaited before scan so it runs while idle and never collides with crawl)
  let backupOutcome: MissedJobOutcome = { triggered: false, reason: 'up_to_date' };
  try {
    const latestBackupAt = (deps.getLatestDailyBackupAt ?? getLatestDailyBackupTimestamp)(nowMs);
    const decision = evaluateMissedDailyBackup({ latestDailyBackupAt: latestBackupAt, nowMs });
    if (!decision.due) {
      backupOutcome = { triggered: false, reason: decision.reason };
    } else if (isBusy()) {
      backupOutcome = { triggered: false, reason: 'busy' };
    } else {
      console.log(`[Tender Tracker Scheduler] Catch-up daily backup due at launch (${decision.reason}).`);
      try {
        await deps.backupDatabase();
        backupOutcome = { triggered: true, reason: decision.reason };
      } catch (err) {
        const msg = asErrorLike(err).message;
        console.error('[Tender Tracker Scheduler] Launch catch-up backup error:', err);
        backupOutcome = { triggered: true, reason: decision.reason, error: msg };
      }
    }
  } catch (err) {
    const msg = asErrorLike(err).message;
    console.warn('[Tender Tracker Scheduler] Launch catch-up backup check failed:', err);
    backupOutcome = { triggered: false, reason: 'error', error: msg };
  }

  // 2. Scheduled scan catch-up (non-blocking kick-off; scanPromise returned so health check can chain after it)
  let scanOutcome: MissedJobOutcome = { triggered: false, reason: 'up_to_date' };
  let scanPromise: Promise<unknown> | undefined;
  try {
    const decision = evaluateMissedScan({
      lastFullScanAt: (deps.getLastFullScanAt ?? (() => getAppSetting('last_full_scan_at')))(),
      lastSuccessfulScanAt: (deps.getLastSuccessfulScanAt ?? getLastSuccessfulScanTimestamp)(),
      lastDeepScanAt: (deps.getLastDeepScanAt ?? (() => getAppSetting('last_deep_scan_at')))(),
      nowMs,
      intervalHours: deps.intervalHours,
      deepIntervalHours: deps.deepIntervalHours
    });
    if (!decision.due) {
      scanOutcome = { triggered: false, reason: decision.reason, depth: decision.depth };
    } else if (isScanning() || checkRestore()) {
      scanOutcome = { triggered: false, reason: 'busy', depth: decision.depth };
    } else {
      const net = netMonitor.getCachedStatus();
      const canRun = netMonitor.canRunLightTask(net) && (decision.depth !== 'deep' || netMonitor.canRunHeavyTask(net));
      if (!canRun) {
        if (decision.depth === 'deep') netMonitor.setDeepScanPending(true);
        console.log(
          `[Tender Tracker Scheduler] Deferring launch catch-up ${decision.depth} scan while network is ${net.state}.`
        );
        scanOutcome = { triggered: false, reason: 'offline', depth: decision.depth };
      } else {
        const ageNote =
          decision.hoursSinceLastScan !== undefined
            ? `Last scan was ${decision.hoursSinceLastScan.toFixed(1)}h ago.`
            : 'No previous scan recorded.';
        console.log(`[Tender Tracker Scheduler] ${ageNote} Starting ${decision.depth} launch catch-up scan...`);
        scanPromise = deps.startCrawlerScan(undefined, false, { depth: decision.depth });
        scanPromise.catch(err => console.warn('[Tender Tracker Scheduler] Launch catch-up scan error:', err));
        scanOutcome = { triggered: true, reason: decision.reason, depth: decision.depth };
      }
    }
  } catch (err) {
    const msg = asErrorLike(err).message;
    console.warn('[Tender Tracker Scheduler] Launch catch-up scan check failed:', err);
    scanOutcome = { triggered: false, reason: 'error', error: msg };
  }

  // 3. AI tender fit check catch-up (non-blocking kick-off when items await fit & window/network allow)
  let fitOutcome: MissedJobOutcome = { triggered: false, reason: 'up_to_date', pendingCount: 0 };
  try {
    const decision = evaluateMissedFitCheck({
      pendingCount: (deps.countAwaitingFit ?? countAwaitingFit)(),
      engine: (deps.getFitEngine ?? getFitEngine)(),
      windowConfig: (deps.getAiProcessingWindowConfig ?? getAiProcessingWindowConfig)(),
      runtimeState: (deps.getTenderFitRuntimeState ?? getTenderFitRuntimeState)(),
      nowMs
    });
    if (!decision.due) {
      fitOutcome = { triggered: false, reason: decision.reason, pendingCount: decision.pendingCount };
    } else if (checkRestore()) {
      fitOutcome = { triggered: false, reason: 'busy', pendingCount: decision.pendingCount };
    } else {
      const net = netMonitor.getCachedStatus();
      if (!netMonitor.canRunLightTask(net)) {
        fitOutcome = { triggered: false, reason: 'offline', pendingCount: decision.pendingCount };
      } else {
        console.log(
          `[Tender Tracker Scheduler] Catch-up AI tender fit check due at launch (${decision.pendingCount} awaiting).`
        );
        void deps
          .runTenderFitCheck()
          .catch(err => console.warn('[Tender Tracker Scheduler] Launch catch-up fit check error:', err));
        fitOutcome = { triggered: true, reason: decision.reason, pendingCount: decision.pendingCount };
      }
    }
  } catch (err) {
    const msg = asErrorLike(err).message;
    console.warn('[Tender Tracker Scheduler] Launch catch-up fit check evaluation failed:', err);
    fitOutcome = { triggered: false, reason: 'error', error: msg };
  }

  return { backup: backupOutcome, scan: scanOutcome, fitCheck: fitOutcome, scanPromise };
}
