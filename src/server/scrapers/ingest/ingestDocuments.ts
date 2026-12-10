import {
  capDocumentUrlsWithCorrigenda,
  isDirectDocumentUrl,
  isDownloadableCandidateUrl
} from '../../../shared/documentUtils.js';
import { CachedDossier } from '../../../shared/types.js';
import { RawScrapedItem } from '../portalParsers.js';
import { documentJobPriority } from '../../db/repositories/ingestJobsRepo.js';
import { readCachedDossier, shouldUpgradeDocType, renameDossierToCanonical } from '../../services/dossierStore.js';
import { deriveDossierLabel } from '../../services/dossierManager.js';
import { extractFromDocument } from '../../services/documentExtractor.js';
import {
  INGEST_DEFAULTS,
  getActiveScanBudget,
  maxFileBytes,
  tryConsumeScanVision
} from '../../services/ingestBudget.js';
import { getCrawlerPorts, type CrawlerPorts } from '../crawlerDeps.js';
import { asErrorLike } from '../../../shared/errors.js';
import { MAX_DOCUMENTS_PER_TENDER, UpfrontExtraction } from './ingestShared.js';

/** Document candidate ordering and time-boxed upfront download/reading for newly scraped tenders. */

/**
 * Deduplicates a tender's document links (direct document first), filters out non-downloadable
 * HTML/server-page links, sorts them so corrigenda are read before primary documents and those
 * before everything else, and caps regular files at 10 while keeping all corrigenda/addenda.
 */
export function orderDocumentCandidates(item: Pick<RawScrapedItem, 'directUrl' | 'attachmentUrls'>): string[] {
  const urls: string[] = [];
  if (isDirectDocumentUrl(item.directUrl)) urls.push(item.directUrl);
  for (const u of item.attachmentUrls || []) {
    if (u && isDownloadableCandidateUrl(u) && !urls.includes(u)) urls.push(u);
  }
  const sorted = urls
    .map((u, i) => ({ u, i, p: documentJobPriority(u) }))
    .sort((a, b) => a.p - b.p || a.i - b.i)
    .map(x => x.u);
  return capDocumentUrlsWithCorrigenda(sorted, MAX_DOCUMENTS_PER_TENDER);
}

export function withTimeout<T>(promise: Promise<T>, ms: number, label: string, onTimeout?: () => void): Promise<T> {
  if (ms <= 0) {
    onTimeout?.();
    return Promise.reject(new Error(`${label}: time budget exhausted`));
  }
  let timer: NodeJS.Timeout;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => {
        onTimeout?.();
        reject(new Error(`${label}: timed out after ${Math.round(ms / 1000)}s`));
      }, ms);
    })
  ]).finally(() => clearTimeout(timer));
}

/**
 * Downloads and reads up to UPFRONT_MAX_DOCS documents in parallel within a 20-second budget
 * per tender. Downloads that fail or time out are aborted and returned for the queue; scanned
 * documents the scan's Vision budget could not cover are returned so the worker reads them later.
 */
export async function fetchAndReadDocumentsUpfront(
  tenderId: string,
  item: RawScrapedItem,
  urls: string[],
  portalId?: string,
  ports?: CrawlerPorts
): Promise<{
  dossiers: CachedDossier[];
  extractions: UpfrontExtraction[];
  failedUrls: string[];
  extractFailedUrls: string[];
  visionPendingUrls: string[];
}> {
  const activePorts = ports ?? getCrawlerPorts();
  const budgetEnd = Date.now() + INGEST_DEFAULTS.perTenderBudgetMs;
  const maxBytes = getActiveScanBudget()?.maxFileBytes ?? maxFileBytes();
  const dossiers: CachedDossier[] = [];
  const extractions: UpfrontExtraction[] = [];
  const failedUrls: string[] = [];
  const extractFailedUrls: string[] = [];
  const visionPendingUrls: string[] = [];

  await Promise.all(
    urls.map(async url => {
      const isImage = /\.(jpe?g|png|webp)(\?|$)/i.test(url);
      const label = isImage ? 'Tender Notice Image' : deriveDossierLabel(url);
      const controller = new AbortController();
      let downloadCompleted = false;
      try {
        const doc = await withTimeout(
          activePorts.downloadAndCacheDossier(tenderId, url, label, {
            signal: controller.signal,
            maxBytes,
            tenderMeta: { portalId: portalId || null, referenceNo: item.referenceNo || null, title: item.title }
          }),
          budgetEnd - Date.now(),
          'download',
          () => controller.abort()
        );
        if (!doc) {
          failedUrls.push(url);
          return;
        }
        downloadCompleted = true;
        if (!doc.sha256 || !dossiers.some(d => d.sha256 === doc.sha256)) {
          dossiers.push(doc);
        }
        if ((doc.sizeBytes || 0) > maxBytes) return; // kept for the operator, too large to read
        const buf = readCachedDossier(tenderId, doc);
        if (!buf) {
          extractFailedUrls.push(url);
          return;
        }
        // Aborted when the budget runs out, so no Vision call starts after the worker has been
        // handed this document (SCR-3).
        const extractController = new AbortController();
        const result = await withTimeout(
          extractFromDocument(buf, doc.mimeType, doc.label || label, {
            title: item.title,
            organization: item.organization,
            allowVisionCall: tryConsumeScanVision,
            signal: extractController.signal
          }),
          budgetEnd - Date.now(),
          'extract',
          () => extractController.abort()
        );
        let finalDoc = doc;
        if (shouldUpgradeDocType(doc.docType, result.docType)) {
          const renamed = renameDossierToCanonical(
            { id: tenderId, portal_id: portalId, reference_no: item.referenceNo || null, title: item.title },
            doc,
            result.docType,
            dossiers
          );
          finalDoc = renamed.dossier;
          const idx = dossiers.indexOf(doc);
          if (idx >= 0) dossiers[idx] = finalDoc;
        }
        if (result.needsVision) visionPendingUrls.push(url);
        extractions.push({ dossier: finalDoc, result });
      } catch (errCaught) {
        const err = asErrorLike(errCaught);
        controller.abort();
        console.warn(`[CrawlIngest] Upfront document fetch for ${tenderId} deferred (${url}):`, err.message);
        if (downloadCompleted) {
          extractFailedUrls.push(url);
        } else {
          failedUrls.push(url);
        }
      }
    })
  );

  return { dossiers, extractions, failedUrls, extractFailedUrls, visionPendingUrls };
}
