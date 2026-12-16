import type { BackgroundTaskId, BackgroundTaskSnapshot } from '../../shared/backgroundTasks.js';
import {
  countKnowledgeChunksNeedingModelEmbedding,
  countTenderEmbeddingsBySpace,
  countTracksNeedingModelEmbedding,
  getDocumentQueueBreakdown,
  getDocumentQueueCounts,
  getTenderSummaryQueueCounts
} from '../db/index.js';
import { getEmbeddingEngineStatus } from '../domain/embeddingService.js';
import { defaultBidFolderSync } from '../services/bidFolderSync.js';
import { getEmbeddingBackfillRuntimeState } from '../services/embeddingBackfill.js';
import { hasTextAiEngine } from '../services/ocrService.js';
import { getRetentionRuntimeState, getRetentionStatus } from '../services/retention.js';
import { buildFitStatus, getTenderFitRuntimeState } from '../services/tenderFit.js';
import { getTenderSummaryRuntimeState } from '../services/tenderSummary.js';
import { getAlertRefreshRuntimeState } from './alertRefresh.js';
import { getAlertScreenshotRuntimeState } from './alertScreenshots.js';
import { getBidFolderWorkerRuntimeState } from './bidFolderWorker.js';
import { buildEligibilityTask } from './eligibilityTaskBuilder.js';
import { buildVaultImportTask } from './vaultImportTaskBuilder.js';
import type { RuntimeContext } from './context.js';

export const TASK_TITLES: Record<BackgroundTaskId, string> = {
  portal_scan: 'Portal Scanner',
  document_queue: 'Document Downloads & Reader',
  tender_summaries: 'Structured Tender Summaries',
  tender_fit: 'AI Tender Fit Check',
  eligibility_check: 'RFP Eligibility & JV Gate',
  embedding_backfill: 'Semantic Embedding Backfill',
  bid_folders: 'OneDrive Bid Folder Sync',
  vault_import: 'Firm Vault Folder Import',
  alerts_background: 'Alerts Refresh & Screenshots',
  maintenance: 'Scheduled Maintenance & Network'
};

export function buildAllBackgroundTasks(ctx: RuntimeContext, networkOffline: boolean): BackgroundTaskSnapshot[] {
  return [
    buildPortalScanTask(ctx),
    buildDocumentQueueTask(ctx, networkOffline),
    buildTenderSummariesTask(networkOffline),
    buildTenderFitTask(networkOffline),
    buildEligibilityTask(TASK_TITLES.eligibility_check, networkOffline),
    buildEmbeddingBackfillTask(),
    buildBidFoldersTask(),
    buildVaultImportTask(TASK_TITLES.vault_import),
    buildAlertsBackgroundTask(),
    buildMaintenanceTask(ctx)
  ];
}

function buildPortalScanTask(ctx: RuntimeContext): BackgroundTaskSnapshot {
  const scan = ctx.scanState.getSnapshot();
  const total = scan.totalPortals ?? 0;
  const completed = scan.completedPortals ?? 0;
  const state = scan.isScanning ? 'running' : scan.pausedReason ? 'paused' : 'idle';
  return {
    id: 'portal_scan',
    title: TASK_TITLES.portal_scan,
    subtitle: 'Crawls enabled procurement portals for new and updated tenders',
    state,
    stateLabel: scan.isScanning ? 'Scanning' : scan.pausedReason ? 'Paused' : 'Idle',
    summary: scan.isScanning
      ? scan.currentPortal
        ? `Scanning ${scan.currentPortal} (${completed}/${total} portals)`
        : `Scanning portals (${completed}/${total})`
      : scan.pausedReason
        ? `Paused: ${scan.pausedReason}`
        : scan.lastScanTimestamp
          ? `Last scan found ${scan.newTendersFound ?? 0} new tenders`
          : 'Waiting for next scheduled or manual scan',
    cadence: 'Scheduled + manual Quick/Deep scan',
    lastRunAt: scan.lastScanTimestamp ?? null,
    error: scan.pausedReason ?? null,
    progress: scan.isScanning
      ? total > 0
        ? { mode: 'determinate', current: completed, total, unit: 'portals', label: `${completed} of ${total} portals` }
        : { mode: 'indeterminate', label: 'Scanning portals…' }
      : null,
    metrics: [
      { label: 'Portals', value: total > 0 ? `${completed}/${total}` : '—' },
      {
        label: 'New found',
        value: String(scan.newTendersFound ?? 0),
        tone: (scan.newTendersFound ?? 0) > 0 ? 'good' : 'default'
      },
      { label: 'Depth', value: scan.scanDepth ?? 'quick' }
    ],
    canRunNow: false,
    runBlockedReason: 'Use Quick scan or Deep scan in the header'
  };
}

