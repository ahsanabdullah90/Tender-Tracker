import {
  getTenderById,
  invalidateGenericFitScore,
  updateTenderFields,
  setTenderProvenance,
  markDocumentJobsDoneForUrls,
  refreshTenderDocFetchStatus
} from '../db/index.js';
import {
  isDirectDocumentUrl,
  isImageUrl,
  isCorrigendumUrlOrLabel,
  countRealDossiers,
  dropTemplateNoticeLinks,
  MAX_DOCUMENTS_PER_TENDER
} from '../../shared/documentUtils.js';
import { Tender, CachedDossier } from '../../shared/types.js';
import { getPortalFileCode } from '../services/dossierStore.js';
import { DocumentExtractionResult } from '../services/documentExtractor.js';
import { applyDocumentResultToTender } from '../services/documentApply.js';
import { defaultBidFolderSync } from '../services/bidFolderSync.js';
import { refreshTenderSummary } from '../services/tenderSummary.js';
import { summarizeTenderTextWithAI, hasTextAiEngine } from '../services/ocrService.js';
import { tryConsumeDailyAiText } from '../services/ingestBudget.js';
import { normalizeExtractedDate, formatClosingDate } from '../domain/dateParser.js';
import { cleanRowSummary } from './parserHelpers.js';
import { orderDocumentCandidates } from './ingest/ingestDocuments.js';
import { getCrawlerPorts, type CrawlerPorts } from './crawlerDeps.js';
import { runWithConcurrency } from './concurrency.js';
import { scanState, type ScanStateStore } from './scanState.js';
import { reportIgnoredError } from '../../shared/errors.js';
import {
  resolvePortalDefForTender,
  downloadAndAttachCandidateUrl,
  inspectDetailSourceAndDownload,
  extractAndApplyCachedDossiers
} from './tenderDocumentPipeline.js';

export interface FetchDocumentsResult {
  tender: Tender | null;
  dossiers: CachedDossier[];
  newlyFetched: number;
  expired: boolean;
  hasAttachmentFailures?: boolean;
}

/** The operator is waiting on an on-demand fetch, so its downloads run a few at a time (SCR-6). */
const ON_DEMAND_DOWNLOAD_CONCURRENCY = 3;

/**
 * On-demand (and background detail-discovery) document scraper:
 *  - short-circuits cleanly if dossiers are already cached and `forceRefresh` is false;
 *  - downloads any queued/stored `attachment_urls` and direct document URL first;
 *  - inspects dedicated detail pages (EPMS PPRA, FDE, Punjab detail) when needed;
 *  - reconciles `document_ingest_jobs` and `doc_fetch_status`;
 *  - extracts deadlines, BidBrief, and FTS5 full text from downloaded files.
 */
export async function fetchDocumentsForTender(
  tenderId: string,
  options: {
    forceRefresh?: boolean;
    throwOnDetailError?: boolean;
    scanState?: ScanStateStore;
    ports?: CrawlerPorts;
  } = {}
): Promise<FetchDocumentsResult> {
  // One fetch per tender at a time, whoever asks (the worker passes ports, a click does not), so a
  // click and the worker never download the same tender together (SCR-13). A forced refresh or a
  // strict detail check still waits for the running fetch, then runs its own.
  const store = options.scanState ?? scanState;
  const running = store.getDocFetchPromise(tenderId);
  if (running) {
    if (!options.forceRefresh && !options.throwOnDetailError) return running as Promise<FetchDocumentsResult>;
    await running.catch(() => undefined);
  }
  const runPromise = runFetchDocumentsForTender(tenderId, options);
  store.setDocFetchPromise(tenderId, runPromise);
  return runPromise.finally(() => store.clearDocFetchPromise(tenderId, runPromise));
}

