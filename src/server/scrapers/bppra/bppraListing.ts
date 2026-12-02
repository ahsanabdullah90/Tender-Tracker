import * as cheerio from 'cheerio';
import { isImageUrl } from '../../../shared/documentUtils.js';
import { PortalDefinition } from '../../domain/portalList.js';
import { extractDatesFromText } from '../../domain/dateParser.js';
import {
  RawScrapedItem,
  ScrapeResult,
  extractRefFromText,
  collectRowAttachments,
  resolvePortalUrl
} from '../parserHelpers.js';
import { detectHtmlAccessBlock } from '../adapters/guards.js';
import type { HtmlParseMatchResult, PortalWithSession } from '../adapters/types.js';

/** Parsing the BPPRA HTML listing (server-rendered or Blazor-captured) into raw scraped items. */

export function dedupKey(item: RawScrapedItem): string {
  return (item.referenceNo || item.directUrl || item.title).toLowerCase().trim();
}

/**
 * Parses BPPRA ePPS multi-row tables (`tr.tender-row-main` + sibling `tr.tender-row-dates`).
 */
export function parseBppraHtml($: cheerio.CheerioAPI, portal: PortalDefinition): HtmlParseMatchResult {
  // 3b. Structured BPPRA ePPS Multi-Row Table (tr.tender-row-main + sibling tr.tender-row-dates)
  if ($('tr.tender-row-main').length === 0) {
    return { matched: false, items: [] };
  }

  const items: RawScrapedItem[] = [];
  $('tr.tender-row-main').each((_, el) => {
    const footerEl = $(el).find('.td-title-footer');
    const hasClosedBadge =
      footerEl.find('[title="Closed"], [title="Cancelled"], [title="Canceled"], [title="Awarded"]').length > 0 ||
      footerEl
        .find('.badge')
        .toArray()
        .some(b => /\b(Closed|Cancelled|Canceled|Awarded)\b/i.test($(b).text()));
    if (hasClosedBadge) return;

    const titleLink = $(el).find('.td-title-link').first();
    const rawTitleBlock = (titleLink.text() || $(el).find('.td-title-cell').first().text()).replace(/\s+/g, ' ').trim();
    if (!rawTitleBlock || rawTitleBlock.length <= 5) return;

    const boldRef = titleLink.find('b').first().text().replace(/\s+/g, ' ').trim();
    const refFromBlock = /^TSE-\d+$/i.test(boldRef) ? boldRef : extractRefFromText(rawTitleBlock);
    let cleanTitle = rawTitleBlock;
    if (refFromBlock) {
      cleanTitle = cleanTitle.replace(refFromBlock, '').trim();
    }
    cleanTitle = cleanTitle.replace(/\s+/g, ' ').trim();
    if (cleanTitle.length <= 5) cleanTitle = rawTitleBlock;

    // Extract agency/department, district location, UNSPSC category, and budget from main row cells
    const agencyText = $(el).find('td:nth-child(3)').text().replace(/\s+/g, ' ').trim();
    const districtMatch = agencyText.match(/District:\s*([A-Za-z0-9\s,&/-]+?)(?=\s*$|\s+Department:)/i);
    const rawDistrict = districtMatch?.[1]?.trim().replace(/[.,;:]+$/, '');
    const location = rawDistrict
      ? /balochistan/i.test(rawDistrict)
        ? rawDistrict
        : `${rawDistrict}, Balochistan`
      : 'Balochistan, Pakistan';
    const unspscText = $(el).find('td:nth-child(4)').text().replace(/\s+/g, ' ').trim();
    const budgetText = ($(el).find('td:nth-child(5)').text() || footerEl.text())
      .replace(/Estimated\s*budget\s*:\s*/i, '')
      .replace(/\bOpen\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();

    const isCorrigendum =
      footerEl.find('[title="Corrigendum"]').length > 0 || /\bCorrigendum\s*\(/i.test(footerEl.text());

    // Extract dates from sibling .tender-row-dates rows belonging to this rowspan group
    let siblingDatesText = '';
    let nextTr = $(el).next('tr');
    let steps = 0;
    while (nextTr.length > 0 && !nextTr.hasClass('tender-row-main') && steps < 3) {
      siblingDatesText +=
        ' ' +
        (nextTr.html() || nextTr.text())
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
      nextTr = nextTr.next('tr');
      steps++;
    }

    const { publishDate, closingDate } = extractDatesFromText(siblingDatesText || $(el).text());

    // Collect document links (.td-doc-link and standard file attachments)
    const attachmentUrls = collectRowAttachments($, el, portal);
    $(el)
      .find('a.td-doc-link[href], .td-doc-links a[href]')
      .each((__, aEl) => {
        const href = $(aEl).attr('href');
        if (href) {
          const absUrl = resolvePortalUrl(href, portal);
          if (!attachmentUrls.includes(absUrl)) attachmentUrls.push(absUrl);
        }
      });

    const titleHref = titleLink.attr('href');
    const tenderDetailUrl =
      titleHref && !titleHref.startsWith('#') && !titleHref.startsWith('javascript:')
        ? resolvePortalUrl(titleHref, portal)
        : null;
    const reportUrl =
      attachmentUrls.find(u => /\/Reports\/.+(?:BiddingDocument|PQNDocument|RFPDocument).*?[?&]id=\d+/i.test(u)) ||
      attachmentUrls.find(u => /\/Reports\/.+[?&]id=\d+/i.test(u));
    const nonImageDoc = attachmentUrls.find(u => !isImageUrl(u));
    const directUrl = tenderDetailUrl || reportUrl || nonImageDoc || portal.tendersUrl;
    const summaryParts = [agencyText, unspscText].filter(Boolean);

    items.push({
      referenceNo: refFromBlock,
      title: cleanTitle,
      organization: agencyText || portal.name,
      location,
      directUrl,
      publishDate: publishDate || undefined,
      closingDate,
      estimatedValue: budgetText || undefined,
      description: summaryParts.join(' | ').slice(0, 350),
      isCorrigendum: isCorrigendum || undefined,
      attachmentUrls
    });
  });

  return { matched: true, items, stopOnEmpty: true, sanitize: false };
}

export function parseBppraPageHtml(html: string, portal: PortalWithSession): ScrapeResult {
  const $ = cheerio.load(html);
  const blocked = detectHtmlAccessBlock($, html, portal);
  if (blocked) return blocked;
  const res = parseBppraHtml($, portal);
  return { items: res.items, hitlRequired: false };
}

export function mergeParsedItems(target: RawScrapedItem[], seen: Set<string>, incoming: RawScrapedItem[]): number {
  let added = 0;
  for (const item of incoming) {
    const k = dedupKey(item);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    target.push(item);
    added++;
  }
  return added;
}
