import { isBppraDetailDiscoveryUrl } from '../../domain/detailDiscovery.js';
import {
  scrapeBppraPortal,
  parseBppraHtml,
  extractBppraReportTarget,
  fetchBppraDetailMetadata,
  type BppraReportTarget
} from '../bppraScraper.js';
import type { AdapterFieldUpdates, PortalAdapter } from './types.js';

export const bppraAdapter: PortalAdapter = {
  portalIds: ['bppra'],
  async scrapeListings(portal, ctx) {
    if (!ctx.usingRealTransport || !portal.tendersUrl.includes('bpptwo.vdc.services')) {
      return null;
    }
    return scrapeBppraPortal(portal, {
      depth: ctx.depth,
      knownMap: ctx.getKnownMap(),
      timeoutMs: ctx.degradedMode ? 45000 : 25000
    });
  },
  parseHtml($, portal) {
    return parseBppraHtml($, portal);
  },
  isDetailDiscoveryUrl: isBppraDetailDiscoveryUrl,
  async enrichDetail(ctx) {
    const { tender } = ctx;
    const target =
      extractBppraReportTarget(tender.direct_url) ??
      (tender.attachment_urls || [])
        .map(u => extractBppraReportTarget(u))
        .find((t): t is BppraReportTarget => t !== null) ??
      null;

    if (!target || !(ctx.forceRefresh || !tender.bid_brief || ctx.existingDossierCount === 0)) {
      return { handled: true, checked: false, discoveredUrls: [] };
    }

    const meta = await fetchBppraDetailMetadata(target.bidId, undefined, target.kind);
    if (!meta) {
      return { handled: true, checked: true, discoveredUrls: [] };
    }

    const fieldUpdates: AdapterFieldUpdates = {};
    if (ctx.forceRefresh || !tender.bid_brief) {
      fieldUpdates.bid_brief = meta.bidBrief;
    }
    if (meta.isCorrigendum && !tender.has_corrigendum) {
      fieldUpdates.has_corrigendum = 1;
    }

    const discoveredUrls =
      meta.attachmentUrls && meta.attachmentUrls.length > 0
        ? meta.attachmentUrls
        : meta.boqPdfUrl
          ? [meta.boqPdfUrl]
          : [];

    const noticeText = (meta.extractedText || '').trim();
    // The saved Portal notice is the whole report; the short digest stays the search and summary text.
    const fullReport = (meta.reportText || '').trim() || noticeText;

    return {
      handled: true,
      checked: true,
      fieldUpdates: Object.keys(fieldUpdates).length > 0 ? fieldUpdates : undefined,
      extractedText: noticeText || undefined,
      discoveredUrls,
      detailText: noticeText || undefined,
      portalNotice: noticeText
        ? {
            text: fullReport,
            originalUrl: tender.direct_url,
            label: 'Portal notice',
            docType: 'notice'
          }
        : undefined
    };
  }
};
