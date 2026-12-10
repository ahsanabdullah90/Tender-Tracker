import {
  claimDueJobs,
  releaseExpiredLeases,
  getDocumentQueueCounts,
  reconcileStaleTenderDocFetchStatuses,
  IngestJob
} from '../db/repositories/ingestJobsRepo.js';
import { getCrawlerPorts, scanState, type CrawlerPorts, type ScanStateStore } from '../scrapers/crawlerEngine.js';
import { defaultNetworkMonitor, type NetworkMonitor } from '../services/networkMonitor.js';
import { reportIgnoredError } from '../../shared/errors.js';
import { processJob } from './ingestJobProcessor.js';

export { recoverFailedSppraDocumentJobs } from './awaitingScopeRelease.js';
/**
 * Background document worker (docs/13-ingestion-pipeline-plan.md, §3.3).
 * Downloads queued tender documents (and inspects dedicated detail pages), reads them, and
 * applies what it finds following the same rules as ingest. Prioritizes visible Inbox/Pipeline
 * ('ready') tenders ahead of hidden 'awaiting_scope' listings and drains Inbox documents
 * rapidly after every scan.
 */

export const DEFAULT_DOC_WORKER_CONCURRENCY = 3;
export const DEFAULT_DOC_BATCH_SIZE = 12;

export interface WorkerReport {
  skipped?: 'scan_running' | 'already_running' | 'network_unhealthy';
  claimed: number;
  completed: number;
  failed: number;
  deferred: number;
  expired: number;
}

export interface IngestWorkerContext {
  scanState?: ScanStateStore;
  networkMonitor?: NetworkMonitor;
  crawlerPorts?: Partial<CrawlerPorts>;
}

function resolveCrawlerPorts(overrides?: Partial<CrawlerPorts>): CrawlerPorts {
  const base = getCrawlerPorts();
  if (!overrides) return base;
  return {
    fetchHtml: overrides.fetchHtml ?? base.fetchHtml,
    postForm: overrides.postForm ?? base.postForm,
    sleep: overrides.sleep ?? base.sleep,
    downloadAndCacheDossier: overrides.downloadAndCacheDossier ?? base.downloadAndCacheDossier,
    fetchFileBuffer: overrides.fetchFileBuffer ?? base.fetchFileBuffer
  };
}

export class IngestWorker {
  private running = false;
  private draining = false;
  private lastBatchVisibleChange = false;

  async processDocumentQueue(
    limit: number = 5,
    concurrency: number = DEFAULT_DOC_WORKER_CONCURRENCY,
    ctx?: IngestWorkerContext,
    /** Set by the drain loop, which has just checked the network and publishes the queue counts itself (SCR-15). */
    fromDrain: boolean = false
  ): Promise<WorkerReport> {
    const activeScanState = ctx?.scanState ?? scanState;
    const activeNetworkMonitor = ctx?.networkMonitor ?? defaultNetworkMonitor;
    const activeCrawlerPorts = resolveCrawlerPorts(ctx?.crawlerPorts);

    const report: WorkerReport = { claimed: 0, completed: 0, failed: 0, deferred: 0, expired: 0 };
    if (this.running) return { ...report, skipped: 'already_running' };
    // Never fetch portals in parallel with a scan.
    if (activeScanState.isScanning()) return { ...report, skipped: 'scan_running' };

    this.running = true;
    this.lastBatchVisibleChange = false;
    let batchVisibleChange = false;
    try {
      // Hold heavy background PDF downloads until network connectivity is healthy (online).
      if (!fromDrain) {
        const network = await activeNetworkMonitor.checkHealth();
        if (!activeNetworkMonitor.canRunHeavyTask(network)) {
          return { ...report, skipped: 'network_unhealthy' };
        }
      }

      releaseExpiredLeases();
      const jobs = claimDueJobs(limit, 10);
      report.claimed = jobs.length;

      if (jobs.length > 0 && !fromDrain) {
        try {
          const liveCounts = getDocumentQueueCounts();
          const prevDocQueue = activeScanState.getDocQueue();
          activeScanState.updateDocQueueStatus({
            isFetching: true,
            ...liveCounts,
            completedInRun: prevDocQueue?.completedInRun ?? 0,
            lastUpdatedAt: prevDocQueue?.lastUpdatedAt ?? null
          });
        } catch (err) {
          reportIgnoredError('IngestWorker', err);
        }
      }

      // Group jobs by tender_id (preserving claim order across tenders and strict priority order within a tender)
      const bucketsMap = new Map<string, IngestJob[]>();
      for (const job of jobs) {
        const bucket = bucketsMap.get(job.tender_id);
        if (bucket) bucket.push(job);
        else bucketsMap.set(job.tender_id, [job]);
      }
      const tenderBuckets = Array.from(bucketsMap.values());
      const poolSize = Math.max(1, Math.min(concurrency, tenderBuckets.length));
      let nextIdx = 0;

      await Promise.all(
        Array.from({ length: poolSize }, async () => {
          while (true) {
            const idx = nextIdx++;
            if (idx >= tenderBuckets.length) break;
            for (const job of tenderBuckets[idx]) {
              const { outcome, visibleChange } = await processJob(job, {
                activeScanState,
                activeNetworkMonitor,
                activeCrawlerPorts
              });
              report[outcome]++;
              if (visibleChange) batchVisibleChange = true;
            }
          }
        })
      );
      this.lastBatchVisibleChange = batchVisibleChange;

      if (!fromDrain && !this.draining && jobs.length > 0) {
        try {
          const afterCounts = getDocumentQueueCounts();
          const prevDocQueue = activeScanState.getDocQueue();
          const prevCompleted = prevDocQueue?.completedInRun ?? 0;
          activeScanState.updateDocQueueStatus(
            {
              isFetching: afterCounts.processing > 0,
              ...afterCounts,
              completedInRun: prevCompleted + report.completed,
              lastUpdatedAt: batchVisibleChange ? new Date().toISOString() : (prevDocQueue?.lastUpdatedAt ?? null)
            },
            batchVisibleChange ? { documentsUpdated: true } : undefined
          );
        } catch (err) {
          reportIgnoredError('IngestWorker', err);
        }
      }
    } finally {
      this.running = false;
    }
    return report;
  }