function buildDocumentQueueTask(ctx: RuntimeContext, networkOffline: boolean): BackgroundTaskSnapshot {
  const docQueue = ctx.scanState.getDocQueue();
  const counts = getDocumentQueueCounts();
  const breakdown = getDocumentQueueBreakdown();
  const isFetching = Boolean(docQueue?.isFetching) || breakdown.processing > 0;
  const queued = breakdown.pending + breakdown.processing;
  const totalKnown = breakdown.done + queued;
  const state = isFetching ? 'running' : queued > 0 ? 'queued' : breakdown.failed > 0 ? 'error' : 'idle';

  return {
    id: 'document_queue',
    title: TASK_TITLES.document_queue,
    subtitle: 'Downloads RFP/notice attachments and extracts text or runs OCR',
    state,
    stateLabel: isFetching ? 'Downloading' : queued > 0 ? 'Queued' : breakdown.failed > 0 ? 'Attention' : 'Idle',
    summary: isFetching
      ? `Processing ${breakdown.processing} job(s), ${breakdown.pending} waiting`
      : queued > 0
        ? `${breakdown.pending} document job(s) waiting in queue`
        : breakdown.failed > 0
          ? `${breakdown.failed} failed download(s) need review`
          : 'All queued documents processed',
    cadence: 'Every 2 min + after scans',
    lastRunAt: docQueue?.lastUpdatedAt ?? null,
    error: breakdown.failed > 0 && !isFetching ? `${breakdown.failed} failed job(s)` : null,
    progress:
      (isFetching || queued > 0) && totalKnown > 0
        ? {
            mode: 'determinate',
            current: breakdown.done,
            total: totalKnown,
            unit: 'jobs',
            label: `${breakdown.done} of ${totalKnown} jobs done`
          }
        : isFetching
          ? { mode: 'indeterminate', label: 'Downloading & extracting documents…' }
          : null,
    metrics: [
      { label: 'Active', value: String(breakdown.processing), tone: breakdown.processing > 0 ? 'accent' : 'default' },
      { label: 'Pending', value: String(counts.totalPending), tone: counts.totalPending > 0 ? 'warn' : 'default' },
      { label: 'Deferred', value: String(breakdown.deferredVision + breakdown.deferredAutoBrief) },
      { label: 'Failed', value: String(breakdown.failed), tone: breakdown.failed > 0 ? 'bad' : 'default' }
    ],
    canRunNow: !networkOffline && !isFetching,
    runBlockedReason: networkOffline ? 'Network is offline' : isFetching ? 'Worker is already running' : null
  };
}

