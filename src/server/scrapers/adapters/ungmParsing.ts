import * as cheerio from 'cheerio';
import { isPlausibleTenderYear, parseDateString } from '../../domain/dateParser.js';
import { MONTH_NAMES } from '../../domain/dateTimeResolvers.js';
import type { PortalDefinition } from '../../domain/portalList.js';
import {
  extractRefFromText,
  isNonBidEvaluationOrPlanTitle,
  resolvePortalUrl,
  type RawScrapedItem
} from '../parserHelpers.js';
import { CLOSED_STATUS_RE } from '../scraperUtils.js';

export const DEFAULT_UNGM_PAKISTAN_COUNTRY_ID = '2447';

const NON_FIRM_OR_INFO_TYPE_RE =
  /individual\s+consultant|contract\s+award|request\s+for\s+information|general\s+procurement\s+notice/i;
const BOILERPLATE_DOC_RE =
  /supplier\s+user\s+guide|vendor\s+user\s+guide|bidders?\s+(?:user\s+)?guide|bidders?[\s_]+instructions|gu[ií]a\s+del\s+usuario|guide\s+de\s+l['’]utilisateur|e-?sourcing[^.\n]*guide/i;

const UNGM_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** Formats a Date in UTC as `DD-MMM-YYYY` (e.g. `15-Dec-2026`) for UNGM's `DeadlineFrom` filter. */
export function formatUngmDateFilter(date: Date = new Date()): string {
  const day = String(date.getUTCDate()).padStart(2, '0');
  const month = UNGM_MONTHS[date.getUTCMonth()];
  const year = date.getUTCFullYear();
  return `${day}-${month}-${year}`;
}

function cleanCellText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Reads Pakistan's numeric `<option>` value from `/Public/Notice` HTML, falling back to `2447`. */
export function extractUngmPakistanCountryId(html: string): string {
  const match =
    html.match(/<option[^>]*value="(\d+)"[^>]*>\s*Pakistan\s*</i) || html.match(/value="(\d+)"[^>]*>\s*Pakistan\s*</i);
  return match?.[1] || DEFAULT_UNGM_PAKISTAN_COUNTRY_ID;
}

/** Extracts the ASP.NET anti-forgery token from `/Public/Notice` HTML. */
export function extractUngmVerificationToken(html: string): string | null {
  const match =
    html.match(/name="__RequestVerificationToken"[^>]*value="([^"]+)"/i) ||
    html.match(/value="([^"]+)"[^>]*name="__RequestVerificationToken"/i);
  return match?.[1] || null;
}

/** Extracts the numeric UNGM notice ID from `/Public/Notice/<id>`. */
export function extractUngmNoticeId(url?: string | null): string | null {
  if (!url) return null;
  const match = url.match(/\/Public\/Notice\/(\d+)/i);
  return match?.[1] || null;
}

/**
 * Parses UNGM deadline strings such as `16-Dec-2026 08:00 (GMT 1.00)` or `16-Dec-2026`.
 * Converts `(GMT ±H.MM)` offsets to exact UTC ISO timestamps; falls back to `parseDateString`
 * when no GMT offset is present.
 */
export function parseUngmDeadline(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  const cleaned = cleanCellText(raw);
  const gmtMatch = cleaned.match(
    /(\d{1,2})[-/\s]+([A-Za-z]{3,9})[-/\s]+(\d{4})(?:\s+(\d{1,2}):(\d{2}))?(?:\s*\(GMT\s*([+-]?\d+(?:\.\d+)?)\))?/i
  );
  if (!gmtMatch) {
    return parseDateString(cleaned);
  }

  const day = parseInt(gmtMatch[1], 10);
  const month = MONTH_NAMES[gmtMatch[2].toLowerCase()];
  const year = parseInt(gmtMatch[3], 10);
  if (!month || !isPlausibleTenderYear(year)) return null;

  if (gmtMatch[6] === undefined) {
    const datePart = gmtMatch[4]
      ? `${gmtMatch[1]}-${gmtMatch[2]}-${gmtMatch[3]} ${gmtMatch[4]}:${gmtMatch[5]}`
      : `${gmtMatch[1]}-${gmtMatch[2]}-${gmtMatch[3]}`;
    return parseDateString(datePart);
  }

  const hour = gmtMatch[4] ? parseInt(gmtMatch[4], 10) : 14;
  const minute = gmtMatch[5] ? parseInt(gmtMatch[5], 10) : 0;
  if (hour > 23 || minute > 59) return null;

  const utcProbe = new Date(Date.UTC(year, month - 1, day));
  if (utcProbe.getUTCFullYear() !== year || utcProbe.getUTCMonth() !== month - 1 || utcProbe.getUTCDate() !== day) {
    return null;
  }

  const offsetHours = parseFloat(gmtMatch[6]);
  if (!Number.isFinite(offsetHours) || Math.abs(offsetHours) > 14) return null;
  const offsetMinutes = Math.round(offsetHours * 60);
  const utcMs = Date.UTC(year, month - 1, day, hour, minute) - offsetMinutes * 60_000;
  return new Date(utcMs).toISOString();
}

/** Returns false for individual consultant calls, contract awards, RFIs, GPNs, and non-bid titles. */
export function isUngmFirmNotice(noticeType: string, title: string): boolean {
  if (isNonBidEvaluationOrPlanTitle(title)) return false;
  if (NON_FIRM_OR_INFO_TYPE_RE.test(noticeType)) return false;
  return true;
}

/** Returns true for generic multi-language e-Sourcing platform user guides attached by UN agencies. */
export function isUngmBoilerplateDocument(label: string): boolean {
  return BOILERPLATE_DOC_RE.test(label);
}

