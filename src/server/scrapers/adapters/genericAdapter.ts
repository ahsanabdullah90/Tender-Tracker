import type * as cheerio from 'cheerio';
import { safeDecodeURIComponent } from '../../../shared/documentUtils.js';
import type { PortalDefinition } from '../../domain/portalList.js';
import { parseDateString, extractDatesFromText } from '../../domain/dateParser.js';
import {
  RawScrapedItem,
  GENERIC_LINK_LABELS,
  resolvePortalUrl,
  isNonBidEvaluationOrPlanTitle,
  extractRefFromText,
  cleanRowSummary,
  collectRowAttachments
} from '../parserHelpers.js';
import type { PortalAdapter } from './types.js';

/**
 * The text of the card around a link: the nearest ancestor whose text names a "Submission Date" (PSEB
 * cards nest the button in several empty containers), else the nearest container (D7-4).
 */
function cardTextFor($: cheerio.CheerioAPI, aEl: Parameters<cheerio.CheerioAPI>[0]): string {
  let node = $(aEl);
  for (let depth = 0; depth < 10; depth++) {
    node = node.parent();
    if (!node.length) break;
    const text = node.text().replace(/\s+/g, ' ').trim();
    if (text.length > 600) break;
    if (/submission\s+date/i.test(text)) return text;
  }
  return $(aEl).closest('.e-con, tr, article, li, div').text().replace(/\s+/g, ' ').trim();
}

/** "Submission Date: 2026-12-28 Submission Time: 15:00" (Pakistan time) as an ISO instant; a date alone gets the default. */
function parseSubmissionDateTime(text: string): string | null {
  const date = text.match(/submission\s+date\s*:?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{4})/i);
  if (!date) return null;
  const time = text.match(/submission\s+time\s*:?\s*(\d{1,2}:\d{2})(?:\s*([ap])\.?m)?/i);
  const raw = time ? `${date[1]} ${time[1]}${time[2] ? ` ${time[2].toUpperCase()}M` : ''}` : date[1];
  return parseDateString(raw);
}

/**
 * Parses standard HTML tables, Drupal/NinjaTable/GridView listings, and Elementor/WordPress PDF links.
 */