  /**
   * Drains due Inbox ('ready') document jobs continuously in fast bounded-concurrency batches
   * while leaving unmatched 'awaiting_scope' jobs to trickle gently one batch per tick.
   */
  async drainDocumentQueue(
    options?: {
      maxBatches?: number;
      batchSize?: number;
      concurrency?: number;
    },
    ctx?: IngestWorkerContext
  ): Promise<WorkerReport> {
    const activeScanState = ctx?.scanState ?? scanState;
    const activeNetworkMonitor = ctx?.networkMonitor ?? defaultNetworkMonitor;
    const activeCrawlerPorts = resolveCrawlerPorts(ctx?.crawlerPorts);

    const totalReport: WorkerReport = { claimed: 0, completed: 0, failed: 0, deferred: 0, expired: 0 };
    if (this.draining) return { ...totalReport, skipped: 'already_running' };
    if (activeScanState.isScanning()) return { ...totalReport, skipped: 'scan_running' };

    const maxBatches = options?.maxBatches ?? 25;
    const batchSize = options?.batchSize ?? DEFAULT_DOC_BATCH_SIZE;
    const concurrency = options?.concurrency ?? DEFAULT_DOC_WORKER_CONCURRENCY;

    this.draining = true;
    let enteredLoop = false;
    let lastUpdatedAt: string | null = activeScanState.getDocQueue()?.lastUpdatedAt ?? null;
    try {
      const initialNet = await activeNetworkMonitor.checkHealth();
      if (!activeNetworkMonitor.canRunHeavyTask(initialNet)) {
        return { ...totalReport, skipped: 'network_unhealthy' };
      }

      enteredLoop = true;
      for (let batchIdx = 0; batchIdx < maxBatches; batchIdx++) {
        if (activeScanState.isScanning()) break;
        const net = await activeNetworkMonitor.checkHealth();
        if (!activeNetworkMonitor.canRunHeavyTask(net)) break;

        const countsBefore = getDocumentQueueCounts();
        if (countsBefore.totalPending === 0) break;

        activeScanState.updateDocQueueStatus({
          isFetching: true,
          ...countsBefore,
          completedInRun: totalReport.completed,
          lastUpdatedAt
        });

        const batch = await this.processDocumentQueue(batchSize, concurrency, ctx, true);
        totalReport.claimed += batch.claimed;
        totalReport.completed += batch.completed;
        totalReport.failed += batch.failed;
        totalReport.deferred += batch.deferred;
        totalReport.expired += batch.expired;

        if (batch.skipped || batch.claimed === 0) break;

        const countsAfter = getDocumentQueueCounts();
        const hadVisibleUpdate = this.lastBatchVisibleChange;
        if (hadVisibleUpdate) {
          lastUpdatedAt = new Date().toISOString();
        }
        activeScanState.updateDocQueueStatus(
          {
            isFetching: countsAfter.readyPending > 0,
            ...countsAfter,
            completedInRun: totalReport.completed,
            lastUpdatedAt
          },
          hadVisibleUpdate ? { documentsUpdated: true } : undefined
        );

        if (countsAfter.readyPending === 0) break;
        await activeCrawlerPorts.sleep(200);
      }
    } finally {
      this.draining = false;
      if (enteredLoop) {
        try {
          reconcileStaleTenderDocFetchStatuses();
          const finalCounts = getDocumentQueueCounts();
          activeScanState.updateDocQueueStatus({
            isFetching: false,
            ...finalCounts,
            completedInRun: totalReport.completed,
            lastUpdatedAt
          });
        } catch (err) {
          reportIgnoredError('IngestWorker', err);
        }
      }
    }

    return totalReport;
  }
}

export const defaultIngestWorker = new IngestWorker();

export async function processDocumentQueue(
  limit: number = 5,
  concurrency: number = DEFAULT_DOC_WORKER_CONCURRENCY,
  ctx?: IngestWorkerContext
): Promise<WorkerReport> {
  return defaultIngestWorker.processDocumentQueue(limit, concurrency, ctx);
}

export async function drainDocumentQueue(
  options?: {
    maxBatches?: number;
    batchSize?: number;
    concurrency?: number;
  },
  ctx?: IngestWorkerContext
): Promise<WorkerReport> {
  return defaultIngestWorker.drainDocumentQueue(options, ctx);
}
