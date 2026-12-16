import crypto from 'crypto';
import type {
  BackgroundActivityEntry,
  BackgroundTaskId,
  CancellableBackgroundTaskId,
  BackgroundTasksDashboardSnapshot,
  RunnableBackgroundTaskId
} from '../../shared/backgroundTasks.js';
import { reportIgnoredError } from '../../shared/errors.js';
import {
  getDocumentQueueCounts,
  getEligibilityQueueCounts,
  getTenderSummaryQueueCounts,
  listActiveAndDeferredDocumentJobs,
  listFailedDocumentJobs
} from '../db/index.js';
import { defaultBidFolderSync } from '../services/bidFolderSync.js';
import { backfillModelEmbeddings, getEmbeddingBackfillRuntimeState } from '../services/embeddingBackfill.js';
import { hasTextAiEngine } from '../services/ocrService.js';
import { getRetentionRuntimeState, runRetentionCycle } from '../services/retention.js';
import {
  buildFitStatus,
  clearTenderFitBackoff,
  getTenderFitRuntimeState,
  runTenderFitCheck
} from '../services/tenderFit.js';
import { getTenderSummaryRuntimeState, runTenderSummaries } from '../services/tenderSummary.js';
import { getAlertRefreshRuntimeState } from './alertRefresh.js';
import { getAlertScreenshotRuntimeState } from './alertScreenshots.js';
import { buildAllBackgroundTasks, TASK_TITLES } from './backgroundTaskBuilders.js';
import { getBidFolderWorkerRuntimeState } from './bidFolderWorker.js';
import { getEligibilityRuntimeState, runEligibilityBatch } from './eligibilityWorker.js';
import type { RuntimeContext } from './context.js';
import { cancelVaultImportJob } from './vaultImportJob.js';

const MAX_ACTIVITY = 30;
const activityBuffer: BackgroundActivityEntry[] = [];

/** Appends an entry to the in-memory background activity ring buffer. */
export function recordBackgroundActivity(
  taskId: BackgroundTaskId,
  level: BackgroundActivityEntry['level'],
  message: string
): BackgroundActivityEntry {
  const entry: BackgroundActivityEntry = {
    id: `act-${crypto.randomUUID()}`,
    taskId,
    taskTitle: TASK_TITLES[taskId],
    level,
    message,
    at: new Date().toISOString()
  };
  activityBuffer.unshift(entry);
  if (activityBuffer.length > MAX_ACTIVITY) activityBuffer.length = MAX_ACTIVITY;
  return entry;
}

/** Clears the in-memory activity ring buffer (for deterministic unit/API tests). */
export function resetBackgroundActivityForTests(): void {
  activityBuffer.length = 0;
}

/** Aggregates live state from all 10 background subsystems and the document queue. */
export function getBackgroundTasksSnapshot(ctx: RuntimeContext): BackgroundTasksDashboardSnapshot {
  const net = ctx.networkMonitor.getCachedStatus();
  const networkOffline = net.state === 'offline';
  const heavyTasksAllowed = ctx.networkMonitor.canRunHeavyTask(net);

  const tasks = buildAllBackgroundTasks(ctx, networkOffline);
  const activeDocumentJobs = listActiveAndDeferredDocumentJobs(30);
  const failedDocumentJobs = listFailedDocumentJobs(30);
  const docCounts = getDocumentQueueCounts();
  const runningCount = tasks.filter(t => t.state === 'running').length;
  const queuedItemsCount =
    docCounts.totalPending +
    getTenderSummaryQueueCounts().needingSummary +
    buildFitStatus().pending +
    getEligibilityQueueCounts().waiting +
    defaultBidFolderSync.summary().pending +
    getAlertRefreshRuntimeState().queuedCount +
    getAlertScreenshotRuntimeState().queuedCount;

  return {
    generatedAt: new Date().toISOString(),
    summary: {
      runningCount,
      queuedItemsCount,
      failedJobsCount: failedDocumentJobs.length,
      networkStatus: net.state,
      heavyTasksAllowed,
      networkMessage: net.reason ?? (heavyTasksAllowed ? 'Connection healthy for heavy tasks' : 'Heavy tasks paused')
    },
    tasks,
    activeDocumentJobs,
    failedDocumentJobs,
    recentActivity: [...activityBuffer]
  };
}

