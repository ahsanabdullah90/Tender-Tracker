import {
  backupDatabase,
  updatePortalHealth,
  getLastSuccessfulScanTimestamp,
  getLatestDailyBackupTimestamp,
  isRestoreInProgress
} from '../db/index.js';
import { getAppSetting } from '../db/repositories/systemRepo.js';
import { ScanDepth, ScanStatus } from '../../shared/types.js';
import { startCrawlerScan, getActivePortalsList } from '../scrapers/crawlerEngine.js';
import { scanState, type ScanStateStore } from '../scrapers/scanState.js';
import { reclassifyExistingDossiersFromText } from '../services/dossierStore.js';
import { runRetentionCycle } from '../services/retention.js';
import { backfillModelEmbeddings } from '../services/embeddingBackfill.js';
import { runTenderSummaries } from '../services/tenderSummary.js';
import { runEligibilityBatch } from './eligibilityWorker.js';
import { runForEachProfile, runForEachProfileSync, throwFirstFailure } from './profileJobs.js';
import { recordPortalWatchChanges } from '../services/portalWatch.js';
import { AutoPushQueue } from './autoPushQueue.js';
import { drainDocumentQueue, recoverFailedSppraDocumentJobs, type WorkerReport } from './ingestWorker.js';
import { defaultNetworkMonitor, type NetworkMonitor } from '../services/networkMonitor.js';
import { asErrorLike } from '../../shared/errors.js';
import { runBackupMaintenance } from './backupMaintenance.js';
import {
  evaluateMissedDailyBackup,
  evaluateMissedScan,
  isDeepScanDue,
  recheckEarlierDeadlineReviewTenders,
  resetStuckScanningPortals,
  runDocumentQueueStartupHygiene,
  runFitTasks,
  runMissedJobsAtLaunch,
  STARTUP_MISSED_JOBS_DELAY_MS,
  type MissedJobsLaunchReport
} from './schedulerTasks.js';

export { recheckEarlierDeadlineReviewTenders, runMissedJobsAtLaunch, type MissedJobsLaunchReport };

export interface SchedulerPorts {
  startCrawlerScan: (portalId?: string, awaitCompletion?: boolean, opts?: { depth?: ScanDepth }) => Promise<ScanStatus>;
  backupDatabase: () => Promise<unknown>;
  /** Weekly OneDrive copy and monthly VACUUM of the database (quiet hour, nothing running). */
  runBackupMaintenance: (opts: { isBusy: () => boolean }) => unknown;
  runRetentionCycle: (opts?: Parameters<typeof runRetentionCycle>[0]) => unknown;
  backfillModelEmbeddings: (limit?: number) => Promise<unknown>;
  drainDocumentQueue: (opts?: {
    maxBatches?: number;
    batchSize?: number;
    concurrency?: number;
  }) => Promise<WorkerReport>;
  reclassifyExistingDossiersFromText: () => Promise<unknown>;
  /** The AI tender fit check and its weekly line-of-work suggestion, in the AI processing window. */
  runTenderFitCheck: () => Promise<unknown>;
  /** Builds missing or out-of-date structured Summaries (SUM-1), a few per call. */
  runTenderSummaries: () => Promise<unknown>;
  /** Reads the RFP eligibility clauses of high-fit tenders and checks them against the Firm Vault (Phase 1B). */
  runEligibilityChecks: () => Promise<unknown>;
}

export interface SchedulerControllerOptions {
  scanState?: ScanStateStore;
  networkMonitor?: NetworkMonitor;
  ports?: Partial<SchedulerPorts>;
  startupCatchUpDelayMs?: number;
  runMissedJobsInTest?: boolean;
}

function filterDefinedSchedulerPorts(overrides?: Partial<SchedulerPorts>): Partial<SchedulerPorts> {
  if (!overrides) return {};
  return Object.fromEntries(Object.entries(overrides).filter(([, v]) => v !== undefined)) as Partial<SchedulerPorts>;
}

function shouldRunDeepScanNow(nowMs: number = Date.now()): boolean {
  return isDeepScanDue(getAppSetting('last_deep_scan_at'), nowMs);
}