async function runFetchDocumentsForTender(
  tenderId: string,
  options: {
    forceRefresh?: boolean;
    throwOnDetailError?: boolean;
    scanState?: ScanStateStore;
    ports?: CrawlerPorts;
  } = {}
): Promise<FetchDocumentsResult> {
  const activeScanState = options.scanState ?? scanState;
  const activePorts = options.ports ?? getCrawlerPorts();
  const tender = getTenderById(tenderId);
  if (!tender) {
    throw new Error(`Tender not found: ${tenderId}`);
  }
  if (tender.pipeline_status === 'Passed') {
    throw new Error(`Cannot fetch documents for passed tender: ${tenderId}`);
  }

  const dossiers: CachedDossier[] = Array.isArray(tender.cached_dossiers) ? [...tender.cached_dossiers] : [];
  const cachedUrls = new Set(dossiers.map(d => d.originalUrl).filter(Boolean));
  const portalCode = getPortalFileCode(tender.portal_id);
  let newlyFetched = 0;

  if (!options.forceRefresh && countRealDossiers(dossiers) > 0) {
    markDocumentJobsDoneForUrls(tender.id, Array.from(cachedUrls), { includeDetailDiscover: true });
    const derived = refreshTenderDocFetchStatus(tender.id);
    if (derived === 'none') {
      setTenderProvenance(tender.id, { doc_fetch_status: 'complete' });
    }
    return {
      tender: getTenderById(tender.id),
      dossiers,
      newlyFetched: 0,
      expired: false
    };
  }

  activeScanState.beginDocFetch(tenderId);
  try {
    const isDirectFile = isDirectDocumentUrl(tender.direct_url);

    const downloadAndAttachUrl = async (u: string, idx: number): Promise<boolean> => {
      const added = await downloadAndAttachCandidateUrl(tender, portalCode, u, idx, dossiers, cachedUrls, {
        defaultLabel: isDirectFile && u === tender.direct_url ? 'Tender Document' : 'Bidding Document',
        maxDossiers: MAX_DOCUMENTS_PER_TENDER,
        checkCachedUrls: true,
        warnPrefix: 'FetchDocs',
        ports: activePorts
      });
      if (added) newlyFetched++;
      return added;
    };

    // Step A: Download known candidate URLs (attachment_urls + direct document URL) first.
    const knownUrls = orderDocumentCandidates({
      directUrl: tender.direct_url,
      attachmentUrls: tender.attachment_urls
    });
    // Downloaded a few at a time (the operator is waiting), then kept in candidate order (SCR-6).
    // A failed download frees its slot for the next candidate in the following round.
    // Corrigenda/addenda bypass MAX_DOCUMENTS_PER_TENDER so late amendments always download.
    const firstNew = dossiers.length;
    let stepAFailedCount = 0;
    let nextCandidate = 0;
    while (nextCandidate < knownUrls.length) {
      const room = Math.max(0, MAX_DOCUMENTS_PER_TENDER - dossiers.length);
      const round: number[] = [];
      let nonCorrInRound = 0;
      while (nextCandidate < knownUrls.length) {
        const u = knownUrls[nextCandidate];
        const isCorr = isCorrigendumUrlOrLabel(u);
        if (!cachedUrls.has(u) && (isCorr || nonCorrInRound < room)) {
          round.push(nextCandidate);
          if (!isCorr) nonCorrInRound++;
        }
        nextCandidate++;
        if (round.length >= ON_DEMAND_DOWNLOAD_CONCURRENCY) break;
      }
      if (round.length === 0) continue;
      await runWithConcurrency(round, ON_DEMAND_DOWNLOAD_CONCURRENCY, async idx => {
        const u = knownUrls[idx];
        const added = await downloadAndAttachUrl(u, idx);
        if (!added && !cachedUrls.has(u)) {
          stepAFailedCount++;
        }
      });
    }
    const candidateRank = (d: CachedDossier) => {
      const i = knownUrls.indexOf(d.originalUrl || '');
      return i < 0 ? knownUrls.length : i;
    };
    dossiers.splice(
      firstNew,
      dossiers.length - firstNew,
      ...dossiers.slice(firstNew).sort((a, b) => candidateRank(a) - candidateRank(b))
    );

    // Step B: Inspect detail source (adapter enrichment or HTML detail page) when needed.
    const portalDef = resolvePortalDefForTender(tender);
    const { detailPageChecked, attachmentFailedCount } = await inspectDetailSourceAndDownload({
      tender,
      portalDef,
      portalCode,
      dossiers,
      cachedUrls,
      forceRefresh: Boolean(options.forceRefresh),
      allowHtmlFallback: Boolean(
        tender.direct_url &&
        tender.direct_url.startsWith('http') &&
        !isDirectFile &&
        (dossiers.length === 0 || Boolean(options.forceRefresh))
      ),
      mergeAttachments: true,
      maxDiscoveredToDownload: MAX_DOCUMENTS_PER_TENDER,
      maxDossiers: MAX_DOCUMENTS_PER_TENDER,
      checkCachedUrls: true,
      indexFromDossiersLen: true,
      warnPrefix: 'FetchDocs',
      throwOnDetailError: Boolean(options.throwOnDetailError),
      ports: activePorts,
      onDownloaded: () => {
        newlyFetched++;
      }
    });

    // The old shared template "Tender Notice" link is dropped once the tender has a file of its own (KP-2b).
    dropTemplateNoticeLinks(dossiers);
    // Save the document list first, reconcile queue jobs, then read documents through the shared rules (B3).
    updateTenderFields(tender.id, { cached_dossiers: dossiers });
    if (newlyFetched > 0) {
      void defaultBidFolderSync.onDocumentsUpdated(tender.id).catch(err => reportIgnoredError('BidFolders', err));
    }
    markDocumentJobsDoneForUrls(tender.id, Array.from(cachedUrls), {
      includeDetailDiscover: dossiers.length > 0 || detailPageChecked
    });
    const hasAttachmentFailures = stepAFailedCount > 0 || attachmentFailedCount > 0;
    const derivedStatus = refreshTenderDocFetchStatus(tender.id);
    if (hasAttachmentFailures && (derivedStatus === 'complete' || derivedStatus === 'none')) {
      const hasClientDoc = dossiers.some(d => d.clientDocument !== false);
      setTenderProvenance(tender.id, { doc_fetch_status: hasClientDoc ? 'partial' : 'failed' });
    } else if (derivedStatus === 'none' && countRealDossiers(dossiers) > 0) {
      setTenderProvenance(tender.id, { doc_fetch_status: 'complete' });
    }

    const needsReading =
      newlyFetched > 0 ||
      !tender.closing_date ||
      !tender.reference_no ||
      !tender.description ||
      tender.description === tender.title;
    if (dossiers.length > 0 && needsReading) {
      const readOutcome = await extractAndApplyCachedDossiers({
        tender,
        dossiers,
        stopOnFirstResult: false,
        replaceDescription: false,
        catchErrors: true,
        warnPrefix: 'FetchDocs'
      });
      if (readOutcome.expired) {
        // Signal the removal explicitly instead of returning a fake 'Deleted' tender,
        // which the Inbox kept rendering as a ghost row.
        return { tender: null, dossiers, newlyFetched, expired: true };
      }
    }

    const updatedTender = getTenderById(tender.id)!;

    return {
      tender: updatedTender,
      dossiers,
      newlyFetched,
      expired: false,
      hasAttachmentFailures
    };
  } finally {
    activeScanState.endDocFetch(tenderId);
  }
}