function extractRowTitle($: cheerio.CheerioAPI, el: ReturnType<cheerio.CheerioAPI>): string {
  const ungmTitle = cleanCellText(el.find('.ungm-title').first().text());
  if (ungmTitle) return ungmTitle;

  const resultTitleEl = el.find('.resultTitle').first();
  if (resultTitleEl.length > 0) {
    const cloned = resultTitleEl.clone();
    cloned.find('a[title*="new window"], .open-in-new-window').remove();
    const cleaned = cleanCellText(cloned.text())
      .replace(/\s*Open in a new window$/i, '')
      .trim();
    if (cleaned) return cleaned;
  }

  const links = el.find('a[href*="/Public/Notice/"]');
  for (let i = 0; i < links.length; i++) {
    const text = cleanCellText($(links[i]).text());
    if (text && !/^open in a new window$/i.test(text)) {
      return text.replace(/\s*Open in a new window$/i, '').trim();
    }
  }
  return '';
}

/**
 * Parses UNGM notice rows from `/Public/Notice/Search` (8-cell layout) or legacy 6-cell HTML.
 * Deadlines are read exclusively from the deadline cell so dates inside titles cannot hijack them.
 */
export function parseUngmSearchRows(
  $: cheerio.CheerioAPI,
  portal: PortalDefinition,
  options?: { skipUndp?: boolean }
): RawScrapedItem[] {
  const rows = $('.tableRow.dataRow, .ungm-list-item, div[data-noticeid]');
  const items: RawScrapedItem[] = [];

  rows.each((_, node) => {
    const el = $(node);
    const title = extractRowTitle($, el);
    if (!title || title.length <= 5) return;

    const cells = el.find('.tableCell');
    const isModernLayout = cells.length >= 7;

    const noticeType = isModernLayout
      ? cleanCellText($(cells[5]).text())
      : cells.length >= 5
        ? cleanCellText($(cells[4]).text())
        : '';
    if (!isUngmFirmNotice(noticeType, title)) return;

    const rowText = cleanCellText(el.text());
    if (CLOSED_STATUS_RE.test(rowText)) return;

    const agency =
      cleanCellText(el.find('.resultAgency').first().text()) ||
      (isModernLayout ? cleanCellText($(cells[4]).text()) : cells.length >= 4 ? cleanCellText($(cells[3]).text()) : '');
    if (options?.skipUndp && /^undp$/i.test(agency)) return;

    const deadlineRaw =
      cleanCellText(el.find('.deadline').first().text()) ||
      (isModernLayout ? cleanCellText($(cells[2]).text()) : cells.length >= 2 ? cleanCellText($(cells[1]).text()) : '');
    const closingDate = parseUngmDeadline(deadlineRaw);

    const publishRaw = isModernLayout
      ? cleanCellText($(cells[3]).text())
      : cells.length >= 3
        ? cleanCellText($(cells[2]).text())
        : '';
    const publishDate = parseDateString(publishRaw) || undefined;

    const refCell = isModernLayout
      ? cleanCellText($(cells[6]).text())
      : cells.length >= 6
        ? cleanCellText($(cells[5]).text())
        : '';
    const referenceNo =
      (refCell && refCell.length >= 3 && refCell.length <= 60 ? refCell : undefined) || extractRefFromText(rowText);

    const countryCell = cells.length >= 8 ? cleanCellText($(cells[7]).text()) : '';
    const location = countryCell || (options?.skipUndp ? 'Pakistan' : undefined);

    const noticeId = el.attr('data-noticeid');
    const href = noticeId ? `/Public/Notice/${noticeId}` : el.find('a[href*="/Public/Notice/"]').first().attr('href');
    const directUrl = resolvePortalUrl(href, portal);

    const descParts = [noticeType, agency, location, title].filter(Boolean);
    items.push({
      referenceNo,
      title,
      organization: agency && agency.length >= 2 && agency.length <= 60 ? `${agency} (${portal.name})` : portal.name,
      directUrl,
      publishDate,
      closingDate,
      location,
      description: descParts.join(' • ').slice(0, 400),
      attachmentUrls: []
    });
  });

  return items;
}

/** Extracts clean scope text and non-boilerplate document URLs from a UNGM notice detail page. */
export function parseUngmDetailHtml(
  html: string,
  portal: PortalDefinition
): { description: string; extractedText: string; attachmentUrls: string[] } {
  const $ = cheerio.load(html);

  const attachmentUrls: string[] = [];
  const seenUrls = new Set<string>();
  // Also the other download routes UNGM uses (/Public/Notice/Download..., /Public/Document/...) and Office files (D7-15).
  $(
    'a[href*="/Public/Notice/Download"], a[href*="/Public/Document/"], a[href$=".pdf"], a[href$=".docx"], a[href$=".doc"], a[href$=".xlsx"]'
  ).each((_, aEl) => {
    const href = $(aEl).attr('href');
    if (!href || href.startsWith('javascript')) return;
    const label = cleanCellText($(aEl).text());
    if (label && isUngmBoilerplateDocument(label)) return;
    const resolved = resolvePortalUrl(href, portal);
    if (resolved && !seenUrls.has(resolved)) {
      seenUrls.add(resolved);
      attachmentUrls.push(resolved);
    }
  });

  $('script, style, nav, header, footer').remove();
  const rawScope =
    cleanCellText($('#noticeDetail, .ungm-list-item, .tab-content, main').text()) || cleanCellText($('body').text());
  const extractedText = rawScope.slice(0, 20_000);
  const description = rawScope.slice(0, 400);

  return { description, extractedText, attachmentUrls };
}