export class SchedulerController {
  private schedulerInterval: NodeJS.Timeout | null = null;
  private retentionInterval: NodeJS.Timeout | null = null;
  private documentQueueInterval: NodeJS.Timeout | null = null;
  private startupDocDrainTimer: NodeJS.Timeout | null = null;
  private startupMissedJobsTimer: NodeJS.Timeout | null = null;
  private missedJobsInFlight: Promise<MissedJobsLaunchReport> | null = null;
  private lastDailyHealthCheck: number = 0;
  private drainingDocTick = false;
  private readonly autoPush = new AutoPushQueue({ isBusy: () => this.isBusy() });
  private unsubscribeScanFinished: (() => void) | null = null;
  private unsubscribeStartupHealthCheck: (() => void) | null = null;
  private readonly scanState: ScanStateStore;
  private readonly networkMonitor: NetworkMonitor;
  private readonly initialPorts?: Partial<SchedulerPorts>;
  private readonly startupCatchUpDelayMs: number;
  private readonly runMissedJobsInTest: boolean;
  private ports: SchedulerPorts;

  constructor(options?: SchedulerControllerOptions) {
    this.scanState = options?.scanState ?? scanState;
    this.networkMonitor = options?.networkMonitor ?? defaultNetworkMonitor;
    this.initialPorts = options?.ports;
    this.startupCatchUpDelayMs = options?.startupCatchUpDelayMs ?? STARTUP_MISSED_JOBS_DELAY_MS;
    this.runMissedJobsInTest = options?.runMissedJobsInTest ?? false;
    this.ports = {
      ...this.createDefaultPorts(),
      ...filterDefinedSchedulerPorts(options?.ports)
    };
  }

  private createDefaultPorts(): SchedulerPorts {
    return {
      startCrawlerScan: (portalId?: string, awaitCompletion?: boolean, opts?: { depth?: ScanDepth }) =>
        startCrawlerScan(portalId, awaitCompletion, {
          ...opts,
          scanState: this.scanState,
          networkMonitor: this.networkMonitor
        }),
      backupDatabase: () => backupDatabase(),
      runBackupMaintenance: opts => runBackupMaintenance(opts),
      runRetentionCycle: opts => runForEachProfileSync('Retention', () => runRetentionCycle(opts)),
      backfillModelEmbeddings: (limit?: number) => backfillModelEmbeddings(limit),
      runTenderFitCheck: async () =>
        throwFirstFailure(await runForEachProfile('Fit check', () => runFitTasks(this.scanState))),
      runTenderSummaries: () => runTenderSummaries(),
      runEligibilityChecks: async () =>
        throwFirstFailure(await runForEachProfile('Eligibility checks', () => runEligibilityBatch())),
      drainDocumentQueue: (opts?: { maxBatches?: number; batchSize?: number; concurrency?: number }) =>
        drainDocumentQueue(opts, {
          scanState: this.scanState,
          networkMonitor: this.networkMonitor
        }),
      reclassifyExistingDossiersFromText: () => reclassifyExistingDossiersFromText()
    };
  }

  getPorts(): Readonly<SchedulerPorts> {
    return { ...this.ports };
  }

  configurePorts(overrides: Partial<SchedulerPorts>): () => void {
    const previous: SchedulerPorts = { ...this.ports };
    this.ports = {
      ...this.ports,
      ...filterDefinedSchedulerPorts(overrides)
    };
    return () => {
      this.ports = previous;
    };
  }

  resetPorts(): void {
    this.ports = {
      ...this.createDefaultPorts(),
      ...filterDefinedSchedulerPorts(this.initialPorts)
    };
  }