function buildTenderSummariesTask(networkOffline: boolean): BackgroundTaskSnapshot {
  const counts = getTenderSummaryQueueCounts();
  const runtime = getTenderSummaryRuntimeState();
  const aiReady = hasTextAiEngine('tender_summary');
  const state = runtime.inFlight
    ? 'running'
    : !aiReady
      ? 'disabled'
      : runtime.lastReport?.error
        ? 'error'
        : counts.needingSummary > 0
          ? 'queued'
          : 'idle';

  return {
    id: 'tender_summaries',
    title: TASK_TITLES.tender_summaries,
    subtitle: 'Generates structured tender briefs from extracted notices and files',
    state,
    stateLabel: runtime.inFlight
      ? 'Summarizing'
      : !aiReady
        ? 'Listing only'
        : counts.needingSummary > 0
          ? 'Queued'
          : 'Up to date',
    summary: runtime.inFlight
      ? 'Generating structured summaries…'
      : `${counts.withSummary} of ${counts.totalOpen} open tenders summarized (${counts.needingSummary} needing update)`,
    cadence: 'Every 2 min (batch of 10)',
    lastRunAt: runtime.lastRunAt,
    error: runtime.lastReport?.error ?? null,
    progress:
      counts.totalOpen > 0
        ? {
            mode: 'determinate',
            current: counts.withSummary,
            total: counts.totalOpen,
            unit: 'tenders',
            label: `${counts.withSummary} of ${counts.totalOpen} open tenders summarized`
          }
        : null,
    metrics: [
      { label: 'Open', value: String(counts.totalOpen) },
      { label: 'Summarized', value: String(counts.withSummary), tone: 'good' },
      { label: 'Pending', value: String(counts.needingSummary), tone: counts.needingSummary > 0 ? 'warn' : 'default' },
      { label: 'AI engine', value: aiReady ? 'Connected' : 'Off' }
    ],
    canRunNow: aiReady && !runtime.inFlight && !networkOffline,
    runBlockedReason: !aiReady
      ? 'No text AI engine connected for summaries'
      : networkOffline
        ? 'Network is offline'
        : runtime.inFlight
          ? 'Summary batch already running'
          : null
  };
}

function buildTenderFitTask(networkOffline: boolean): BackgroundTaskSnapshot {
  const fit = buildFitStatus();
  const runtime = getTenderFitRuntimeState();
  const connected = fit.state === 'ok';
  const waitingOffPeak = connected && !fit.runsNow && fit.pending > 0;
  const state = runtime.running
    ? 'running'
    : !connected
      ? 'disabled'
      : waitingOffPeak
        ? 'paused'
        : fit.lastRun?.error
          ? 'error'
          : fit.pending > 0
            ? 'queued'
            : 'idle';

  return {
    id: 'tender_fit',
    title: TASK_TITLES.tender_fit,
    subtitle: 'Scores new tenders against your firm profile and moves low fits to Review',
    state,
    stateLabel: runtime.running
      ? 'Scoring'
      : !connected
        ? 'Disabled'
        : waitingOffPeak
          ? 'Off-peak wait'
          : fit.pending > 0
            ? 'Queued'
            : 'Idle',
    summary: runtime.running
      ? `Scoring ${fit.pending} pending tender(s)…`
      : !connected
        ? `Engine ${fit.state}: ${fit.engineLabel}`
        : waitingOffPeak
          ? `${fit.pending} pending; waiting for off-peak window (${fit.nextOffPeakLabel ?? 'later'})`
          : `${fit.pending} pending, ${fit.reviewCount} in Review`,
    cadence: 'Every 5 min (respects AI window & cap)',
    lastRunAt: fit.lastRun?.at ?? null,
    error: fit.lastRun?.error ?? null,
    progress: runtime.running ? { mode: 'indeterminate', label: 'Scoring tenders for fit…' } : null,
    metrics: [
      { label: 'Engine', value: fit.engineLabel },
      { label: 'Pending', value: String(fit.pending), tone: fit.pending > 0 ? 'warn' : 'default' },
      { label: 'Review list', value: String(fit.reviewCount) },
      { label: 'Month spend', value: `$${fit.monthSpendUsd.toFixed(2)}` }
    ],
    canRunNow: connected && !runtime.running && !networkOffline,
    runBlockedReason: !connected
      ? 'Fit AI engine is not ready'
      : networkOffline
        ? 'Network is offline'
        : runtime.running
          ? 'Fit check already running'
          : null
  };
}