/**
 * On-demand detail-page fetcher + Gemini AI analyzer for a single tender.
 * When forceRefresh is true, re-fetches the live portal page and updates attachments/summary.
 */
export async function analyzeTenderById(
  tenderId: string,
  options: { forceRefresh?: boolean; ports?: CrawlerPorts } = {}
): Promise<Tender | null> {
  const activePorts = options.ports ?? getCrawlerPorts();
  const tender = getTenderById(tenderId);
  if (!tender) return null;

  const dossiers = Array.isArray(tender.cached_dossiers) ? [...tender.cached_dossiers] : [];
  const cachedUrls = new Set(dossiers.map(d => d.originalUrl).filter(Boolean));
  const portalCode = getPortalFileCode(tender.portal_id);
  let detailText = '';
  const shouldFetchLive = Boolean(options.forceRefresh || dossiers.length === 0);

  // 1. Fetch from direct_url or scrape detail page for images/PDFs
  if (shouldFetchLive && tender.direct_url && tender.direct_url.startsWith('http')) {
    if (isDirectDocumentUrl(tender.direct_url)) {
      await downloadAndAttachCandidateUrl(tender, portalCode, tender.direct_url, 0, dossiers, cachedUrls, {
        defaultLabel: isImageUrl(tender.direct_url) ? 'Tender Notice Image' : 'Tender Document',
        maxDossiers: Number.MAX_SAFE_INTEGER,
        checkCachedUrls: true,
        warnPrefix: 'Analyze',
        ports: activePorts
      });
    } else {
      const portalDef = resolvePortalDefForTender(tender);
      const inspected = await inspectDetailSourceAndDownload({
        tender,
        portalDef,
        portalCode,
        dossiers,
        cachedUrls,
        forceRefresh: Boolean(options.forceRefresh),
        allowHtmlFallback: true,
        mergeAttachments: false,
        maxDiscoveredToDownload: 3,
        maxDossiers: Number.MAX_SAFE_INTEGER,
        checkCachedUrls: true,
        indexFromDossiersLen: false,
        logMissingDetailWarning: true,
        warnPrefix: 'Analyze',
        throwOnDetailError: false,
        ports: activePorts
      });
      detailText = inspected.detailText;
    }
  }

  // Save the (possibly new) document list before reading anything.
  updateTenderFields(tender.id, { cached_dossiers: dossiers });

  // 2. Read the first cached document that yields something, through the shared rules (B3).
  const readOutcome = await extractAndApplyCachedDossiers({
    tender,
    dossiers,
    stopOnFirstResult: true,
    replaceDescription: true,
    catchErrors: false,
    warnPrefix: 'Analyze'
  });
  if (readOutcome.appliedAny) {
    if (readOutcome.expired) return null;
    await refreshTenderSummary(tender.id).catch(err => reportIgnoredError('Summary', err));
    invalidateGenericFitScore(tender.id);
    return getTenderById(tender.id);
  }

  // 3. Fallback: summarize detail page text (or existing title/description) with Text AI (DeepSeek / Gemini). A
  // date read from page text may fill in or extend a deadline but never expire a tender.
  if (hasTextAiEngine() && tryConsumeDailyAiText()) {
    const textToAnalyze = detailText || tender.description || tender.title;
    const summary = await summarizeTenderTextWithAI({
      title: tender.title,
      organization: tender.organization,
      rawText: textToAnalyze
    });
    if (summary) {
      const closing = normalizeExtractedDate(summary.closingDateISO);
      const asResult: DocumentExtractionResult = {
        ...summary,
        closingDateISO: closing,
        closingDateFormatted: closing ? summary.closingDateFormatted || formatClosingDate(closing) : 'Not Available',
        extractionMethod: 'local_text_ai',
        confidence: 'low',
        docType: 'other',
        scopeText: (summary.summaryScope || '').slice(0, 1500),
        isCancellation: false,
        anchoredDeadlines: closing ? [closing] : [],
        canAutoExpire: false,
        needsVision: false,
        textChars: textToAnalyze.length
      };
      applyDocumentResultToTender(getTenderById(tender.id) || tender, asResult, {
        source: 'html_detail',
        replaceDescription: true,
        allowAutoExpire: false
      });
      await refreshTenderSummary(tender.id).catch(err => reportIgnoredError('Summary', err));
      invalidateGenericFitScore(tender.id);
      return getTenderById(tender.id);
    }
  }

  const latestTender = getTenderById(tender.id);
  if (detailText && !(latestTender?.description ?? tender.description)) {
    return updateTenderFields(tender.id, { description: cleanRowSummary(detailText, tender.title) });
  }
  return latestTender;
}