  start(overrides?: Partial<SchedulerPorts>): void {
    if (overrides) {
      this.configurePorts(overrides);
    }

    // Ensure idempotency when start() is invoked repeatedly without an intervening stop()
    this.unsubscribeScanFinished?.();
    this.unsubscribeScanFinished = null;

    // 0. Reset any portals stuck in 'scanning' state from a previously interrupted process (Bug B3)
    resetStuckScanningPortals();

    // 0b. Recover expired leases, migrate filenames, recheck earlier deadlines, prune cached pending jobs & queue backfill
    runDocumentQueueStartupHygiene();

    // 0c. Kick off prioritized document drain automatically whenever any crawl finishes
    this.unsubscribeScanFinished = this.scanState.onScanFinished(() => {
      void this.ports
        .drainDocumentQueue()
        .catch(err => console.warn('[Tender Tracker Scheduler] Post-scan document drain error:', err));
      this.checkTenderFit();
      try {
        recordPortalWatchChanges();
      } catch (err) {
        console.warn('[Tender Tracker Scheduler] Portal watch check error:', err);
      }
      this.autoPush.request(); // F-7: queued, runs later when nothing else is busy
    });

    // 1. In test mode (unless opted in), run backup only if overdue; production uses the delayed missed-jobs catch-up (R-3a)
    const deferMissedJobsAtLaunch = process.env.NODE_ENV !== 'test' || this.runMissedJobsInTest;
    if (!deferMissedJobsAtLaunch) {
      const backupDue = evaluateMissedDailyBackup({ latestDailyBackupAt: getLatestDailyBackupTimestamp() }).due;
      if (backupDue && !this.isBusy()) {
        this.ports.backupDatabase().catch(err => console.error('Startup backup error:', err));
      }
    }

    // 2. Initial retention cycle & 5-minute interval for Pass-slimming and cleanup
    try {
      this.ports.runRetentionCycle();
    } catch (err) {
      console.warn('[Tender Tracker Scheduler] Initial retention cycle error:', err);
    }
    if (this.retentionInterval) clearInterval(this.retentionInterval);
    this.retentionInterval = setInterval(
      () => {
        if (isRestoreInProgress()) return; // D2-5: nothing runs against data a restore or Pull is swapping
        try {
          this.ports.runRetentionCycle({ scheduled: true }); // D4-3: the file-existence check runs hourly here
        } catch (err) {
          console.warn('[Tender Tracker Scheduler] Retention cycle error:', err);
        }
        // Upgrade vectors written while the model was unavailable or after edits (no-op if the model is not loaded)
        this.ports
          .backfillModelEmbeddings(100)
          .catch(err => console.warn('[Tender Tracker Scheduler] Embedding backfill error:', err));
      },
      5 * 60 * 1000
    );

    // 2b. Background document worker & deferred heavy-task recovery check every 2 minutes
    // (skips heavy network work when degraded/offline or while a scan is active).
    if (this.documentQueueInterval) clearInterval(this.documentQueueInterval);
    this.documentQueueInterval = setInterval(
      async () => {
        if (this.drainingDocTick || isRestoreInProgress()) return;
        this.drainingDocTick = true;
        try {
          const net = await this.networkMonitor.checkHealth();
          if (!this.networkMonitor.canRunHeavyTask(net)) {
            return;
          }
          if (this.networkMonitor.isDeepScanPending() && !this.scanState.isScanning()) {
            this.networkMonitor.setDeepScanPending(false);
            this.ports
              .startCrawlerScan(undefined, false, { depth: 'deep' })
              .catch(err => console.warn('[Tender Tracker Scheduler] Deep scan resume error:', err));
            return;
          }
          await this.ports.drainDocumentQueue();
          await this.ports.runTenderSummaries();
          await this.ports.runEligibilityChecks();
        } catch (err) {
          console.warn('[Tender Tracker Scheduler] Document queue error:', err);
        } finally {
          this.drainingDocTick = false;
        }
      },
      2 * 60 * 1000
    );

    // 2c. Short non-blocking startup drain so pending Inbox documents begin downloading within seconds
    if (this.startupDocDrainTimer) clearTimeout(this.startupDocDrainTimer);
    this.startupDocDrainTimer = setTimeout(async () => {
      this.startupDocDrainTimer = null;
      try {
        await this.ports.reclassifyExistingDossiersFromText();
        if (this.scanState.isScanning()) return;
        const net = await this.networkMonitor.checkHealth();
        if (!this.networkMonitor.canRunHeavyTask(net)) return;
        await recoverFailedSppraDocumentJobs().catch(err =>
          console.warn('[Tender Tracker Scheduler] SPPRA published-doc recovery note:', err)
        );
        await this.ports.drainDocumentQueue();
      } catch (err) {
        console.warn('[Tender Tracker Scheduler] Startup document drain error:', err);
      }
    }, 4000);

    // 3. R-3a / G-21: Missed jobs at launch (backup, scan, fit check); run daily health check after catch-up scan finishes (B7)
    const scheduleStartupHealthCheck = () => {
      if (this.scanState.isScanning()) {
        this.unsubscribeStartupHealthCheck?.();
        const unsub = this.scanState.onScanFinished(() => {
          unsub();
          if (this.unsubscribeStartupHealthCheck === unsub) {
            this.unsubscribeStartupHealthCheck = null;
          }
          this.runDailyPortalHealthAdvisement().catch(e => console.warn('[Scheduler] Health check error:', e));
        });
        this.unsubscribeStartupHealthCheck = unsub;
      } else {
        this.runDailyPortalHealthAdvisement().catch(e => console.warn('[Scheduler] Health check error:', e));
      }
    };

    if (this.startupMissedJobsTimer) clearTimeout(this.startupMissedJobsTimer);
    if (deferMissedJobsAtLaunch) {
      this.startupMissedJobsTimer = setTimeout(() => {
        this.startupMissedJobsTimer = null;
        void this.runMissedJobsAtLaunch()
          .then(report => {
            if (report.scanPromise) {
              report.scanPromise.then(scheduleStartupHealthCheck).catch(err => {
                console.warn('[Scheduler] Catch-up scan error:', err);
                scheduleStartupHealthCheck();
              });
            } else {
              scheduleStartupHealthCheck();
            }
          })
          .catch(err => {
            console.warn('[Scheduler] Launch missed-jobs catch-up error:', err);
            scheduleStartupHealthCheck();
          });
      }, this.startupCatchUpDelayMs);
    } else {
      const catchUpTask = this.checkAndTriggerCatchUpScan();
      if (catchUpTask) {
        catchUpTask.then(scheduleStartupHealthCheck).catch(err => {
          console.warn('[Scheduler] Catch-up scan error:', err);
          scheduleStartupHealthCheck();
        });
      } else {
        scheduleStartupHealthCheck();
      }
    }

    // 4. Periodic watchdog check every 30 minutes
    if (this.schedulerInterval) clearInterval(this.schedulerInterval);
    this.schedulerInterval = setInterval(
      () => {
        // Run backup check periodically so backups occur daily during long uptimes
        // D4-2: the daily backup freezes the app for about 1.6 s, so it waits while a scan or document tick runs
        if (!this.isBusy()) this.ports.backupDatabase().catch(err => console.error('Periodic backup error:', err));
        try {
          this.ports.runBackupMaintenance({ isBusy: () => this.isBusy() });
        } catch (err) {
          console.warn('[Tender Tracker Scheduler] Backup maintenance error:', err);
        }
        const catchUpStarted = this.checkAndTriggerCatchUpScan();
        if (!catchUpStarted && shouldRunDeepScanNow()) {
          this.ports.startCrawlerScan(undefined, false, { depth: 'deep' });
        }
        this.checkTenderFit();

        // Check broken/offline links once every 24 hours
        if (Date.now() - this.lastDailyHealthCheck > 24 * 60 * 60 * 1000) {
          this.runDailyPortalHealthAdvisement();
        }
      },
      30 * 60 * 1000
    );
  }