function buildEmbeddingBackfillTask(): BackgroundTaskSnapshot {
  const engine = getEmbeddingEngineStatus();
  const counts = countTenderEmbeddingsBySpace();
  const tracksNeeding = countTracksNeedingModelEmbedding();
  const chunksNeeding = countKnowledgeChunksNeedingModelEmbedding();
  const runtime = getEmbeddingBackfillRuntimeState();
  const modelLoading = engine.state === 'initializing';
  const remaining = Math.max(0, counts.totalTenders - counts.modelIndexedTenders) + tracksNeeding + chunksNeeding;
  const state = runtime.running
    ? 'running'
    : modelLoading
      ? 'queued'
      : engine.state === 'fallback_keyword_only'
        ? 'disabled'
        : remaining > 0
          ? 'queued'
          : 'idle';

  return {
    id: 'embedding_backfill',
    title: TASK_TITLES.embedding_backfill,
    subtitle: 'Upgrades tenders, tracks, and Firm Vault chunks to MiniLM vectors',
    state,
    stateLabel: runtime.running ? 'Indexing' : modelLoading ? 'Loading model' : remaining > 0 ? 'Queued' : 'Complete',
    summary: runtime.running
      ? 'Computing MiniLM embeddings…'
      : modelLoading
        ? 'Loading MiniLM embedding model…'
        : `${counts.modelIndexedTenders} of ${counts.totalTenders} tenders indexed (${tracksNeeding} tracks, ${chunksNeeding} vault chunks left)`,
    cadence: 'Background backfill + on edits',
    lastRunAt: runtime.lastRunAt,
    error: engine.lastError,
    progress: modelLoading
      ? { mode: 'indeterminate', label: 'Loading MiniLM embedding model…' }
      : counts.totalTenders > 0
        ? {
            mode: 'determinate',
            current: counts.modelIndexedTenders,
            total: counts.totalTenders,
            unit: 'tenders',
            label: `${counts.modelIndexedTenders} of ${counts.totalTenders} tenders indexed`
          }
        : null,
    metrics: [
      { label: 'Model', value: engine.state },
      { label: 'Tenders', value: `${counts.modelIndexedTenders}/${counts.totalTenders}`, tone: 'good' },
      { label: 'Tracks left', value: String(tracksNeeding) },
      { label: 'Vault left', value: String(chunksNeeding) }
    ],
    canRunNow: !runtime.running,
    runBlockedReason: runtime.running ? 'Embedding backfill already running' : null
  };
}

function buildBidFoldersTask(): BackgroundTaskSnapshot {
  const summary = defaultBidFolderSync.summary();
  const worker = getBidFolderWorkerRuntimeState();
  const configured = summary.settings.enabled && Boolean(summary.settings.root);
  const errorCount = summary.errors.length;
  const state = worker.running
    ? 'running'
    : !configured
      ? 'disabled'
      : worker.lastError || errorCount > 0
        ? 'error'
        : summary.pending > 0
          ? 'queued'
          : 'idle';

  return {
    id: 'bid_folders',
    title: TASK_TITLES.bid_folders,
    subtitle: 'Mirrors tracked tender documents into your OneDrive bid folders',
    state,
    stateLabel: worker.running
      ? 'Syncing'
      : !configured
        ? 'Disabled'
        : errorCount > 0
          ? 'Attention'
          : summary.pending > 0
            ? 'Queued'
            : 'Synced',
    summary: !configured
      ? 'OneDrive bid folder sync is not enabled'
      : worker.running
        ? 'Sweeping OneDrive bid folders…'
        : `${summary.folders} folder(s), ${summary.pending} pending, ${errorCount} error(s)`,
    cadence: 'Every 2 min',
    lastRunAt: worker.lastSweepAt,
    error: worker.lastError ?? (errorCount > 0 ? `${errorCount} folder sync error(s)` : null),
    progress: worker.running ? { mode: 'indeterminate', label: 'Syncing OneDrive bid folders…' } : null,
    metrics: [
      { label: 'Folders', value: String(summary.folders) },
      { label: 'Pending', value: String(summary.pending), tone: summary.pending > 0 ? 'warn' : 'default' },
      { label: 'Errors', value: String(errorCount), tone: errorCount > 0 ? 'bad' : 'default' }
    ],
    canRunNow: configured && !worker.running,
    runBlockedReason: !configured
      ? 'Enable OneDrive bid folders in Settings & data'
      : worker.running
        ? 'Sync sweep already running'
        : null
  };
}

