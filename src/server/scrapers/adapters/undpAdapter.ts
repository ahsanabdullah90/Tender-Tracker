import type { AnyNode } from 'domhandler';
import * as cheerio from 'cheerio';
import { isCorrigendumLabel, isDirectDocumentUrl } from '../../../shared/documentUtils.js';
import { isUndpDetailDiscoveryUrl } from '../../domain/detailDiscovery.js';
import { discoverUndpSharepointFiles } from '../../services/undpSharepointClient.js';
import { fetchHtmlSmart, isUsingRealFetchTransport } from '../crawlerDeps.js';
import { formatClosingDate, parseUndpDateString, parseUndpPublishDate } from '../../domain/dateParser.js';
import { isNonBidEvaluationOrPlanTitle, RawScrapedItem } from '../parserHelpers.js';
import { detectHtmlAccessBlock } from './guards.js';
import type { AdapterFieldUpdates, PortalAdapter } from './types.js';
import {
  isExcludedUndpIndividualNotice,
  isPakistanUndpRow,
  normalizeUndpDetailUrl,
  parseUndpDetailHtml,
  parseUndpReference
} from './undpParsing.js';

export {
  isExcludedUndpIndividualNotice,
  isPakistanUndpRow,
  normalizeUndpDetailUrl,
  parseUndpDetailHtml,
  parseUndpReference
} from './undpParsing.js';
export type { UndpDetailParsed } from './undpParsing.js';

const UNDP_PAK_ORG = 'United Nations Development Programme (UNDP Pakistan)';