  stop(): void {
    this.autoPush.stop();
    this.unsubscribeScanFinished?.();
    this.unsubscribeScanFinished = null;
    this.unsubscribeStartupHealthCheck?.();
    this.unsubscribeStartupHealthCheck = null;
    if (this.startupDocDrainTimer) clearTimeout(this.startupDocDrainTimer);
    if (this.startupMissedJobsTimer) clearTimeout(this.startupMissedJobsTimer);
    if (this.schedulerInterval) clearInterval(this.schedulerInterval);
    if (this.retentionInterval) clearInterval(this.retentionInterval);
    if (this.documentQueueInterval) clearInterval(this.documentQueueInterval);
    this.startupDocDrainTimer = null;
    this.startupMissedJobsTimer = null;
    this.schedulerInterval = null;
    this.retentionInterval = null;
    this.documentQueueInterval = null;
    this.missedJobsInFlight = null;
    this.lastDailyHealthCheck = 0;
  }

  /** True while a scan, document tick, restore, or OneDrive auto-push runs. */
  isBusy(): boolean {
    return this.scanState.isScanning() || this.drainingDocTick || isRestoreInProgress() || this.autoPush.isActive();
  }

  private checkTenderFit(): void {
    this.ports
      .runTenderFitCheck()
      .catch(err => console.warn('[Tender Tracker Scheduler] Tender fit check error:', err));
  }

