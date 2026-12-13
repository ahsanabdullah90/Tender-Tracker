import { getPktDateKey } from '../../shared/pktDate.js';
import { backupDatabase, updatePortalHealth, getLastSuccessfulScanTimestamp } from '../db/index.js';
import { getAppSetting } from '../db/repositories/systemRepo.js';
import { ScanDepth, ScanStatus, DigestSummary } from '../../shared/types.js';
import { startCrawlerScan, getActivePortalsList } from '../scrapers/crawlerEngine.js';
import { scanState, type ScanStateStore } from '../scrapers/scanState.js';
import { reclassifyExistingDossiersFromText } from '../services/dossierStore.js';
import { runRetentionCycle } from '../services/retention.js';
import { backfillModelEmbeddings } from '../services/embeddingBackfill.js';
import { runTenderFitCheck } from '../services/tenderFit.js';
import { runTenderSummaries } from '../services/tenderSummary.js';
import { recordPortalWatchChanges } from '../services/portalWatch.js';
import { drainDocumentQueue, recoverFailedSppraDocumentJobs, type WorkerReport } from './ingestWorker.js';
import { defaultNetworkMonitor, type NetworkMonitor } from '../services/networkMonitor.js';
import { sendDigestEmail as sendSmtpDigestEmail, type SmtpDeliveryConfig } from '../services/smtpDigest.js';
import { validateExternalHttpUrl } from '../services/urlSafety.js';
import { asErrorLike } from '../../shared/errors.js';
import { runBackupMaintenance } from './backupMaintenance.js';
import {
  dispatchDailyDigest,
  recheckEarlierDeadlineReviewTenders,
  resetStuckScanningPortals,
  runDocumentQueueStartupHygiene
} from './schedulerTasks.js';

export { getPktDateKey, recheckEarlierDeadlineReviewTenders };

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
  sendDigestWebhook: (webhookUrl: string, payload: DigestSummary) => Promise<void>;
  sendDigestEmail: (config: SmtpDeliveryConfig, payload: DigestSummary) => Promise<void>;
  /** The AI tender fit check (does nothing outside DeepSeek's off-peak hours). */
  runTenderFitCheck: () => Promise<unknown>;
  /** Builds missing or out-of-date structured Summaries (SUM-1), a few per call. */
  runTenderSummaries: () => Promise<unknown>;
}

export interface SchedulerControllerOptions {
  scanState?: ScanStateStore;
  networkMonitor?: NetworkMonitor;
  ports?: Partial<SchedulerPorts>;
}

function filterDefinedSchedulerPorts(overrides?: Partial<SchedulerPorts>): Partial<SchedulerPorts> {
  if (!overrides) return {};
  return {
    ...(overrides.startCrawlerScan !== undefined ? { startCrawlerScan: overrides.startCrawlerScan } : {}),
    ...(overrides.backupDatabase !== undefined ? { backupDatabase: overrides.backupDatabase } : {}),
    ...(overrides.runBackupMaintenance !== undefined ? { runBackupMaintenance: overrides.runBackupMaintenance } : {}),
    ...(overrides.runRetentionCycle !== undefined ? { runRetentionCycle: overrides.runRetentionCycle } : {}),
    ...(overrides.backfillModelEmbeddings !== undefined
      ? { backfillModelEmbeddings: overrides.backfillModelEmbeddings }
      : {}),
    ...(overrides.drainDocumentQueue !== undefined ? { drainDocumentQueue: overrides.drainDocumentQueue } : {}),
    ...(overrides.reclassifyExistingDossiersFromText !== undefined
      ? { reclassifyExistingDossiersFromText: overrides.reclassifyExistingDossiersFromText }
      : {}),
    ...(overrides.sendDigestWebhook !== undefined ? { sendDigestWebhook: overrides.sendDigestWebhook } : {}),
    ...(overrides.sendDigestEmail !== undefined ? { sendDigestEmail: overrides.sendDigestEmail } : {}),
    ...(overrides.runTenderFitCheck !== undefined ? { runTenderFitCheck: overrides.runTenderFitCheck } : {}),
    ...(overrides.runTenderSummaries !== undefined ? { runTenderSummaries: overrides.runTenderSummaries } : {})
  };
}

function shouldRunDeepScanNow(nowMs: number = Date.now()): boolean {
  const lastDeepStr = getAppSetting('last_deep_scan_at');
  if (!lastDeepStr) return true;
  const lastDeepMs = new Date(lastDeepStr).getTime();
  return !Number.isFinite(lastDeepMs) || (nowMs - lastDeepMs) / (1000 * 60 * 60) >= 24;
}

