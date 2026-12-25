import {
  getTenderById,
  getPortalById,
  getPortalAuthCredentials,
  updateTenderFields,
  mergeTenderAttachmentUrls,
  appendTenderExtractedText
} from '../db/index.js';
import {
  sanitizeOriginUrl,
  isImageUrl,
  isCorrigendumUrlOrLabel,
  capDocumentUrlsWithCorrigenda,
  MAX_DOCUMENTS_PER_TENDER
} from '../../shared/documentUtils.js';
import { Tender, CachedDossier } from '../../shared/types.js';
import { PORTAL_DEFINITIONS, PortalDefinition } from '../domain/portalList.js';
import { deriveDossierLabel, isHtmlContent, detectExtensionAndMime } from '../services/dossierManager.js';
import {
  saveTenderDocument,
  readCachedDossier,
  upgradeDossierDocTypeIfNeeded,
  DocType
} from '../services/dossierStore.js';
import { extractFromDocument, DocumentExtractionResult } from '../services/documentExtractor.js';
import { applyDocumentResultToTender } from '../services/documentApply.js';
import { extractHtmlDetailTargets } from './adapters/guards.js';
import { runDetailEnrichment } from './adapters/registry.js';
import { getCrawlerPorts, type CrawlerPorts } from './crawlerDeps.js';
import { asErrorLike } from '../../shared/errors.js';
export function resolvePortalDefForTender(tender: Tender): PortalDefinition & { sessionCookies?: string } {
  const canonicalDef = PORTAL_DEFINITIONS.find(p => p.id === tender.portal_id);
  let dbPortal: ReturnType<typeof getPortalById> = null;
  try {
    dbPortal = tender.portal_id ? getPortalById(tender.portal_id) : null;
  } catch {
    dbPortal = null;
  }

  if (dbPortal) {
    return {
      ...(canonicalDef || ({} as PortalDefinition)),
      id: dbPortal.portal_id,
      name: dbPortal.portal_name || canonicalDef?.name || tender.portal_name,
      category: (dbPortal.category || canonicalDef?.category || 'Federal/Regional') as PortalDefinition['category'],
      tier: (dbPortal.tier || canonicalDef?.tier || 'http') as PortalDefinition['tier'],
      baseUrl: sanitizeOriginUrl(
        dbPortal.base_url,
        canonicalDef?.baseUrl || sanitizeOriginUrl(tender.direct_url, tender.direct_url || '')
      ),
      tendersUrl: dbPortal.tenders_url || canonicalDef?.tendersUrl || tender.direct_url,
      loginUrl: dbPortal.login_url || canonicalDef?.loginUrl,
      accessMode: (dbPortal.access_mode || canonicalDef?.accessMode || 'public') as PortalDefinition['accessMode'],
      verifiedStatus: dbPortal.verified_status || canonicalDef?.verifiedStatus || 'User-configured',
      sessionCookies: getPortalAuthCredentials(dbPortal.portal_id)?.cookies || undefined
    };
  }

  return (
    canonicalDef ||
    ({
      id: tender.portal_id,
      name: tender.portal_name,
      baseUrl: sanitizeOriginUrl(tender.direct_url, tender.direct_url || ''),
      tendersUrl: tender.direct_url
    } as PortalDefinition)
  );
}