  /** Runs missed startup jobs (daily backup, scheduled scan, fit check) with duplicate-concurrency protection (R-3a). */
  runMissedJobsAtLaunch(options?: { nowMs?: number }): Promise<MissedJobsLaunchReport> {
    if (this.missedJobsInFlight) {
      const skipped = { triggered: false, reason: 'already_running' };
      return Promise.resolve({ skippedAll: 'already_running', backup: skipped, scan: skipped, fitCheck: skipped });
    }
    const run = runMissedJobsAtLaunch({
      nowMs: options?.nowMs,
      networkMonitor: this.networkMonitor,
      isScanning: () => this.scanState.isScanning(),
      isBusy: () => this.isBusy(),
      backupDatabase: () => this.ports.backupDatabase(),
      startCrawlerScan: (portalId, awaitCompletion, opts) =>
        this.ports.startCrawlerScan(portalId, awaitCompletion, opts),
      runTenderFitCheck: () => this.ports.runTenderFitCheck()
    }).finally(() => {
      if (this.missedJobsInFlight === run) this.missedJobsInFlight = null;
    });
    this.missedJobsInFlight = run;
    return run;
  }

  private checkAndTriggerCatchUpScan(nowMs: number = Date.now()): Promise<unknown> | void {
    try {
      if (this.scanState.isScanning() || isRestoreInProgress()) return;
      const decision = evaluateMissedScan({
        lastFullScanAt: getAppSetting('last_full_scan_at'),
        lastSuccessfulScanAt: getLastSuccessfulScanTimestamp(),
        lastDeepScanAt: getAppSetting('last_deep_scan_at'),
        nowMs
      });
      if (!decision.due) return;

      const net = this.networkMonitor.getCachedStatus();
      const canRun =
        this.networkMonitor.canRunLightTask(net) &&
        (decision.depth !== 'deep' || this.networkMonitor.canRunHeavyTask(net));
      if (!canRun) {
        if (decision.depth === 'deep') this.networkMonitor.setDeepScanPending(true);
        console.log(
          `[Tender Tracker Scheduler] Deferring catch-up ${decision.depth} scan while network is ${net.state}.`
        );
        return;
      }
      const ageNote =
        decision.hoursSinceLastScan !== undefined
          ? `Last scan was ${decision.hoursSinceLastScan.toFixed(1)}h ago.`
          : 'No previous scan recorded.';
      console.log(`[Tender Tracker Scheduler] ${ageNote} Starting ${decision.depth} catch-up scan...`);
      return this.ports.startCrawlerScan(undefined, false, { depth: decision.depth });
    } catch (err) {
      console.warn('[Tender Tracker Scheduler] Catch-up check failed:', err);
    }
  }

  /**
   * Daily health check for portals marked offline_broken or in error state.
   * Prevents continuous scan timeouts while keeping the operator advised daily.
   */
  private async runDailyPortalHealthAdvisement() {
    try {
      const net = await this.networkMonitor.checkHealth();
      if (!this.networkMonitor.canRunHeavyTask(net)) {
        return;
      }
      const portals = getActivePortalsList();
      const problemPortals = portals.filter(
        p => p.accessMode === 'offline_broken' || p.verifiedStatus.toLowerCase().includes('broken')
      );
      let checkedCount = 0;

      for (const portal of problemPortals) {
        // Test single portal scan quietly to see if authority restored domain (Bug B2)
        try {
          await this.ports.startCrawlerScan(portal.id, true);
          checkedCount++;
        } catch (errCaught) {
          const err = asErrorLike(errCaught);
          checkedCount++;
          updatePortalHealth(portal.id, {
            last_error_message: `Daily health check: Portal remains unreachable (${err.message})`
          });
        }
      }

      // Set lastDailyHealthCheck only after portals were actually checked (docs/16 B7)
      if (checkedCount > 0 || problemPortals.length === 0) {
        this.lastDailyHealthCheck = Date.now();
      }
    } catch (e) {
      console.warn('[Tender Tracker Scheduler] Daily health advisement check note:', e);
    }
  }
}

export const defaultScheduler = new SchedulerController();

export function initStartupScheduler(overrides?: Partial<SchedulerPorts>): void {
  defaultScheduler.start(overrides);
}

export function stopStartupScheduler(): void {
  defaultScheduler.stop();
}

export function configureSchedulerPorts(overrides: Partial<SchedulerPorts>): () => void {
  return defaultScheduler.configurePorts(overrides);
}

export function resetSchedulerPorts(): void {
  defaultScheduler.resetPorts();
}

export function getSchedulerPorts(): Readonly<SchedulerPorts> {
  return defaultScheduler.getPorts();
}