export class SchedulerController {
  private schedulerInterval: NodeJS.Timeout | null = null;
  private retentionInterval: NodeJS.Timeout | null = null;
  private documentQueueInterval: NodeJS.Timeout | null = null;
  private startupDocDrainTimer: NodeJS.Timeout | null = null;
  private lastDailyHealthCheck: number = 0;
  private drainingDocTick = false;
  private unsubscribeScanFinished: (() => void) | null = null;
  private unsubscribeStartupHealthCheck: (() => void) | null = null;
  private readonly scanState: ScanStateStore;
  private readonly networkMonitor: NetworkMonitor;
  private readonly initialPorts?: Partial<SchedulerPorts>;
  private ports: SchedulerPorts;

  constructor(options?: SchedulerControllerOptions) {
    this.scanState = options?.scanState ?? scanState;
    this.networkMonitor = options?.networkMonitor ?? defaultNetworkMonitor;
    this.initialPorts = options?.ports;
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
      runRetentionCycle: opts => runRetentionCycle(opts),
      backfillModelEmbeddings: (limit?: number) => backfillModelEmbeddings(limit),
      runTenderFitCheck: () => runTenderFitCheck({ scanState: this.scanState }),
      runTenderSummaries: () => runTenderSummaries(),
      drainDocumentQueue: (opts?: { maxBatches?: number; batchSize?: number; concurrency?: number }) =>
        drainDocumentQueue(opts, {
          scanState: this.scanState,
          networkMonitor: this.networkMonitor
        }),
      reclassifyExistingDossiersFromText: () => reclassifyExistingDossiersFromText(),
      sendDigestWebhook: async (webhookUrl: string, payload: DigestSummary) => {
        const verdict = validateExternalHttpUrl(webhookUrl);
        if (!verdict.valid) {
          throw new Error(`Blocked unsafe digest webhook URL: ${verdict.reason || 'invalid'}`);
        }
        const res = await fetch(webhookUrl, {
          method: 'POST',
          redirect: 'manual',
          signal: AbortSignal.timeout(15000),
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        if (!res.ok) {
          await res.body?.cancel?.().catch(() => {});
          throw new Error(`Digest webhook responded with HTTP ${res.status}`);
        }
      },
      sendDigestEmail: async (config: SmtpDeliveryConfig, payload: DigestSummary) => {
        await sendSmtpDigestEmail(config, payload);
      }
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
    });

    // 1. Run database backup on startup if needed
    this.ports.backupDatabase().catch(err => console.error('Startup backup error:', err));

    // 2. Initial retention cycle & 5-minute interval for Pass-slimming and cleanup
    try {
      this.ports.runRetentionCycle();
    } catch (err) {
      console.warn('[Tender Tracker Scheduler] Initial retention cycle error:', err);
    }
    if (this.retentionInterval) clearInterval(this.retentionInterval);
    this.retentionInterval = setInterval(
      () => {
        try {
          this.ports.runRetentionCycle();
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
        if (this.drainingDocTick) return;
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
      this.checkTenderFit();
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

    // 2. Check if a catch-up scan is required; run daily health check after it finishes (docs/16 B7)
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

    const catchUpTask = this.checkAndTriggerCatchUpScan();
    if (catchUpTask) {
      catchUpTask.then(scheduleStartupHealthCheck).catch(err => {
        console.warn('[Scheduler] Catch-up scan error:', err);
        scheduleStartupHealthCheck();
      });
    } else {
      scheduleStartupHealthCheck();
    }

    // 3b. Opt-in once-per-PKT-day digest webhook dispatch
    this.maybeDispatchDailyDigest().catch(err => console.warn('[Tender Tracker Scheduler] Digest dispatch note:', err));

    // 4. Periodic watchdog check every 30 minutes
    if (this.schedulerInterval) clearInterval(this.schedulerInterval);
    this.schedulerInterval = setInterval(
      () => {
        // Run backup check periodically so backups occur daily during long uptimes
        this.ports.backupDatabase().catch(err => console.error('Periodic backup error:', err));
        try {
          this.ports.runBackupMaintenance({ isBusy: () => this.scanState.isScanning() || this.drainingDocTick });
        } catch (err) {
          console.warn('[Tender Tracker Scheduler] Backup maintenance error:', err);
        }
        const catchUpStarted = this.checkAndTriggerCatchUpScan();
        if (!catchUpStarted && shouldRunDeepScanNow()) {
          this.ports.startCrawlerScan(undefined, false, { depth: 'deep' });
        }
        this.maybeDispatchDailyDigest().catch(err =>
          console.warn('[Tender Tracker Scheduler] Digest dispatch note:', err)
        );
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
    this.unsubscribeScanFinished?.();
    this.unsubscribeScanFinished = null;
    this.unsubscribeStartupHealthCheck?.();
    this.unsubscribeStartupHealthCheck = null;
    if (this.startupDocDrainTimer) {
      clearTimeout(this.startupDocDrainTimer);
      this.startupDocDrainTimer = null;
    }
    if (this.schedulerInterval) {
      clearInterval(this.schedulerInterval);
      this.schedulerInterval = null;
    }
    if (this.retentionInterval) {
      clearInterval(this.retentionInterval);
      this.retentionInterval = null;
    }
    if (this.documentQueueInterval) {
      clearInterval(this.documentQueueInterval);
      this.documentQueueInterval = null;
    }
    this.lastDailyHealthCheck = 0;
  }

  private checkTenderFit(): void {
    this.ports
      .runTenderFitCheck()
      .catch(err => console.warn('[Tender Tracker Scheduler] Tender fit check error:', err));
  }

  private checkAndTriggerCatchUpScan(): Promise<unknown> | void {
    try {
      const lastFullScan = getAppSetting('last_full_scan_at');
      const lastScanStr = lastFullScan || getLastSuccessfulScanTimestamp();
      const net = this.networkMonitor.getCachedStatus();

      if (!lastScanStr) {
        const depth: ScanDepth = shouldRunDeepScanNow() ? 'deep' : 'quick';
        if (
          !this.networkMonitor.canRunLightTask(net) ||
          (depth === 'deep' && !this.networkMonitor.canRunHeavyTask(net))
        ) {
          if (depth === 'deep') this.networkMonitor.setDeepScanPending(true);
          console.log(`[Tender Tracker Scheduler] Deferring initial ${depth} scan while network is ${net.state}.`);
          return;
        }
        console.log('[Tender Tracker Scheduler] No previous scan recorded. Initiating background crawl...');
        return this.ports.startCrawlerScan(undefined, false, { depth });
      }

      const lastScan = new Date(lastScanStr).getTime();
      const now = Date.now();
      const hoursSinceLastScan = (now - lastScan) / (1000 * 60 * 60);

      // If more than 12 hours have elapsed since the last full successful scan (docs/15 F5)
      if (hoursSinceLastScan >= 12) {
        const depth: ScanDepth = shouldRunDeepScanNow(now) ? 'deep' : 'quick';
        if (
          !this.networkMonitor.canRunLightTask(net) ||
          (depth === 'deep' && !this.networkMonitor.canRunHeavyTask(net))
        ) {
          if (depth === 'deep') this.networkMonitor.setDeepScanPending(true);
          console.log(`[Tender Tracker Scheduler] Deferring catch-up ${depth} scan while network is ${net.state}.`);
          return;
        }
        console.log(
          `[Tender Tracker Scheduler] Last scan was ${hoursSinceLastScan.toFixed(1)}h ago. Starting ${depth} catch-up scan...`
        );
        return this.ports.startCrawlerScan(undefined, false, { depth });
      }
    } catch (err) {
      console.warn('[Tender Tracker Scheduler] Catch-up check failed:', err);
    }
  }

  /**
   * Dispatches opt-in daily digest notifications (webhook and/or SMTP email) once per
   * Pakistan calendar day (Asia/Karachi); see `dispatchDailyDigest` in schedulerTasks.ts.
   */
  async maybeDispatchDailyDigest(
    nowMs: number = Date.now(),
    overrides?: Partial<SchedulerPorts>
  ): Promise<{ sent: boolean; reason: string }> {
    const effectivePorts = overrides ? { ...this.ports, ...filterDefinedSchedulerPorts(overrides) } : this.ports;
    return dispatchDailyDigest(effectivePorts, this.networkMonitor, nowMs);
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

export async function maybeDispatchDailyDigest(
  nowMs: number = Date.now(),
  overrides?: Partial<SchedulerPorts>
): Promise<{ sent: boolean; reason: string }> {
  return defaultScheduler.maybeDispatchDailyDigest(nowMs, overrides);
}
