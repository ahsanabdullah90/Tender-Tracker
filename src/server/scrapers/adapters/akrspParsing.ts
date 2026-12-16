import * as cheerio from 'cheerio';
import { extractDatesFromText, parseDateString, resolvePktDateTime } from '../../domain/dateParser.js';
import type { PortalDefinition } from '../../domain/portalList.js';
import {
  extractRefFromText,
  isNonBidEvaluationOrPlanTitle,
  RawScrapedItem,
  resolvePortalUrl
} from '../parserHelpers.js';
import { CLOSED_STATUS_RE, isAuctionOrDisposalTender } from '../scraperUtils.js';

export const AKRSP_ORGANIZATION = 'Aga Khan Rural Support Programme (AKRSP)';

/** One `tender` post from `https://akrsp.org.pk/wp-json/wp/v2/tender`. */
export interface AkrspWpPost {
  id?: number;
  date?: string | null;
  link?: string | null;
  title?: { rendered?: string | null } | null;
  content?: { rendered?: string | null } | null;
}

/** Closing date and location read from a tender's own page (the REST feed does not carry them). */
export interface AkrspDetailFields {
  closingDate: string | null;
  location: string | null;
}

const DOC_EXT_RE = /\.(pdf|docx?|xlsx?|zip|rar)$/i;
const DATE_RE = '(\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{4})';

function decodeHtmlText(raw?: string | null): string {
  if (!raw) return '';
  return cheerio.load(`<span>${raw}</span>`).text().replace(/\s+/g, ' ').trim();
}

/** AKRSP writes dates day first (`17/12/2026`); returns an ISO date or null. */
export function parseAkrspDate(raw: string): string | null {
  const m = raw.trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (!m) return parseDateString(raw);
  const [, d, mo, y] = m;
  const day = Number(d);
  const month = Number(mo);
  if (day < 1 || day > 31 || month < 1 || month > 12) return null;
  // A full instant (the date-only default time), never a bare date: a bare "2026-12-21" is read as UTC
  // midnight, which shows as 05:00 AM PKT and ends the countdown hours early (D7-5).
  return resolvePktDateTime(Number(y), month, day);
}

/**
 * Reads the closing date and location from a tender detail page. The mobile block reads
 * "Location: … Last Date to Apply: dd/mm/yyyy"; the desktop block reads "Closing Date : Position: dd/mm/yyyy".
 */
export function parseAkrspDetailHtml(html: string): AkrspDetailFields {
  const $ = cheerio.load(html);
  $('script, style, noscript').remove();
  const text = $('body').text().replace(/\s+/g, ' ').trim();

  const closingRaw =
    text.match(new RegExp(`Last Date to Apply\\s*:\\s*${DATE_RE}`, 'i'))?.[1] ??
    text.match(new RegExp(`Closing Date\\s*:\\s*(?:Position\\s*:\\s*)?${DATE_RE}`, 'i'))?.[1] ??
    null;
  const location =
    text.match(/Location\s*:\s*((?:(?!Location\s*:).)+?)\s+Last Date to Apply/i)?.[1]?.trim() ||
    text.match(new RegExp(`Location\\s*:\\s*${DATE_RE}\\s+(.+?)\\s+Closing Date`, 'i'))?.[2]?.trim() ||
    null;

  return {
    closingDate: closingRaw ? parseAkrspDate(closingRaw) : null,
    location: location && location.length <= 200 ? location : null
  };
}

/**
 * Converts one AKRSP REST post into a `RawScrapedItem`. The closing date comes only from an explicit
 * deadline line in the body (`DL-8`); the scraper fills it from the detail page when the body has none.
 */
export function parseAkrspWpPost(post: AkrspWpPost, portal: PortalDefinition): RawScrapedItem | null {
  const title = decodeHtmlText(post.title?.rendered);
  if (!title || title.length <= 5) return null;
  if (CLOSED_STATUS_RE.test(title) || isNonBidEvaluationOrPlanTitle(title, post.link || undefined)) return null;
  if (isAuctionOrDisposalTender(title)) return null;

  const directUrl = post.link ? resolvePortalUrl(post.link, portal) : portal.tendersUrl;
  const publishDate = post.date ? (parseDateString(post.date) ?? undefined) : undefined;

  const $c = cheerio.load(post.content?.rendered || '');
  const attachments: string[] = [];
  $c('a[href]').each((_, a) => {
    const href = $c(a).attr('href')?.trim();
    if (!href || /^javascript:/i.test(href)) return;
    if (!DOC_EXT_RE.test(href.split('#')[0].split('?')[0])) return;
    attachments.push(resolvePortalUrl(href, portal));
  });
  const attachmentUrls = Array.from(new Set(attachments))
    .sort((a, b) => Number(!/\.pdf$/i.test(a)) - Number(!/\.pdf$/i.test(b)))
    .slice(0, 6);

  const contentText = $c.root().text().replace(/\s+/g, ' ').trim();
  const deadlineLine = contentText.match(
    /(?:bid\s+submission\s+deadline|last\s+date(?:\s+(?:of|for)\s+submission)?|closing\s+date|submission\s+deadline)[^0-9a-z]{0,10}([^|]{0,60})/i
  )?.[1];
  const explicitClosing = deadlineLine
    ? (extractDatesFromText(deadlineLine, { singleDate: 'closing' }).closingDate ?? null)
    : null;

  return {
    referenceNo: extractRefFromText(`${title} ${contentText}`),
    title,
    organization: AKRSP_ORGANIZATION,
    directUrl,
    publishDate,
    closingDate: explicitClosing,
    description: contentText ? `${title} — ${contentText}`.slice(0, 400) : title,
    attachmentUrls
  };
}