function buildAlertsBackgroundTask(): BackgroundTaskSnapshot {
  const refresh = getAlertRefreshRuntimeState();
  const screenshots = getAlertScreenshotRuntimeState();
  const active = Boolean(refresh.activeTenderId || screenshots.activeAlertId);
  const totalQueued = refresh.queuedCount + screenshots.queuedCount;
  const lastError = refresh.lastError ?? screenshots.lastError;
  const lastRunAt =
    refresh.lastRunAt && screenshots.lastRunAt
      ? refresh.lastRunAt > screenshots.lastRunAt
        ? refresh.lastRunAt
        : screenshots.lastRunAt
      : (refresh.lastRunAt ?? screenshots.lastRunAt);

  return {
    id: 'alerts_background',
    title: TASK_TITLES.alerts_background,
    subtitle: 'Refreshes accepted corrigenda and captures portal screenshots for alerts',
    state: active ? 'running' : totalQueued > 0 ? 'queued' : lastError ? 'error' : 'idle',
    stateLabel: active ? 'Running' : totalQueued > 0 ? 'Queued' : lastError ? 'Error' : 'Idle',
    summary: active
      ? refresh.activeTenderId
        ? `Refreshing tender ${refresh.activeTenderId} after alert…`
        : `Capturing portal screenshot for alert ${screenshots.activeAlertId}…`
      : totalQueued > 0
        ? `${totalQueued} alert background job(s) queued`
        : 'Waiting for new or accepted alerts',
    cadence: 'Event-driven',
    lastRunAt,
    error: lastError,
    progress: active ? { mode: 'indeterminate', label: 'Processing alert background job…' } : null,
    metrics: [
      { label: 'Refresh queue', value: String(refresh.queuedCount) },
      { label: 'Screenshot queue', value: String(screenshots.queuedCount) }
    ],
    canRunNow: false,
    runBlockedReason: 'Triggered automatically when alerts arrive or are accepted'
  };
}

function buildMaintenanceTask(ctx: RuntimeContext): BackgroundTaskSnapshot {
  const net = ctx.networkMonitor.getCachedStatus();
  const retention = getRetentionStatus();
  const runtime = getRetentionRuntimeState();
  const state = runtime.running ? 'running' : net.state === 'offline' ? 'paused' : 'idle';

  return {
    id: 'maintenance',
    title: TASK_TITLES.maintenance,
    subtitle: 'Runs retention cleanup, dossier reconciliation, and network checks',
    state,
    stateLabel: runtime.running ? 'Running' : net.state === 'offline' ? 'Offline' : 'Healthy',
    summary: runtime.running
      ? 'Running retention & dossier maintenance…'
      : `Network ${net.state}; ${retention.pendingSlimCount} pending slim, ${retention.pendingPurgesCount} pending purges`,
    cadence: 'Hourly retention & dossier checks',
    lastRunAt: runtime.lastRunAt ?? retention.lastRun?.timestamp ?? null,
    error: null,
    progress: runtime.running ? { mode: 'indeterminate', label: 'Running maintenance cycle…' } : null,
    metrics: [
      {
        label: 'Network',
        value: net.state,
        tone: net.state === 'online' ? 'good' : net.state === 'degraded' ? 'warn' : 'bad'
      },
      { label: 'Pending slim', value: String(retention.pendingSlimCount) },
      { label: 'Pending purges', value: String(retention.pendingPurgesCount) }
    ],
    canRunNow: !runtime.running,
    runBlockedReason: runtime.running ? 'Maintenance cycle already running' : null
  };
}
