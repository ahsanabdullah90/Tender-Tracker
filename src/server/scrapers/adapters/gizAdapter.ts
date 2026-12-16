import { cleanHtmlText, RawScrapedItem, resolvePortalUrl } from '../parserHelpers.js';
import type { PortalAdapter } from './types.js';

/** "16.12.2026 um 09:33 Uhr" (German local time) -> ISO instant, or null when it is not a date. */
function parseGizDateTime(text: string | undefined): string | null {
  const m = /(\d{2})\.(\d{2})\.(\d{4})(?:\s+um\s+(\d{1,2}):(\d{2}))?/.exec(text || '');
  if (!m) return null;
  const [, dd, mm, yyyy, hh = '12', min = '00'] = m;
  const asUtc = Date.UTC(Number(yyyy), Number(mm) - 1, Number(dd), Number(hh), Number(min));
  // Europe/Berlin wall clock -> UTC: find the offset (+1 winter, +2 summer) that date has in Berlin.
  const offsetMinutes = berlinOffsetMinutes(asUtc);
  return new Date(asUtc - offsetMinutes * 60_000).toISOString();
}

function berlinOffsetMinutes(utcMs: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Europe/Berlin',
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric'
  }).formatToParts(new Date(utcMs));
  const get = (type: string) => Number(parts.find(p => p.type === type)?.value);
  const wallAsUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
  return Math.round((wallAsUtc - utcMs) / 60_000);
}

/**
 * GIZ e-tender list (`ausschreibungen.giz.de/Satellite/company/welcome.do`, D7-9): one table row per
 * procedure with published date, deadline, title, type + status, buying unit and a project link. Only rows
 * whose status is "Ausschreibung" (open call) are kept; awarded ("Vergebener Auftrag") and prior-information
 * rows are skipped. The list is newest first; a scan reads page one.
 */
export const gizAdapter: PortalAdapter = {
  portalIds: ['giz'],

  parseHtml($, portal) {
    const rows = $('table.csx-new-table tbody tr').filter(
      (_, tr) => $(tr).find('a[href*="projectForwarding.do"]').length > 0
    );
    if (rows.length === 0) return { matched: false, items: [], sanitize: true };

    const items: RawScrapedItem[] = [];
    rows.each((_, tr) => {
      const $tr = $(tr);
      const cells = $tr.children('td');
      const status = cleanHtmlText(
        cells
          .eq(3)
          .html()
          ?.replace(/<br\s*\/?>/gi, ' ') ?? cells.eq(3).text()
      );
      if (!/Ausschreibung/i.test(status) || /vergebener|vorinformation/i.test(status)) return;
      const href = $tr.find('a[href*="projectForwarding.do"]').first().attr('href');
      const pid = /pid=(\d+)/.exec(href || '')?.[1];
      const title = cleanHtmlText(cells.eq(2).text());
      if (!href || !title) return;
      const published = parseGizDateTime(cells.eq(0).find('abbr').attr('title') || cells.eq(0).text());
      const deadline = parseGizDateTime(cells.eq(1).find('abbr').attr('title') || cells.eq(1).text());
      items.push({
        referenceNo: pid ? `GIZ-${pid}` : undefined,
        title,
        organization: cleanHtmlText(cells.eq(4).text()) || 'GIZ',
        directUrl: resolvePortalUrl(href, portal),
        publishDate: published ? published.slice(0, 10) : undefined,
        closingDate: deadline,
        description: `GIZ ${status.replace(/\s+/g, ' ')}`
      });
    });
    return { matched: true, items, sanitize: true, stopOnEmpty: true };
  }
};