export async function downloadAndAttachCandidateUrl(
  tender: Tender,
  portalCode: string,
  url: string,
  idx: number,
  dossiers: CachedDossier[],
  cachedUrls: Set<string>,
  options: {
    defaultLabel?: string;
    maxDossiers?: number;
    checkCachedUrls?: boolean;
    warnPrefix?: string;
    ports?: CrawlerPorts;
  } = {}
): Promise<boolean> {
  const maxDossiers = options.maxDossiers ?? MAX_DOCUMENTS_PER_TENDER;
  if (!url) return false;
  const isCorr = isCorrigendumUrlOrLabel(url) || isCorrigendumUrlOrLabel(options.defaultLabel);
  if (!isCorr && dossiers.length >= maxDossiers) return false;
  if (options.checkCachedUrls && cachedUrls.has(url)) return false;
  const tag = options.warnPrefix || 'FetchDocs';
  const activePorts = options.ports ?? getCrawlerPorts();
  try {
    const buf = await activePorts.fetchFileBuffer(url);
    const ct = buf.contentType;
    if (isHtmlContent(buf, ct)) {
      console.warn(`[${tag}] Rejected HTML content from ${url} for ${tender.id}`);
      return false;
    }
    const detected = detectExtensionAndMime(buf, ct, url);
    const cdHeader = buf.contentDisposition;
    const defaultLabel = options.defaultLabel ?? (isImageUrl(url) ? 'Tender Notice Image' : 'Bidding Document');
    const doc = saveTenderDocument(tender.id, buf, {
      portalCode,
      referenceNo: tender.reference_no,
      title: tender.title,
      label: deriveDossierLabel(url, defaultLabel, idx + 1),
      originalUrl: url,
      contentDisposition: cdHeader,
      extension: detected.ext,
      mimeType: detected.mimeType,
      index: idx + 1,
      existingDossiers: dossiers,
      source: 'portal_scrape'
    });
    const existingShaIdx = dossiers.findIndex(d => d.sha256 === doc.sha256);
    if (existingShaIdx >= 0) {
      cachedUrls.add(url);
      return false;
    }
    const existingUrlIdx = url ? dossiers.findIndex(d => d.originalUrl === url) : -1;
    if (existingUrlIdx >= 0) {
      dossiers[existingUrlIdx] = doc;
      cachedUrls.add(url);
      return true;
    }
    const added = !dossiers.some(d => d.localPath === doc.localPath);
    if (added) {
      dossiers.push(doc);
    }
    cachedUrls.add(url);
    return added;
  } catch (dlErrCaught) {
    const dlErr = asErrorLike(dlErrCaught);
    console.warn(`[${tag}] Failed to download attachment ${url} for ${tender.id}:`, dlErr.message);
    return false;
  }
}

