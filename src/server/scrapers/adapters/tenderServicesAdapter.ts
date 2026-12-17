import type { AnyNode } from 'domhandler';
import * as cheerio from 'cheerio';
import { isCorrigendumLabel, isImageUrl } from '../../../shared/documentUtils.js';
import { formatClosingDate, parseDateString } from '../../domain/dateParser.js';
import { isTenderServicesDetailDiscoveryUrl } from '../../domain/detailDiscovery.js';
import { cleanHtmlText, RawScrapedItem, resolvePortalUrl } from '../parserHelpers.js';
import { detectHtmlAccessBlock } from './guards.js';
import type { AdapterFieldUpdates, PortalAdapter } from './types.js';

const GENERIC_TS_ORG_RX = /^(?:tender\s+services?(?:\s+pakistan)?|government\s*\/\s*procuring\s+agency)$/i;

function extractAgencyFromRow($row: cheerio.Cheerio<AnyNode>): string {
  // 1. Visible company_sub_link
  const visible = cleanHtmlText($row.find('a#company_sub_link, a[id="company_sub_link"]').first().text());
  if (visible && !GENERIC_TS_ORG_RX.test(visible)) {
    return visible;
  }

  // 2. HTML comment wrapping <a id="company_sub_link">...</a>
  const rawHtml = $row.html() || '';
  const commentMatches = rawHtml.match(/<!--([\s\S]*?)-->/g);
  if (commentMatches) {
    for (const comment of commentMatches) {
      const inner = comment.replace(/^<!--|-->$/g, '');
      if (/company_sub_link/i.test(inner)) {
        const $c = cheerio.load(inner);
        const text = cleanHtmlText($c('a#company_sub_link, a').first().text() || $c.text());
        if (text && !GENERIC_TS_ORG_RX.test(text)) {
          return text;
        }
      }
    }
  }

  return 'Government / Procuring Agency';
}

export const tenderServicesAdapter: PortalAdapter = {
  portalIds: ['tender_services'],
  isDetailDiscoveryUrl: (url: string) => isTenderServicesDetailDiscoveryUrl(url, 'tender_services'),

  parseHtml($, portal) {
    const jobLinks = $('a#jobLink, a[id="jobLink"]');
    if (jobLinks.length === 0) {
      return { matched: false, items: [], sanitize: true };
    }

    const items: RawScrapedItem[] = [];
    const seenUrls = new Set<string>();

    jobLinks.each((_, linkEl) => {
      const $link = $(linkEl);
      const href = $link.attr('href');
      if (!href) return;

      const directUrl = resolvePortalUrl(href, portal);
      if (seenUrls.has(directUrl)) return;
      seenUrls.add(directUrl);

      const $row = $link.closest('tr, .tender-row, .job-row, li, div');
      const scopeFont = cleanHtmlText($row.find('font[color="grey"], font[color="gray"], font').first().text());
      const categoryLabel = cleanHtmlText($link.text());
      const title = scopeFont && scopeFont.length >= 6 ? scopeFont : categoryLabel;
      if (!title || title.length < 5) return;

      const organization = extractAgencyFromRow($row);
      const newspaper = cleanHtmlText($row.find('td').eq(1).text());

      let publishDate: string | undefined;
      const dateHref = $row.find('a[href*="calendar-search.php?date="]').first().attr('href');
      if (dateHref) {
        const dateMatch = dateHref.match(/date=(\d{4}-\d{2}-\d{2})/);
        if (dateMatch) publishDate = dateMatch[1];
      }

      // Never store synthetic Ts<id>e aggregator IDs as referenceNo; closingDate stays null until clipping OCR
      items.push({
        referenceNo: undefined,
        title,
        organization,
        directUrl,
        publishDate,
        closingDate: null,
        // The listing is a newspaper-ad index: no deadline or file is public, so say so (D7-13).
        description: [
          categoryLabel && categoryLabel !== title ? `Category: ${categoryLabel}` : '',
          `Newspaper notice${newspaper ? ` (${newspaper})` : ''}: the closing date is in the printed ad, not on this site.`
        ]
          .filter(Boolean)
          .join('. '),
        isCorrigendum: isCorrigendumLabel(title) || undefined
      });
    });

    return { matched: true, items, sanitize: true, stopOnEmpty: true };
  },

  async enrichDetail(ctx) {
    const html = await ctx.fetchHtml(ctx.tender.direct_url);
    if (!html) {
      return { handled: true, checked: false };
    }

    const $ = cheerio.load(html);
    if (detectHtmlAccessBlock($, html, ctx.portal)) {
      return { handled: true, checked: false };
    }
    const details: Record<string, string> = {};
    $('table tr').each((_, tr) => {
      const cells = $(tr).find('th, td');
      if (cells.length >= 2) {
        const key = cleanHtmlText($(cells[0]).text()).replace(/:$/, '').toLowerCase();
        const val = cleanHtmlText($(cells[1]).text());
        if (key && val) {
          details[key] = val;
        }
      }
    });

    // Never accept Ts<id>e as a reference number
    const companyName = details['company name'] || details['organization'] || '';
    const fieldUpdates: AdapterFieldUpdates = {};
    // "Deadline to Apply" is filled only on some notices; read it when present (D7-13).
    const deadline = parseDateString(details['deadline to apply'] || '');
    if (deadline && !ctx.tender.closing_date) {
      fieldUpdates.closing_date = deadline;
      fieldUpdates.closing_date_formatted = formatClosingDate(deadline);
    }
    if (companyName && !GENERIC_TS_ORG_RX.test(companyName) && GENERIC_TS_ORG_RX.test(ctx.tender.organization || '')) {
      fieldUpdates.organization = companyName;
    }

    const detailLines = Object.entries(details)
      .filter(([k, v]) => k !== 'tender id' && !/^Ts\d+e$/i.test(v))
      .map(([k, v]) => `${k}: ${v}`);
    const detailText = detailLines.join('\n').slice(0, 8000);

    // Only download newspaper clipping images when authenticated session cookies exist
    const discoveredUrls: string[] = [];
    const hasSession = Boolean(
      (ctx.portal as { sessionCookies?: string; session_cookies?: string } | undefined)?.sessionCookies ||
      (ctx.portal as { session_cookies?: string } | undefined)?.session_cookies
    );
    if (hasSession) {
      $('img[src], a[href]').each((_, el) => {
        const src = $(el).attr('src') || $(el).attr('href');
        if (!src || /logo|icon|avatar|banner|spinner|badge/i.test(src)) return;
        let abs = src;
        try {
          abs = src.startsWith('http') ? src : new URL(src, ctx.tender.direct_url).toString();
        } catch {
          return;
        }
        if (isImageUrl(abs) && /clipping|upload|tender|advert|notice|paper/i.test(abs)) {
          discoveredUrls.push(abs);
        }
      });
    }

    return {
      handled: true,
      checked: true,
      fieldUpdates: Object.keys(fieldUpdates).length > 0 ? fieldUpdates : undefined,
      detailText: detailText || undefined,
      extractedText: detailText || undefined,
      discoveredUrls: Array.from(new Set(discoveredUrls))
    };
  }
};