/** Stops a cancellable task (the Firm Vault folder import) after the item it is on. */
export function cancelBackgroundTask(
  taskId: CancellableBackgroundTaskId,
  ctx: RuntimeContext
): { cancelled: boolean; reason?: string; snapshot: BackgroundTasksDashboardSnapshot } {
  const cancelled = cancelVaultImportJob();
  if (cancelled) recordBackgroundActivity(taskId, 'warn', 'Firm Vault import stopping after the current file');
  return {
    cancelled,
    ...(cancelled ? {} : { reason: 'The Firm Vault import is not running' }),
    snapshot: getBackgroundTasksSnapshot(ctx)
  };
}

/** Triggers a runnable background task on demand and returns updated snapshot. */
export async function triggerBackgroundTask(
  taskId: RunnableBackgroundTaskId,
  ctx: RuntimeContext
): Promise<{ started: boolean; reason?: string; snapshot: BackgroundTasksDashboardSnapshot }> {
  const title = TASK_TITLES[taskId];

  if (taskId === 'document_queue') {
    const docQueue = ctx.scanState.getDocQueue();
    if (docQueue?.isFetching) {
      return {
        started: false,
        reason: 'Document queue worker is already running',
        snapshot: getBackgroundTasksSnapshot(ctx)
      };
    }
    recordBackgroundActivity(taskId, 'info', 'Manual document queue drain started');
    ctx
      .drainDocumentQueue(
        { batchSize: 5, maxBatches: 10 },
        { scanState: ctx.scanState, networkMonitor: ctx.networkMonitor }
      )
      .then(report => {
        recordBackgroundActivity(
          taskId,
          report.failed > 0 ? 'warn' : 'success',
          `Document drain finished (${report.completed} completed, ${report.failed} failed)`
        );
      })
      .catch(err => {
        const msg = err instanceof Error ? err.message : String(err);
        recordBackgroundActivity(taskId, 'error', `Document drain failed: ${msg}`);
        reportIgnoredError(`${title} manual run`, err);
      });
    return { started: true, snapshot: getBackgroundTasksSnapshot(ctx) };
  }

  if (taskId === 'tender_summaries') {
    if (!hasTextAiEngine('tender_summary')) {
      return {
        started: false,
        reason: 'No text AI engine connected for summaries',
        snapshot: getBackgroundTasksSnapshot(ctx)
      };
    }
    if (getTenderSummaryRuntimeState().inFlight) {
      return {
        started: false,
        reason: 'Tender summary batch is already running',
        snapshot: getBackgroundTasksSnapshot(ctx)
      };
    }
    recordBackgroundActivity(taskId, 'info', 'Manual tender summary batch started');
    runTenderSummaries()
      .then(report => {
        recordBackgroundActivity(
          taskId,
          report.error ? 'error' : 'success',
          report.error
            ? `Summary batch error: ${report.error}`
            : `Summaries updated (${report.fromAi} AI, ${report.fromListing} listing)`
        );
      })
      .catch(err => {
        const msg = err instanceof Error ? err.message : String(err);
        recordBackgroundActivity(taskId, 'error', `Summary batch failed: ${msg}`);
        reportIgnoredError(`${title} manual run`, err);
      });
    return { started: true, snapshot: getBackgroundTasksSnapshot(ctx) };
  }

  if (taskId === 'tender_fit') {
    const fit = buildFitStatus();
    if (fit.state !== 'ok') {
      return {
        started: false,
        reason: 'Tender fit AI engine is not connected',
        snapshot: getBackgroundTasksSnapshot(ctx)
      };
    }
    if (getTenderFitRuntimeState().running) {
      return {
        started: false,
        reason: 'Tender fit check is already running',
        snapshot: getBackgroundTasksSnapshot(ctx)
      };
    }
    clearTenderFitBackoff();
    recordBackgroundActivity(taskId, 'info', 'Manual AI tender fit check started');
    runTenderFitCheck({ force: true, scanState: ctx.scanState, networkMonitor: ctx.networkMonitor })
      .then(report => {
        recordBackgroundActivity(
          taskId,
          report.error ? 'error' : 'success',
          report.error
            ? `Fit check error: ${report.error}`
            : `Fit check finished (${report.checked} checked, ${report.movedToReview} moved to Review)`
        );
      })
      .catch(err => {
        const msg = err instanceof Error ? err.message : String(err);
        recordBackgroundActivity(taskId, 'error', `Fit check failed: ${msg}`);
        reportIgnoredError(`${title} manual run`, err);
      });
    return { started: true, snapshot: getBackgroundTasksSnapshot(ctx) };
  }

  if (taskId === 'eligibility_check') {
    if (getEligibilityRuntimeState().running) {
      return {
        started: false,
        reason: 'Eligibility check is already running',
        snapshot: getBackgroundTasksSnapshot(ctx)
      };
    }
    recordBackgroundActivity(taskId, 'info', 'Manual RFP eligibility check started');
    runEligibilityBatch()
      .then(report => {
        recordBackgroundActivity(
          taskId,
          report.skipped ? 'warn' : 'success',
          report.skipped
            ? 'Eligibility check skipped (AI not connected)'
            : `Eligibility checked for ${report.checked} tender(s)`
        );
      })
      .catch(err => {
        const msg = err instanceof Error ? err.message : String(err);
        recordBackgroundActivity(taskId, 'error', `Eligibility check failed: ${msg}`);
        reportIgnoredError(` manual run`, err);
      });
    return { started: true, snapshot: getBackgroundTasksSnapshot(ctx) };
  }

  if (taskId === 'embedding_backfill') {
    if (getEmbeddingBackfillRuntimeState().running) {
      return {
        started: false,
        reason: 'Embedding backfill is already running',
        snapshot: getBackgroundTasksSnapshot(ctx)
      };
    }
    recordBackgroundActivity(taskId, 'info', 'Manual embedding backfill started');
    backfillModelEmbeddings()
      .then(report => {
        recordBackgroundActivity(
          taskId,
          report.skipped ? 'warn' : 'success',
          report.skipped
            ? 'Embedding backfill skipped (MiniLM model not loaded yet)'
            : `Backfilled ${report.tendersUpdated} tenders, ${report.tracksUpdated} tracks, ${report.chunksUpdated} vault chunks`
        );
      })
      .catch(err => {
        const msg = err instanceof Error ? err.message : String(err);
        recordBackgroundActivity(taskId, 'error', `Embedding backfill failed: ${msg}`);
        reportIgnoredError(`${title} manual run`, err);
      });
    return { started: true, snapshot: getBackgroundTasksSnapshot(ctx) };
  }

  if (taskId === 'bid_folders') {
    const summary = defaultBidFolderSync.summary();
    if (!summary.settings.enabled || !summary.settings.root) {
      return {
        started: false,
        reason: 'OneDrive bid folder sync is not enabled',
        snapshot: getBackgroundTasksSnapshot(ctx)
      };
    }
    if (getBidFolderWorkerRuntimeState().running) {
      return {
        started: false,
        reason: 'Bid folder sweep is already running',
        snapshot: getBackgroundTasksSnapshot(ctx)
      };
    }
    recordBackgroundActivity(taskId, 'info', 'Manual OneDrive bid folder sweep started');
    defaultBidFolderSync
      .sweep()
      .then(() => {
        recordBackgroundActivity(taskId, 'success', 'OneDrive bid folder sweep completed');
      })
      .catch(err => {
        const msg = err instanceof Error ? err.message : String(err);
        recordBackgroundActivity(taskId, 'error', `Bid folder sweep failed: ${msg}`);
        reportIgnoredError(`${title} manual run`, err);
      });
    return { started: true, snapshot: getBackgroundTasksSnapshot(ctx) };
  }

  if (getRetentionRuntimeState().running) {
    return {
      started: false,
      reason: 'Maintenance cycle is already running',
      snapshot: getBackgroundTasksSnapshot(ctx)
    };
  }
  const report = runRetentionCycle({ dryRun: false });
  recordBackgroundActivity(
    taskId,
    report.skipped ? 'warn' : 'success',
    report.skipped
      ? 'Maintenance cycle skipped (auto-clean disabled)'
      : `Maintenance completed (${report.slimmedCount} slimmed, ${report.expiredDeletedCount} expired deleted)`
  );
  return { started: true, snapshot: getBackgroundTasksSnapshot(ctx) };
}