/** Document types the extractor can read: PDF, Word (.docx) and images. */
function isReadableDocumentMime(mimeType?: string | null): boolean {
  return Boolean(
    mimeType &&
    (mimeType.startsWith('image/') ||
      mimeType === 'application/pdf' ||
      mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
  );
}

/**
 * Shared detail-source inspection + attachment discovery helper used by both
 * `fetchDocumentsForTender` and `analyzeTenderById`.
 */
export async function inspectDetailSourceAndDownload(params: {
  tender: Tender;
  portalDef: PortalDefinition & { sessionCookies?: string };
  portalCode: string;
  dossiers: CachedDossier[];
  cachedUrls: Set<string>;
  forceRefresh: boolean;
  allowHtmlFallback: boolean;
  mergeAttachments: boolean;
  maxDiscoveredToDownload: number;
  maxDossiers: number;
  checkCachedUrls: boolean;
  indexFromDossiersLen: boolean;
  logMissingDetailWarning?: boolean;
  warnPrefix: string;
  throwOnDetailError?: boolean;
  ports: CrawlerPorts;
  onDownloaded?: () => void;
}): Promise<{ detailPageChecked: boolean; detailText: string; attachmentFailedCount: number }> {
  const {
    tender,
    portalDef,
    portalCode,
    dossiers,
    cachedUrls,
    forceRefresh,
    allowHtmlFallback,
    mergeAttachments,
    maxDiscoveredToDownload,
    maxDossiers,
    checkCachedUrls,
    indexFromDossiersLen,
    logMissingDetailWarning,
    warnPrefix,
    throwOnDetailError,
    ports,
    onDownloaded
  } = params;

  let detailPageChecked = false;
  let detailText = '';
  let attachmentFailedCount = 0;

  const downloadDiscovered = async (urls: string[]) => {
    // Files already saved are left out before the cap, so they cannot use up the places meant for new ones.
    const wanted = checkCachedUrls ? urls.filter(u => !cachedUrls.has(u)) : urls;
    const capped = capDocumentUrlsWithCorrigenda(wanted, maxDiscoveredToDownload);
    for (let idx = 0; idx < capped.length; idx++) {
      const url = capped[idx];
      if (dossiers.length >= maxDossiers && !isCorrigendumUrlOrLabel(url)) continue;
      const wasCached = cachedUrls.has(url);
      const added = await downloadAndAttachCandidateUrl(
        tender,
        portalCode,
        url,
        indexFromDossiersLen ? dossiers.length + idx : idx,
        dossiers,
        cachedUrls,
        {
          defaultLabel: indexFromDossiersLen ? 'Bidding Document' : undefined,
          maxDossiers,
          checkCachedUrls,
          warnPrefix,
          ports
        }
      );
      if (added) {
        onDownloaded?.();
      } else if (!wasCached && !cachedUrls.has(url)) {
        attachmentFailedCount++;
      }
    }
  };

  try {
    const enrichment = await runDetailEnrichment({
      tender,
      portal: portalDef,
      existingDossierCount: dossiers.length,
      forceRefresh,
      fetchHtml: (url: string) => ports.fetchHtml(url)
    });

    if (enrichment?.handled) {
      if (enrichment.checked !== false) {
        detailPageChecked = true;
      }
      if (enrichment.fieldUpdates && Object.keys(enrichment.fieldUpdates).length > 0) {
        updateTenderFields(tender.id, enrichment.fieldUpdates);
      }
      if (enrichment.extractedText) {
        appendTenderExtractedText(tender.id, enrichment.extractedText);
      }
      if (enrichment.detailText) {
        detailText = enrichment.detailText;
      }
      const discoveredUrls = enrichment.discoveredUrls || [];
      if (mergeAttachments && discoveredUrls.length > 0) {
        mergeTenderAttachmentUrls(tender.id, discoveredUrls);
      }
      await downloadDiscovered(discoveredUrls);
      const noticeText = enrichment.portalNotice?.text?.trim();
      if (noticeText) {
        const noticeLabel = enrichment.portalNotice?.label || 'Portal notice';
        const noticeUrl = enrichment.portalNotice?.originalUrl || tender.direct_url || '';
        const noticeDoc = saveTenderDocument(tender.id, Buffer.from(noticeText, 'utf8'), {
          portalCode,
          referenceNo: tender.reference_no,
          title: tender.title,
          label: noticeLabel,
          originalUrl: noticeUrl,
          originalName: 'portal-notice.txt',
          docType: enrichment.portalNotice?.docType || 'notice',
          mimeType: 'text/plain',
          extension: '.txt',
          index: dossiers.length + 1,
          existingDossiers: dossiers,
          source: 'portal_scrape',
          clientDocument: false
        });
        const existingShaIdx = dossiers.findIndex(d => d.sha256 === noticeDoc.sha256);
        if (existingShaIdx === -1) {
          const existingNoticeIdx = dossiers.findIndex(
            d => d.clientDocument === false && d.label === noticeLabel && d.originalUrl === noticeUrl
          );
          if (existingNoticeIdx >= 0) {
            dossiers[existingNoticeIdx] = noticeDoc;
          } else {
            dossiers.push(noticeDoc);
          }
        }
        if (noticeUrl) cachedUrls.add(noticeUrl);
      }
    } else if (allowHtmlFallback) {
      const html = await ports.fetchHtml(tender.direct_url);
      detailPageChecked = true;
      const extracted = extractHtmlDetailTargets(html, tender, portalDef);
      if (extracted.found) {
        detailText = extracted.detailText;
        if (mergeAttachments && extracted.discoveredUrls.length > 0) {
          mergeTenderAttachmentUrls(tender.id, extracted.discoveredUrls);
        }
        await downloadDiscovered(extracted.discoveredUrls);
      } else if (logMissingDetailWarning) {
        console.warn(
          `[${warnPrefix}] Tender ${tender.id} has listing URL ${tender.direct_url} and was not found in page rows. Skipping body PDF scraping.`
        );
      }
    }
  } catch (errCaught) {
    const err = asErrorLike(errCaught);
    const errVerb = warnPrefix === 'Analyze' ? 'detail page' : 'detail source';
    console.warn(`[${warnPrefix}] Could not fetch ${errVerb} for ${tender.id}:`, err.message);
    if (throwOnDetailError && dossiers.length === 0) {
      throw err;
    }
  }

  return { detailPageChecked, detailText, attachmentFailedCount };
}

/**
 * Shared cached-dossier extraction, doc-type upgrade, and tender-field application loop
 * used by both `fetchDocumentsForTender` and `analyzeTenderById`.
 */
export async function extractAndApplyCachedDossiers(params: {
  tender: Tender;
  dossiers: CachedDossier[];
  stopOnFirstResult: boolean;
  replaceDescription: boolean;
  catchErrors: boolean;
  warnPrefix: string;
}): Promise<{ expired: boolean; appliedAny: boolean }> {
  const { tender, dossiers, stopOnFirstResult, replaceDescription, catchErrors, warnPrefix } = params;
  let dossiersRenamed = false;
  let firstResult: DocumentExtractionResult | null = null;
  let firstDoc: CachedDossier | null = null;
  let appliedAny = false;

  const orderedIndices = dossiers
    .map((_, idx) => idx)
    .sort((a, b) => {
      const isCorrA =
        dossiers[a]?.docType === 'corrigendum' || /corrigend|addend|exten/i.test(dossiers[a]?.label || '');
      const isCorrB =
        dossiers[b]?.docType === 'corrigendum' || /corrigend|addend|exten/i.test(dossiers[b]?.label || '');
      return Number(isCorrB) - Number(isCorrA);
    });

  for (const i of orderedIndices) {
    const doc = dossiers[i];
    if (!isReadableDocumentMime(doc.mimeType)) continue;
    const buf = readCachedDossier(tender.id, doc);
    if (!buf) continue;

    try {
      // Local text first (digital PDFs/DOCX); Gemini Vision only for scans and images.
      const docResult = await extractFromDocument(buf, doc.mimeType, doc.label || '', {
        title: tender.title,
        organization: tender.organization
      });
      const upgraded = upgradeDossierDocTypeIfNeeded(tender, doc, docResult.docType as DocType, dossiers);
      if (upgraded.upgraded) {
        dossiers.splice(0, dossiers.length, ...upgraded.dossiers);
        if (stopOnFirstResult) {
          updateTenderFields(tender.id, { cached_dossiers: dossiers });
        } else {
          dossiersRenamed = true;
        }
      }

      const hasYield = Boolean(
        docResult.closingDateISO ||
        docResult.referenceNo ||
        docResult.summaryScope ||
        docResult.bidBrief ||
        docResult.extractedText
      );
      if (!hasYield) continue;

      if (stopOnFirstResult) {
        firstResult = docResult;
        firstDoc = doc;
        break;
      }

      if (dossiersRenamed) {
        updateTenderFields(tender.id, { cached_dossiers: dossiers });
        dossiersRenamed = false;
      }
      const applied = applyDocumentResultToTender(getTenderById(tender.id) || tender, docResult, {
        label: doc.label,
        fileKey: doc.sha256
      });
      appliedAny = true;
      if (applied === 'expired') {
        return { expired: true, appliedAny: true };
      }
    } catch (eCaught) {
      const e = asErrorLike(eCaught);
      if (!catchErrors) throw e;
      console.warn(`[${warnPrefix}] Extraction failed for document ${doc.label || doc.localPath}:`, e.message);
    }
  }

  if (dossiersRenamed) {
    updateTenderFields(tender.id, { cached_dossiers: dossiers });
  }

  if (firstResult) {
    const applied = applyDocumentResultToTender(getTenderById(tender.id) || tender, firstResult, {
      replaceDescription,
      label: firstDoc?.label,
      fileKey: firstDoc?.sha256
    });
    return { expired: applied === 'expired', appliedAny: true };
  }

  return { expired: false, appliedAny };
}
