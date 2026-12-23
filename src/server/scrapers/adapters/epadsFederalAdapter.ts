import * as cheerio from 'cheerio';
import { isDirectDocumentUrl } from '../../../shared/documentUtils.js';
import { formatClosingDate, parseDateString } from '../../domain/dateParser.js';
import { epadsFederalIdFromUrl } from '../../domain/epadsReference.js';
import type { PortalAdapter } from './types.js';
import { parseEpadsFederalListing } from './epadsFederalParsing.js';

const PA_ORIGIN = 'https://pa.epads.gov.pk';
const MAX_DETAIL_TEXT = 20000;

/** Absolute `pa.epads.gov.pk` URL for a link found on the embedded bidding-document page. */
function toPaUrl(href: string, base: string): string | null {
  try {
    const u = new URL(href, base);
    return u.hostname.endsWith('.epads.gov.pk') || u.hostname === 'epads.gov.pk' ? u.toString() : null;
  } catch {
    return null;
  }
}

/**
 * The bidding document and the agency's own annexures on an embedded SBD page: PDFs linked with
 * `<a href>` and annexures shown in an `<embed src>` viewer. The generic
 * `/procurement/procurement-forms/` PDFs are the same on every tender, so they are skipped.
 */
export function extractEpadsSbdDocuments(sbdHtml: string, sbdUrl: string): string[] {
  const $ = cheerio.load(sbdHtml);
  const urls: string[] = [];
  $('a[href], embed[src]').each((_, a) => {
    const href = ($(a).attr('href') || $(a).attr('src') || '').trim();
    if (!href || /\/procurement\/procurement-forms\//i.test(href)) return;
    const isBiddingDoc = /\/procurement\/(?:SBD|PQ|EOI|NIT|pre-?qualification)\/[^"']+\.pdf/i.test(href);
    const isProcurementPdf = /\/procurement\/[^"']+\.pdf/i.test(href);
    const isAnnexure = /\/resources\/system\/procurement\/\d+\/annexure\//i.test(href);
    if (!isBiddingDoc && !isProcurementPdf && !isAnnexure) return;
    const abs = toPaUrl(href, sbdUrl);
    if (abs && !urls.includes(abs)) urls.push(abs);
  });
  return urls;
}

/** The embedded bidding-document page URL (`pa.epads.gov.pk/procurement/<type>/<id>/sbd`) from a tender page. */
export function extractEpadsSbdUrl(tenderHtml: string): string | null {
  const $ = cheerio.load(tenderHtml);
  const src = $('iframe[src*="/sbd"]').first().attr('src');
  return src ? toPaUrl(src, PA_ORIGIN) : null;
}

/** The procurement notice (NIT) text from an SBD page, without the script, style and menu noise. */
function noticeText(sbdHtml: string): string {
  const $ = cheerio.load(sbdHtml);
  $('script, style, nav, header, footer, select, option').remove();
  return $('body').text().replace(/\s+/g, ' ').trim().slice(0, MAX_DETAIL_TEXT);
}

/** Text of a federal tender page that has no embedded bidding-document page (menus and jurisdiction picker left out). */
export function epadsTenderPageText(tenderHtml: string): string {
  const text = noticeText(tenderHtml);
  const start = text.indexOf('Go Back');
  return (start >= 0 && start < 1200 ? text.slice(start + 'Go Back'.length) : text).trim();
}

const EPADS_NIT_DEADLINE_PATTERNS: RegExp[] = [
  /must\s+be\s+submitted[\s\S]{0,120}?\bon\s+or\s+before\s+(?:[A-Za-z]+,\s*)?([A-Za-z]+\s+\d{1,2},\s*\d{4}\s+\d{1,2}:\d{2}\s*(?:AM|PM))/i,
  /must\s+be\s+submitted[\s\S]{0,120}?\bon\s+or\s+before\s+(?:[A-Za-z]+,\s*)?(\d{1,2}\s+[A-Za-z]+\s+\d{4}\s+\d{1,2}:\d{2}\s*(?:AM|PM))/i,
  /\bon\s+or\s+before\s+(?:[A-Za-z]+,\s*)?([A-Za-z]+\s+\d{1,2},\s*\d{4}\s+\d{1,2}:\d{2}\s*(?:AM|PM))/i
];

/** Extracts an explicit-time submission deadline from EPADS v2.0 NIT text (e.g. "Friday, January 22, 2027 02:00 PM"). */
export function extractEpadsNoticeDeadline(text: string): { iso: string; formatted: string } | null {
  for (const rx of EPADS_NIT_DEADLINE_PATTERNS) {
    const match = rx.exec(text);
    if (!match?.[1]) continue;
    const raw = match[1].replace(/\s+/g, ' ').trim();
    const iso = parseDateString(raw);
    if (!iso) continue;
    return { iso, formatted: formatClosingDate(iso, { explicitTime: true }) };
  }
  return null;
}

/**
 * Federal EPADS (epads.gov.pk, EPADS v2.0). Listing: server-rendered table, 100 rows per page, 15 pages,
 * sorted by closing date (so new tenders can sit on any page: `stopAfterClosedPages` turns the
 * known-page early stop off). Documents: the tender page embeds `pa.epads.gov.pk/.../sbd`, which links
 * the bidding document and annexures as anonymous PDFs.
 */
export const epadsFederalAdapter: PortalAdapter = {
  portalIds: ['epads_federal'],
  isDetailDiscoveryUrl: (url: string) => Boolean(epadsFederalIdFromUrl(url)) && !isDirectDocumentUrl(url),
  parseHtml($, portal) {
    const rows = $('table tbody tr').filter(
      (_, el) => $(el).find('a[href*="/opportunities/federal/procurements/"]').length > 0
    );
    if (rows.length === 0) return { matched: false, items: [] };
    return { matched: true, items: parseEpadsFederalListing($, portal), sanitize: true, stopOnEmpty: true };
  },
  async enrichDetail(ctx) {
    const { tender } = ctx;
    if (!epadsFederalIdFromUrl(tender.direct_url)) return { handled: true, checked: false, discoveredUrls: [] };
    if (ctx.existingDossierCount > 0 && !ctx.forceRefresh) return { handled: true, checked: false, discoveredUrls: [] };

    const tenderHtml = await ctx.fetchHtml(tender.direct_url);
    const sbdUrl = extractEpadsSbdUrl(tenderHtml);
    if (!sbdUrl) {
      // No embedded document page (evaluation stage, item-list tenders): the portal published no files, so
      // the page's own text is kept as the notice and the tender reads "no files published".
      const pageText = epadsTenderPageText(tenderHtml);
      const hasText = pageText.length >= 200;
      return {
        handled: true,
        checked: true,
        discoveredUrls: [],
        extractedText: hasText ? pageText : undefined,
        detailText: hasText ? pageText : undefined
      };
    }
    const sbdHtml = await ctx.fetchHtml(sbdUrl);
    const text = noticeText(sbdHtml);
    const deadline = text ? extractEpadsNoticeDeadline(text) : null;
    return {
      handled: true,
      checked: true,
      discoveredUrls: extractEpadsSbdDocuments(sbdHtml, sbdUrl),
      extractedText: text || undefined,
      detailText: text || undefined,
      ...(deadline
        ? {
            fieldUpdates: {
              closing_date: deadline.iso,
              closing_date_formatted: deadline.formatted
            }
          }
        : {})
    };
  }
};
