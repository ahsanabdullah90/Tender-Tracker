import {
  completeJob,
  failJob,
  deferJob,
  refreshTenderDocFetchStatus,
  DETAIL_DISCOVER_LABEL,
  DETAIL_REFRESH_LABEL,
  IngestJob
} from '../db/repositories/ingestJobsRepo.js';
import { isAiToolCallAllowedNow, isAiToolEnabled } from '../db/index.js';
import {
  getTenderById,
  updateTenderFields,
  setTenderProvenance,
  hasTenderExtractedText
} from '../db/repositories/tendersRepo.js';
import { deriveDossierLabel } from '../services/dossierManager.js';
import { isSppraDownloadUrl } from '../services/sppraClient.js';
import { cachedDossierExists, readCachedDossier, upgradeDossierDocTypeIfNeeded } from '../services/dossierStore.js';
import { extractFromDocument, MIN_TEXT_CHARS } from '../services/documentExtractor.js';
import { maxFileBytes, tryConsumeDailyVision } from '../services/ingestBudget.js';
import { hasTextAiEngine } from '../services/ocrService.js';
import { fetchDocumentsForTender } from '../scrapers/tenderAnalysis.js';
import type { CrawlerPorts } from '../scrapers/crawlerDeps.js';
import type { ScanStateStore } from '../scrapers/scanState.js';
import { applyDocumentResultToTender, reconcilePostDocumentDuplicate } from '../services/documentApply.js';
import { isTransientNetworkError, type NetworkMonitor } from '../services/networkMonitor.js';
import { defaultBidFolderSync } from '../services/bidFolderSync.js';
import { type ErrorLike, asErrorLike, reportIgnoredError } from '../../shared/errors.js';
import { canBriefFromSource } from '../domain/tenderSourceFilter.js';
import {
  decideAwaitingScope,
  discoverSppraPublishedDocsForTender,
  finalizeAwaitingScopeAfterJobFailure
} from './awaitingScopeRelease.js';
type JobOutcome = 'completed' | 'failed' | 'deferred' | 'expired';
export interface ProcessJobResult {
  outcome: JobOutcome;
  visibleChange: boolean;
}

function isLegacyOrEmptyJobLabel(label?: string | null): boolean {
  return !label || !label.trim() || /_Doc(\s+\d+)?$/i.test(label.trim());
}

