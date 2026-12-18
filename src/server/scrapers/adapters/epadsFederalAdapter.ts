import * as cheerio from 'cheerio';
import { isDirectDocumentUrl } from '../../../shared/documentUtils.js';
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
 * The bidding document and the agency's own annexures on an embedded SBD page. The generic
 * `/procurement/procurement-forms/` PDFs are the same on every tender, so they are skipped.
 */
export function extractEpadsSbdDocuments(sbdHtml: string, sbdUrl: string): string[] {
  const $ = cheerio.load(sbdHtml);
  const urls: string[] = [];
  $('a[href]').each((_, a) => {
    const href = ($(a).attr('href') || '').trim();
    if (!href || /\/procurement\/procurement-forms\//i.test(href)) return;
    const isBiddingDoc = /\/procurement\/SBD\/p\d+\/bidding-document\.pdf/i.test(href);
    const isAnnexure = /\/resources\/system\/procurement\/\d+\/annexure\//i.test(href);
    if (!isBiddingDoc && !isAnnexure) return;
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
    if (!sbdUrl) return { handled: true, checked: true, discoveredUrls: [] };
    const sbdHtml = await ctx.fetchHtml(sbdUrl);
    const text = noticeText(sbdHtml);
    return {
      handled: true,
      checked: true,
      discoveredUrls: extractEpadsSbdDocuments(sbdHtml, sbdUrl),
      extractedText: text || undefined,
      detailText: text || undefined
    };
  }
};