function readCellTextWithLineBreaks($: cheerio.CheerioAPI, cellEl: AnyNode | undefined): string {
  const clone = $(cellEl).clone();
  clone.find('.vacanciesTable__cell__label').remove();
  clone.find('br').replaceWith(' ');
  return clone
    .text()
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export const undpAdapter: PortalAdapter = {
  portalIds: ['undp'],
  transport: {
    degradedTimeoutMs: 45000,
    forwardResponseCookiesOnPagination: false
  },
  isDetailDiscoveryUrl: (url: string) => isUndpDetailDiscoveryUrl(url, 'undp'),

  parseHtml($, portal) {
    const rows = $('.vacanciesTable a.vacanciesTable__row, a.vacanciesTableLink.vacanciesTable__row');
    if (rows.length === 0) {
      return { matched: false, items: [] };
    }

    const items: RawScrapedItem[] = [];
    const seenUrls = new Set<string>();

    rows.each((_, el) => {
      const cells = $(el).find('.vacanciesTable__cell');
      if (cells.length < 4) return;

      const title = readCellTextWithLineBreaks($, cells.get(0));
      const rawRef = readCellTextWithLineBreaks($, cells.get(1));
      const officeCountry = readCellTextWithLineBreaks($, cells.get(2));
      const process = readCellTextWithLineBreaks($, cells.get(3));
      const deadlineText = cells.length >= 5 ? readCellTextWithLineBreaks($, cells.get(4)) : '';
      const postedText = cells.length >= 6 ? readCellTextWithLineBreaks($, cells.get(5)) : '';

      if (!title || title.length <= 5) return;

      const directUrl = normalizeUndpDetailUrl($(el).attr('href'), portal);
      if (seenUrls.has(directUrl)) return;
      seenUrls.add(directUrl);

      if (!isPakistanUndpRow({ officeCountry, refNo: rawRef, title })) return;
      if (
        isExcludedUndpIndividualNotice({
          process,
          title,
          rowClass: $(el).attr('class')
        })
      ) {
        return;
      }
      if (isNonBidEvaluationOrPlanTitle(title, directUrl)) return;

      const { referenceNo, secondaryRef, revision } = parseUndpReference(rawRef, title);
      const closingDate = parseUndpDateString(deadlineText);
      const publishDate = parseUndpPublishDate(postedText);

      const summaryTags = [
        process,
        secondaryRef ? `Ref: ${secondaryRef}` : '',
        revision ? `Amendment Rev ${revision}` : '',
        'UNDP Pakistan'
      ].filter(Boolean);

      items.push({
        referenceNo,
        title,
        organization: UNDP_PAK_ORG,
        directUrl,
        publishDate,
        closingDate,
        location: 'Pakistan',
        description: summaryTags.join(' · ').slice(0, 350),
        isCorrigendum: Boolean(revision) || isCorrigendumLabel(title),
        attachmentUrls: []
      });
    });

    // Always stopOnEmpty: true when .vacanciesTable matched so 0 Pakistan firm tenders on an
    // active global UNDP board never triggers genericAdapter or AI DOM scraping of foreign tenders.
    return { matched: true, items, stopOnEmpty: true, sanitize: false };
  },

  async scrapeListings(portal, ctx) {
    const timeoutMs = ctx.degradedMode ? 45000 : 25000;
    let html: string;
    try {
      const fetched = await fetchHtmlSmart(portal.tendersUrl, portal.sessionCookies, timeoutMs);
      html = fetched.html;
    } catch {
      // Fall back to scrapePortal's standard retry + HTTP 404/410/500 Auto-Healer pipeline
      return null;
    }
    const $ = cheerio.load(html);

    const blocked = detectHtmlAccessBlock($, html, portal);
    if (blocked) {
      return { ...blocked, pagesScanned: 1 };
    }

    const parsed = undpAdapter.parseHtml!($, portal);
    const items = parsed.items;
    const knownMap = ctx.getKnownMap();

    const targetsToEnrich = items
      .filter(item => {
        if (!knownMap) return true;
        const known = knownMap.get(item.directUrl.toLowerCase());
        if (!known) return true;
        if (item.isCorrigendum) return true;
        if (item.closingDate && known.closing_date) {
          const delta = Math.abs(new Date(item.closingDate).getTime() - new Date(known.closing_date).getTime());
          return !Number.isFinite(delta) || delta > 60_000;
        }
        return Boolean(item.closingDate) !== Boolean(known.closing_date);
      })
      .slice(0, 8);

    // Bounded concurrency of 3 for new/amended Pakistan notices so full Scope enters track & semantic matching immediately.
    const queue = [...targetsToEnrich];
    const workers = Array.from({ length: Math.min(3, queue.length) }, async () => {
      while (queue.length > 0) {
        const item = queue.shift();
        if (!item) break;
        try {
          const detailRes = await fetchHtmlSmart(item.directUrl, portal.sessionCookies, 15000);
          const detail = parseUndpDetailHtml(detailRes.html, portal);
          if (!detail) continue;

          if (detail.description && detail.description.length > (item.description?.length || 0)) {
            item.description = detail.description;
          }
          if (detail.closingDate && !item.closingDate) {
            item.closingDate = detail.closingDate;
          }
          if (detail.revision) {
            item.isCorrigendum = true;
          }
          if (detail.directAttachments.length > 0) {
            item.attachmentUrls = Array.from(new Set([...(item.attachmentUrls || []), ...detail.directAttachments]));
          }
        } catch {
          // Graceful fallback: keep row-level metadata extracted from index.cfm
        }
      }
    });
    await Promise.all(workers);

    return { items, hitlRequired: false, pagesScanned: 1 };
  },

  async enrichDetail(ctx) {
    const { tender, portal } = ctx;
    if (!tender.direct_url || !tender.direct_url.startsWith('http') || isDirectDocumentUrl(tender.direct_url)) {
      return { handled: true, checked: false, discoveredUrls: [] };
    }

    const html = await ctx.fetchHtml(tender.direct_url);
    const $ = cheerio.load(html);
    if (detectHtmlAccessBlock($, html, portal)) {
      return { handled: true, checked: false, discoveredUrls: [] };
    }
    const detail = parseUndpDetailHtml(html, portal);
    if (!detail) {
      return { handled: true, checked: true, discoveredUrls: [] };
    }

    const fieldUpdates: AdapterFieldUpdates = {};
    if (
      detail.description &&
      (ctx.forceRefresh || !tender.description || detail.description.length > tender.description.length + 20)
    ) {
      fieldUpdates.description = detail.description;
    }
    if (ctx.forceRefresh || !tender.bid_brief) {
      fieldUpdates.bid_brief = detail.bidBrief;
    }
    if (detail.isPakistan && (!tender.location || tender.location === 'Not Specified')) {
      fieldUpdates.location = 'Pakistan';
    }
    if (detail.closingDate && !tender.closing_date) {
      fieldUpdates.closing_date = detail.closingDate;
      fieldUpdates.closing_date_formatted = formatClosingDate(detail.closingDate);
    }

    let sharepointUrls: string[] = [];
    if (
      (ctx.existingDossierCount === 0 || ctx.forceRefresh) &&
      (detail.sharepointAllItemsUrl || detail.sharepointBootstrapUrl) &&
      (ctx.usingRealTransport ?? isUsingRealFetchTransport())
    ) {
      sharepointUrls = await discoverUndpSharepointFiles({
        allItemsUrl: detail.sharepointAllItemsUrl,
        shareBootstrapUrl: detail.sharepointBootstrapUrl,
        negotiationNumber: detail.referenceNo || tender.reference_no
      });
    }

    const discoveredUrls = Array.from(new Set([...detail.directAttachments, ...sharepointUrls]));

    return {
      handled: true,
      checked: true,
      fieldUpdates: Object.keys(fieldUpdates).length > 0 ? fieldUpdates : undefined,
      extractedText: detail.extractedText || undefined,
      detailText: detail.extractedText || undefined,
      discoveredUrls
    };
  }
};