function parseGenericPortalHtml($: cheerio.CheerioAPI, portal: PortalDefinition): RawScrapedItem[] {
  const items: RawScrapedItem[] = [];

  // 4. Standard & Drupal / NinjaTable / GridView rows
  const selector = [
    'table tbody tr',
    'table#ContentPlaceHolder1_GridView1 tr',
    '.tender-row',
    '.notice-item',
    '.view-content .views-row',
    '.procurement-item',
    '.download-item',
    '.tender-item',
    '.tab-pane table tr',
    'article'
  ].join(', ');

  $(selector).each((_, el) => {
    if (
      $(el).closest('select, nav, header, footer, .job-search, .search-form, .filter-bar, .pagination, aside').length >
      0
    )
      return;
    if ($(el).closest('form:not(#aspnetForm):not(#form1)').length > 0) return;
    if ($(el).is('article') && $(el).find('table, tbody tr, .tender-row, .tender-card, .job-post-item').length > 0)
      return;
    if ($(el).is('th') || $(el).closest('thead').length > 0 || $(el).find('th').length > $(el).find('td').length)
      return;

    const rowText = $(el).text().replace(/\s+/g, ' ').trim();
    if (!rowText || rowText.length < 20) return;

    let chosenHref: string | undefined;
    let chosenLinkText = '';
    $(el)
      .find('a[href]')
      .each((__, aEl) => {
        const aText = $(aEl).text().replace(/\s+/g, ' ').trim();
        const aHref = $(aEl).attr('href');
        if (!chosenHref && aHref) chosenHref = aHref;
        if (!chosenLinkText && aText.length > 5 && !GENERIC_LINK_LABELS.test(aText) && !parseDateString(aText)) {
          chosenLinkText = aText;
          if (aHref) chosenHref = aHref;
        }
      });

    if (
      chosenHref &&
      (/\/(category|tag|searchresults?|search|login)(\/|$)/i.test(chosenHref) ||
        /^(all newspapers|newspapers?|canteen|all categories)$/i.test(chosenLinkText))
    ) {
      return;
    }

    const fullUrl = resolvePortalUrl(chosenHref, portal);

    let title = chosenLinkText;
    if (!title) {
      const candidateCells = [
        $(el).find('.views-field-title').first().text(),
        $(el).find('h3, h4').first().text(),
        $(el).find('td:nth-child(2)').first().text(),
        $(el).find('td:nth-child(1)').first().text()
      ];
      for (const c of candidateCells) {
        const cleaned = c.replace(/\s+/g, ' ').trim();
        if (
          cleaned.length > 5 &&
          !/^\d+$/.test(cleaned) &&
          !GENERIC_LINK_LABELS.test(cleaned) &&
          !parseDateString(cleaned)
        ) {
          title = cleaned;
          break;
        }
      }
    }
    if (!title) {
      title = rowText.slice(0, 100);
    }

    if (isNonBidEvaluationOrPlanTitle(title, fullUrl)) return;

    const referenceNo = extractRefFromText(rowText);

    let { publishDate, closingDate } = extractDatesFromText(rowText);
    if (!closingDate) {
      const closingCellText = $(el)
        .find('.views-field-field-tender-closing-date, td:nth-child(4), td:nth-child(3)')
        .first()
        .text()
        .trim();
      closingDate = parseDateString(closingCellText);
    }
    if (!publishDate) {
      const openingCellText = $(el)
        .find('.views-field-field-tender-opening-date, td:nth-child(3), td:nth-child(2)')
        .first()
        .text()
        .trim();
      const candidatePub = parseDateString(openingCellText);
      if (candidatePub && candidatePub !== closingDate) {
        publishDate = candidatePub;
      }
    }

    const attachmentUrls = collectRowAttachments($, el, portal);

    if (title.length > 5) {
      items.push({
        referenceNo,
        title,
        organization: portal.name,
        directUrl: fullUrl,
        publishDate: publishDate || undefined,
        closingDate,
        description: cleanRowSummary(rowText, title, $(el)),
        attachmentUrls
      });
    }
  });

  // 5. Fallback for Elementor / WordPress direct PDF procurement listings (e.g. PSEB TechDestination)
  if (items.length === 0) {
    const seenUrls = new Set<string>();
    $('a[href*="/wp-content/uploads/"][href$=".pdf"], a[href*="/Tender"][href$=".pdf"]').each((_, aEl) => {
      const href = $(aEl).attr('href');
      if (!href) return;
      const fullUrl = resolvePortalUrl(href, portal);
      if (seenUrls.has(fullUrl)) return;

      const fileSlug = safeDecodeURIComponent(fullUrl.split('/').pop() || '')
        .replace(/\.pdf$/i, '')
        .replace(/[-_]+/g, ' ')
        .trim();
      const aText = $(aEl).text().replace(/\s+/g, ' ').trim();
      const title = !aText || GENERIC_LINK_LABELS.test(aText) ? fileSlug : aText;
      if (title.length <= 5) return;
      if (isNonBidEvaluationOrPlanTitle(title, fullUrl)) return;

      seenUrls.add(fullUrl);

      const containerText = cardTextFor($, aEl);
      const submission = parseSubmissionDateTime(containerText);
      const { publishDate, closingDate: textClosing } = extractDatesFromText(containerText);
      const closingDate = submission ?? textClosing;

      items.push({
        referenceNo: extractRefFromText(title),
        title,
        organization: portal.name,
        directUrl: fullUrl,
        publishDate: publishDate || undefined,
        closingDate,
        description: '',
        attachmentUrls: [fullUrl]
      });
    });
  }

  return items;
}

export const genericAdapter: PortalAdapter = {
  portalIds: ['pseb', 'mofept', 'psda', 'giz', 'pid'],
  parseHtml($, portal) {
    return {
      matched: true,
      items: parseGenericPortalHtml($, portal),
      stopOnEmpty: true,
      sanitize: true
    };
  }
};
