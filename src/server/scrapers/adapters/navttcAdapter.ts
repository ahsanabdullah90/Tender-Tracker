import type * as cheerio from 'cheerio';
import { parseDateString } from '../../domain/dateParser.js';
import type { PortalDefinition } from '../../domain/portalList.js';
import { isNonBidEvaluationOrPlanTitle, type RawScrapedItem, resolvePortalUrl } from '../parserHelpers.js';
import type { PortalAdapter } from './types.js';

const NAVTTC_ORGANIZATION = 'National Vocational and Technical Training Commission (NAVTTC)';
/** The page files some real calls as a "notice"; these words tell them from circulars and results. */
const PROCUREMENT_TITLE_RE =
  /\b(EOI|RFP|RFQ|ITB|tenders?|bids?|bidding|procurement|expression of interest|request for proposals?|pre-?qualification|hiring of .*(firm|company))\b/i;
const FILE_RE = /\.(pdf|docx?|xlsx?|zip|rar|jpe?g|png)$/i;

/**
 * NAVTTC's own "Notices and tenders" page (EX-4b, a trial source). Each card links straight to the advert
 * file; some carry an "Ends ..." date. Cards the page marks as expired are skipped, and the app's normal
 * rules drop past deadlines and old undated ones.
 */
export function parseNavttcListing($: cheerio.CheerioAPI, portal: PortalDefinition): RawScrapedItem[] {
  const items: RawScrapedItem[] = [];
  const seen = new Set<string>();
  $('article[data-notice-item]:not(.is-expired)').each((_, el) => {
    const card = $(el);
    const link = card.find('.notice-card__title a').first();
    const title = link.text().replace(/\s+/g, ' ').trim();
    const href = link.attr('href');
    if (!title || !href) return;
    if (card.attr('data-type') !== 'tender' && !PROCUREMENT_TITLE_RE.test(title)) return;

    const directUrl = resolvePortalUrl(href, portal);
    if (seen.has(directUrl)) return;
    if (isNonBidEvaluationOrPlanTitle(title, directUrl)) return;
    seen.add(directUrl);

    const ends = card
      .find('.notice-card__win--end')
      .text()
      .replace(/\s+/g, ' ')
      .replace(/^\s*Ends\s*/i, '')
      .trim();
    const published = card.find('time[datetime]').attr('datetime');
    items.push({
      title,
      organization: NAVTTC_ORGANIZATION,
      directUrl,
      publishDate: published || undefined,
      closingDate: ends ? parseDateString(ends) : null,
      attachmentUrls: FILE_RE.test(new URL(directUrl).pathname) ? [directUrl] : []
    });
  });
  return items;
}

export const navttcAdapter: PortalAdapter = {
  portalIds: ['navttc'],
  parseHtml($, portal) {
    const matched = $('article[data-notice-item]').length > 0;
    return {
      matched,
      items: matched ? parseNavttcListing($, portal) : [],
      stopOnEmpty: matched,
      sanitize: true
    };
  }
};