export async function processJob(
  job: IngestJob,
  deps: {
    activeScanState: ScanStateStore;
    activeNetworkMonitor: NetworkMonitor;
    activeCrawlerPorts: CrawlerPorts;
  }
): Promise<ProcessJobResult> {
  const { activeScanState, activeNetworkMonitor, activeCrawlerPorts } = deps;
  const tender = getTenderById(job.tender_id);
  if (!tender) {
    completeJob(job.id); // tender gone; the cascade normally removes the job first
    return { outcome: 'completed', visibleChange: false };
  }
  const wasReady = tender.ingestion_status === 'ready';
  if (tender.pipeline_status === 'Passed') {
    completeJob(job.id);
    refreshTenderDocFetchStatus(tender.id);
    return { outcome: 'completed', visibleChange: false };
  }

  try {
    if (job.label === DETAIL_DISCOVER_LABEL || job.label === DETAIL_REFRESH_LABEL) {
      const hasExistingDocs = Array.isArray(tender.cached_dossiers) && tender.cached_dossiers.length > 0;
      const res = await fetchDocumentsForTender(tender.id, {
        forceRefresh: job.label === DETAIL_REFRESH_LABEL || hasExistingDocs,
        throwOnDetailError: true,
        scanState: activeScanState,
        ports: activeCrawlerPorts
      });
      if (res.expired) return { outcome: 'expired', visibleChange: true };
      completeJob(job.id);
      const nextStatus = refreshTenderDocFetchStatus(tender.id);
      if (nextStatus === 'none' && res.dossiers.length > 0) {
        setTenderProvenance(tender.id, { doc_fetch_status: 'complete' });
      }
      return { outcome: 'completed', visibleChange: wasReady };
    }

    const label = isLegacyOrEmptyJobLabel(job.label) ? deriveDossierLabel(job.url) : job.label!;
    const existingDossiers = Array.isArray(tender.cached_dossiers) ? tender.cached_dossiers : [];
    const alreadyCached = existingDossiers.find(d => d.originalUrl === job.url);
    // Only an existence check here: the file is read below, only when extraction runs (SCR-14).
    const cachedOnDisk = Boolean(alreadyCached && cachedDossierExists(tender.id, alreadyCached));
    // The defer reason is a stored code, not a message match (SCR-16).
    const isVisionDeferred = job.defer_reason === 'vision';
    const isAutoBriefDeferred = job.defer_reason === 'auto_brief';

    if (
      alreadyCached &&
      cachedOnDisk &&
      tender.ingestion_status === 'ready' &&
      Boolean(tender.closing_date) &&
      hasTenderExtractedText(tender.id) &&
      !isVisionDeferred &&
      !(isAutoBriefDeferred && !tender.bid_brief)
    ) {
      completeJob(job.id);
      refreshTenderDocFetchStatus(tender.id);
      return { outcome: 'completed', visibleChange: true };
    }

    let doc = alreadyCached && cachedOnDisk ? alreadyCached : null;
    if (!doc) {
      let downloadErr: Error | null = null;
      let downloadTransient = false;
      doc = await activeCrawlerPorts.downloadAndCacheDossier(tender.id, job.url, label, {
        onError: (err, meta) => {
          downloadErr = err;
          downloadTransient = meta.isTransientNetwork;
        }
      });
      if (!doc) {
        if (downloadTransient || !activeNetworkMonitor.canRunHeavyTask()) {
          deferJob(job.id, 10, (downloadErr as Error | null)?.message || 'Deferred due to slow/offline network');
          refreshTenderDocFetchStatus(tender.id);
          return { outcome: 'deferred', visibleChange: false };
        }
        const status = failJob(job.id, (downloadErr as Error | null)?.message || 'Download failed', {
          permanent: Boolean((downloadErr as { permanent?: unknown } | null)?.permanent)
        });
        refreshTenderDocFetchStatus(tender.id);
        if (status === 'failed') {
          if (tender.ingestion_status === 'awaiting_scope') {
            await finalizeAwaitingScopeAfterJobFailure(tender.id);
          } else if (tender.portal_id === 'sppra' && isSppraDownloadUrl(job.url)) {
            await discoverSppraPublishedDocsForTender(tender.id);
          }
        }
        return { outcome: 'failed', visibleChange: wasReady && status === 'failed' };
      }
    }

    // The tender may have been deleted or passed while the download was in flight.
    const current = getTenderById(tender.id);
    if (!current) return { outcome: 'completed', visibleChange: wasReady };
    if (current.pipeline_status === 'Passed') {
      completeJob(job.id);
      refreshTenderDocFetchStatus(current.id);
      return { outcome: 'completed', visibleChange: false };
    }

    const dossiers = Array.isArray(current.cached_dossiers) ? [...current.cached_dossiers] : [];
    if (!dossiers.some(d => d.sha256 === doc.sha256 || d.localPath === doc.localPath)) {
      dossiers.push(doc);
      updateTenderFields(current.id, { cached_dossiers: dossiers });
      void defaultBidFolderSync.onDocumentsUpdated(current.id).catch(err => reportIgnoredError('BidFolders', err));
    }

    const buf = (doc.sizeBytes || 0) <= maxFileBytes() ? readCachedDossier(current.id, doc) : null;
    if (!buf) {
      failJob(job.id, 'Document exceeds max file size limit for text reading', { permanent: true });
      refreshTenderDocFetchStatus(current.id);
      if (current.ingestion_status === 'awaiting_scope') {
        await finalizeAwaitingScopeAfterJobFailure(current.id);
      }
      return { outcome: 'failed', visibleChange: false };
    }

    let visionDenied = false;
    // Held only when the AI Auto-Brief calls first is outside its window (AI-13).
    const windowOpen = isAiToolCallAllowedNow('auto_brief');
    const autoBriefWanted =
      current.ingestion_status === 'ready' &&
      !current.bid_brief &&
      isAiToolEnabled('auto_brief') &&
      hasTextAiEngine('auto_brief');
    const result = await extractFromDocument(buf, doc.mimeType, doc.label || label, {
      title: current.title,
      organization: current.organization,
      referenceNo: current.reference_no,
      allowAiCrossCheck: false,
      autoBriefIfMissing: autoBriefWanted && windowOpen,
      summaryToolId: 'auto_brief',
      allowVisionCall: () => {
        const ok = tryConsumeDailyVision();
        if (!ok) visionDenied = true;
        return ok;
      }
    });

    if (result.needsVision && visionDenied) {
      // Daily Vision budget spent: try again in an hour without using up an attempt.
      deferJob(job.id, 60, 'Waiting for the daily Vision budget', 'vision');
      refreshTenderDocFetchStatus(current.id);
      return { outcome: 'deferred', visibleChange: false };
    }

    const applyDocUpgradeIfNeeded = () => {
      const latest = getTenderById(current.id) || current;
      const latestDossiers = Array.isArray(latest.cached_dossiers) ? latest.cached_dossiers : dossiers;
      const upgraded = upgradeDossierDocTypeIfNeeded(latest, doc!, result.docType, latestDossiers);
      if (upgraded.upgraded) {
        updateTenderFields(latest.id, { cached_dossiers: upgraded.dossiers });
      }
    };

    // A tender held because its listing matched no track (docs/15 F2): decide from the document.
    let becameVisible = current.ingestion_status === 'ready';
    if (current.ingestion_status === 'awaiting_scope') {
      const decision = decideAwaitingScope(current, result, job.id);
      if (decision === 'removed') return { outcome: 'completed', visibleChange: false };
      if (decision === 'released') becameVisible = true;
      if (decision === 'waiting') {
        applyDocUpgradeIfNeeded();
        completeJob(job.id);
        refreshTenderDocFetchStatus(current.id);
        return { outcome: 'completed', visibleChange: false };
      }
    }

    applyDocUpgradeIfNeeded();

    const applied = applyDocumentResultToTender(getTenderById(current.id) || current, result, {
      label: doc.label || label
    });
    if (applied === 'expired') return { outcome: 'expired', visibleChange: true }; // tender (and its jobs) deleted

    // Waiting for the brief window is pointless for a file the brief would never be read from.
    if (
      autoBriefWanted &&
      !windowOpen &&
      result.textChars >= MIN_TEXT_CHARS &&
      !getTenderById(current.id)?.bid_brief &&
      canBriefFromSource(result.extractedText, current, doc.label || label)
    ) {
      deferJob(job.id, 30, 'Waiting for AI processing window (Auto-Brief)', 'auto_brief');
      refreshTenderDocFetchStatus(current.id);
      return { outcome: 'deferred', visibleChange: becameVisible };
    }

    completeJob(job.id);
    refreshTenderDocFetchStatus(current.id);
    const merged = reconcilePostDocumentDuplicate(current.id);
    if (merged) {
      refreshTenderDocFetchStatus(merged.winnerId);
      becameVisible = true;
    }
    return { outcome: 'completed', visibleChange: becameVisible };
  } catch (errCaught) {
    const err = asErrorLike(errCaught);
    if (isTransientNetworkError(err) || !activeNetworkMonitor.canRunHeavyTask()) {
      deferJob(job.id, 10, err?.message || 'Deferred due to transient network error');
      if (getTenderById(job.tender_id)) {
        refreshTenderDocFetchStatus(job.tender_id);
      }
      return { outcome: 'deferred', visibleChange: false };
    }
    const status = failJob(job.id, err?.message || String(err), {
      permanent: Boolean((err as ErrorLike & { permanent?: boolean }).permanent)
    });
    const currentTender = getTenderById(job.tender_id);
    if (currentTender) {
      refreshTenderDocFetchStatus(job.tender_id);
      if (status === 'failed') {
        if (currentTender.ingestion_status === 'awaiting_scope') {
          await finalizeAwaitingScopeAfterJobFailure(job.tender_id);
        } else if (currentTender.portal_id === 'sppra' && isSppraDownloadUrl(job.url)) {
          await discoverSppraPublishedDocsForTender(job.tender_id);
        }
      }
    }
    return { outcome: 'failed', visibleChange: wasReady && status === 'failed' };
  }
}
