import * as cheerio from 'cheerio';
import type { AnyNode } from 'domhandler';
import { isImageUrl } from '../../../shared/documentUtils.js';
import { asErrorLike, httpStatusError } from '../../../shared/errors.js';
import { extractDatesFromText, parseDateString } from '../../domain/dateParser.js';
import { isKpTevtaDetailDiscoveryUrl } from '../../domain/detailDiscovery.js';
import type { PortalDefinition } from '../../domain/portalList.js';
import { fetchWithDispatcher, sslTolerantDispatcher } from '../../domain/tlsTransport.js';
import { extractKpLocation } from '../kpApi.js';
import {
  cleanRowSummary,
  collectRowAttachments,
  extractRefFromText,
  isNonBidEvaluationOrPlanTitle,
  RawScrapedItem,
  resolvePortalUrl,
  ScrapeResult
} from '../parserHelpers.js';
import {
  CLOSED_STATUS_RE,
  isAuctionOrDisposalTender,
  KnownTenderStopEntry,
  resolvePaginationMaxPages,
  shouldEarlyStopKnownPage
} from '../scraperUtils.js';
import type { PortalAdapter } from './types.js';

export const KPTEVTA_WP_API_URL = 'https://kptevta.gov.pk/wp-json/wp/v2/posts';
const KPTEVTA_CATEGORIES = '9,37';
const KPTEVTA_PER_PAGE = 20;
const KPTEVTA_QUICK_AGE_MS = 90 * 24 * 60 * 60 * 1000;

export interface KpTevtaWpPost {
  id?: number;
  date?: string | null;
  link?: string | null;
  title?: { rendered?: string | null } | null;
  content?: { rendered?: string | null } | null;
}

function decodeHtmlText(raw?: string | null): string {
  if (!raw) return '';
  return cheerio.load(`<span>${raw}</span>`).text().replace(/\s+/g, ' ').trim();
}

function orderAttachmentLinks(urls: string[]): string[] {
  const unique = Array.from(new Set(urls.filter(Boolean)));
  const score = (u: string): number => {
    const clean = u.split('?')[0].toLowerCase();
    if (/\/tenderdocument\//i.test(clean)) return 0;
    if (/\.pdf$/i.test(clean)) return 1;
    if (/\.(docx?|xlsx?)$/i.test(clean)) return 2;
    if (/\/tenderads\//i.test(clean)) return 3;
    if (isImageUrl(clean)) return 4;
    return 5;
  };
  return unique.sort((a, b) => score(a) - score(b)).slice(0, 5);
}

/**
 * Normalizes duplicate path slashes (e.g. `sef.org.pk/public/files//178.pdf`) while
 * preserving the `https://` protocol separator.
 */
export function normalizeAttachmentSlashes(url: string): string {
  return url.replace(/([^:]\/)\/+/g, '$1');
}

function isDownloadableUploadHref(href: string): boolean {
  const clean = href.split('#')[0].split('?')[0].toLowerCase();
  return /\.(pdf|docx?|xlsx?|jpe?g|png|webp)$/i.test(clean);
}

/**
 * Extracts KPITB SSR tenders (`ul.career-list.tender > li`) with explicit publish and
 * submission timestamps plus `/TenderDocument/` & `/TenderAds/` PDF links.
 */
export const kpitbAdapter: PortalAdapter = {
  portalIds: ['kpitb'],
  parseHtml($, portal) {
    const listItems = $('ul.career-list.tender > li');
    if (listItems.length === 0) {
      return { matched: false, items: [] };
    }

    const items: RawScrapedItem[] = [];
    listItems.each((_, el) => {
      const card = $(el);
      const title = (card.find('.heading h4').first().text() || card.find('h4').first().text())
        .replace(/\s+/g, ' ')
        .trim();
      if (title.length <= 5) return;

      const rowText = card.text().replace(/\s+/g, ' ').trim();
      const rawUrls: string[] = [];
      card.find('a[href]').each((__, a) => {
        const href = $(a).attr('href')?.trim();
        if (!href || href === '#' || /^javascript:/i.test(href)) return;
        rawUrls.push(resolvePortalUrl(href, portal));
      });
      const attachmentUrls = orderAttachmentLinks(rawUrls);
      const directUrl = attachmentUrls[0] || portal.tendersUrl;

      if (isNonBidEvaluationOrPlanTitle(title, directUrl) || isAuctionOrDisposalTender(title)) {
        return;
      }

      let publishDate: string | undefined;
      let closingDate: string | null = null;
      card.find('div').each((__, div) => {
        const divEl = $(div);
        if (divEl.hasClass('heading')) return;
        const label = divEl.children('p').first().text().replace(/\s+/g, ' ').trim();
        const value = divEl.children('h4').first().text().replace(/\s+/g, ' ').trim();
        if (!label || !value) return;
        if (/published\s*date/i.test(label)) {
          publishDate = parseDateString(value) ?? publishDate;
        } else if (/bid\s*submission|closing\s*date|submission\s*date/i.test(label)) {
          closingDate = parseDateString(value) || closingDate;
        }
      });

      if (!publishDate && !closingDate) {
        const fallback = extractDatesFromText(rowText);
        publishDate = fallback.publishDate ?? undefined;
        closingDate = fallback.closingDate;
      }

      items.push({
        referenceNo: extractRefFromText(rowText),
        title,
        organization: 'Khyber Pakhtunkhwa Information Technology Board (KPITB)',
        location: 'Peshawar, Khyber Pakhtunkhwa',
        directUrl,
        publishDate,
        closingDate,
        description: cleanRowSummary(rowText, title, card),
        attachmentUrls
      });
    });

    return { matched: true, items, stopOnEmpty: true, sanitize: true };
  }
};

/**
 * Converts one WordPress REST API post from KP-TEVTA into a normalized `RawScrapedItem`.
 * Leaves `closingDate` null unless the post body states an explicit submission deadline (`DL-8`).
 */
export function parseKpTevtaWpPost(post: KpTevtaWpPost, portal: PortalDefinition): RawScrapedItem | null {
  const title = decodeHtmlText(post.title?.rendered);
  if (!title || title.length <= 5) return null;
  if (CLOSED_STATUS_RE.test(title) || isNonBidEvaluationOrPlanTitle(title, post.link || undefined)) {
    return null;
  }
  if (isAuctionOrDisposalTender(title)) return null;

  const directUrl = post.link ? resolvePortalUrl(post.link, portal) : portal.tendersUrl;
  const publishDate = post.date ? (parseDateString(post.date) ?? undefined) : undefined;

  const contentHtml = post.content?.rendered || '';
  const $c = cheerio.load(contentHtml);
  const rawAttachments: string[] = [];

  $c('a[href]').each((_, a) => {
    const href = $c(a).attr('href')?.trim();
    if (!href || /^javascript:/i.test(href) || !isDownloadableUploadHref(href)) return;
    rawAttachments.push(resolvePortalUrl(href, portal));
  });
  $c('img[src]').each((_, img) => {
    const src = $c(img).attr('src')?.trim();
    if (!src || src.startsWith('data:') || !/\/wp-content\/uploads\//i.test(src)) return;
    rawAttachments.push(resolvePortalUrl(src, portal));
  });

  const attachmentUrls = orderAttachmentLinks(rawAttachments);
  const contentText = $c.root().text().replace(/\s+/g, ' ').trim();
  const explicitClosing = /(?:closing|submission|deadline|last\s+date|due\s+date|opening)/i.test(contentText)
    ? extractDatesFromText(contentText).closingDate
    : null;

  return {
    referenceNo: extractRefFromText(`${title} ${contentText}`),
    title,
    organization: 'KP Technical Education & Vocational Training Authority (KP-TEVTA)',
    location: extractKpLocation(title, contentText),
    directUrl,
    publishDate,
    closingDate: explicitClosing,
    description: contentText ? `${title} — ${contentText}`.slice(0, 400) : title,
    attachmentUrls
  };
}

/**
 * Fetches paginated KP-TEVTA posts from the WordPress REST v2 API (`categories=9,37`),
 * honoring `X-WP-TotalPages`, quick-scan 90-day age cutoff, and known-page early stopping.
 */
export async function scrapeKpTevtaPortal(
  portal: PortalDefinition,
  options?: {
    depth?: 'quick' | 'deep';
    knownMap?: Map<string, KnownTenderStopEntry> | null;
    timeoutMs?: number;
    nowMs?: number;
  }
): Promise<ScrapeResult> {
  const depth = options?.depth === 'deep' ? 'deep' : 'quick';
  const maxPages = resolvePaginationMaxPages(portal, depth, 2);
  const timeoutMs = options?.timeoutMs ?? 20000;
  const nowMs = options?.nowMs ?? Date.now();

  const allItems: RawScrapedItem[] = [];
  const seenUrls = new Set<string>();
  let pagesScanned = 0;

  for (let page = 1; page <= maxPages; page++) {
    const url = `${KPTEVTA_WP_API_URL}?categories=${KPTEVTA_CATEGORIES}&per_page=${KPTEVTA_PER_PAGE}&page=${page}`;
    let posts: KpTevtaWpPost[] = [];
    let totalPages = page;
    let stopPagination = false;

    for (let attempt = 0; attempt < 2; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetchWithDispatcher(
          url,
          { method: 'GET', headers: { accept: 'application/json' }, signal: controller.signal },
          sslTolerantDispatcher
        );
        if (res.status === 400 && pagesScanned > 0) {
          stopPagination = true;
          break;
        }
        if (!res.ok) throw httpStatusError(`KP-TEVTA WP API HTTP ${res.status} on page ${page}`, res.status);
        const headerTotal = Number(res.headers?.get?.('x-wp-totalpages'));
        if (Number.isFinite(headerTotal) && headerTotal >= 1) totalPages = headerTotal;
        const json = await res.json();
        posts = Array.isArray(json) ? (json as KpTevtaWpPost[]) : [];
        break;
      } catch (errCaught) {
        const err = asErrorLike(errCaught);
        const isTransient =
          /fetch failed|ECONNRESET|ETIMEDOUT|AbortError/i.test(`${err.name} ${err.code || ''} ${err.message}`) ||
          err.statusCode === 502 ||
          err.statusCode === 503 ||
          err.statusCode === 504;
        if (attempt === 0 && isTransient) {
          await new Promise(resolve => setTimeout(resolve, 300));
          continue;
        }
        if (pagesScanned > 0) {
          console.warn(
            `[KP-TEVTA] Stopping pagination on page ${page} after ${allItems.length} item(s): ${err.message}`
          );
          stopPagination = true;
          break;
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    }
    if (stopPagination) break;

    pagesScanned++;
    if (posts.length === 0) break;

    const pageItems: RawScrapedItem[] = [];
    let datedPosts = 0;
    let olderThanQuickCutoff = 0;

    for (const post of posts) {
      const postMs = post.date ? Date.parse(post.date) : NaN;
      if (Number.isFinite(postMs)) {
        datedPosts++;
        if (nowMs - postMs > KPTEVTA_QUICK_AGE_MS) {
          olderThanQuickCutoff++;
        }
      }
      const mapped = parseKpTevtaWpPost(post, portal);
      if (!mapped) continue;
      const key = (mapped.directUrl || mapped.title).toLowerCase();
      if (seenUrls.has(key)) continue;
      seenUrls.add(key);
      allItems.push(mapped);
      pageItems.push(mapped);
    }

    if (depth === 'quick' && datedPosts > 0 && olderThanQuickCutoff === datedPosts) {
      break;
    }
    if (page >= 2 && shouldEarlyStopKnownPage(pageItems, options?.knownMap)) {
      break;
    }
    if (page >= totalPages || posts.length < KPTEVTA_PER_PAGE) {
      break;
    }
  }

  return {
    items: allItems,
    hitlRequired: false,
    pagesScanned
  };
}

export const kptevtaAdapter: PortalAdapter = {
  portalIds: ['kptevta'],
  isDetailDiscoveryUrl: url => isKpTevtaDetailDiscoveryUrl(url, 'kptevta'),
  async scrapeListings(portal, ctx) {
    return scrapeKpTevtaPortal(portal, {
      depth: ctx.depth,
      knownMap: ctx.getKnownMap(),
      timeoutMs: ctx.degradedMode ? 45000 : 20000
    });
  },
  parseHtml($, portal) {
    if (portal.id !== 'kptevta' && $('a[href*="kptevta.gov.pk"], link[href*="kptevta.gov.pk"]').length === 0) {
      return { matched: false, items: [] };
    }
    const articles = $('article.post');
    if (articles.length === 0) {
      return { matched: false, items: [] };
    }

    const items: RawScrapedItem[] = [];
    articles.each((_, el) => {
      const post = $(el);
      const titleLink = post.find('h2 a, .entry-title a, a[rel="bookmark"]').first();
      const title = (titleLink.text() || post.find('h2, .entry-title').first().text()).replace(/\s+/g, ' ').trim();
      if (title.length <= 5) return;

      const directUrl = resolvePortalUrl(titleLink.attr('href'), portal);
      if (isNonBidEvaluationOrPlanTitle(title, directUrl) || isAuctionOrDisposalTender(title)) return;

      const rowText = post.text().replace(/\s+/g, ' ').trim();
      const dateRaw =
        post.find('time.entry-date, time.published, time').first().attr('datetime') ||
        post.find('time.entry-date, time.published, time, .posted-on').first().text();
      const publishDate = parseDateString(dateRaw || '') ?? extractDatesFromText(rowText).publishDate ?? undefined;
      const attachmentUrls = collectRowAttachments($, el, portal);

      items.push({
        referenceNo: extractRefFromText(`${title} ${rowText}`),
        title,
        organization: 'KP Technical Education & Vocational Training Authority (KP-TEVTA)',
        location: extractKpLocation(title, rowText),
        directUrl,
        publishDate,
        closingDate: null,
        description: cleanRowSummary(rowText, title, post),
        attachmentUrls
      });
    });

    return { matched: true, items, stopOnEmpty: true, sanitize: true };
  }
};

/**
 * Extracts STEVTA ASP.NET `.card` tenders with publish-only `.date-month` headers (`DL-8`)
 * and direct `Downloads/*.pdf` notice attachments for document deadline resolution.
 */
export const stevtaAdapter: PortalAdapter = {
  portalIds: ['stevta'],
  parseHtml($, portal) {
    const cards = $('.card').filter(
      (_, el) => $(el).find('.date-month').length > 0 && $(el).find('.excerpt').length > 0
    );
    if (cards.length === 0) {
      return { matched: false, items: [] };
    }

    const items: RawScrapedItem[] = [];
    cards.each((_, el) => {
      const card = $(el);
      const label = card.find('h4.title, h4').first().text().replace(/\s+/g, ' ').trim();
      const excerpt = card.find('.excerpt').first().text().replace(/\s+/g, ' ').trim();
      const title = excerpt.length > 5 ? excerpt : label;
      if (title.length <= 5) return;

      const pdfRawHref =
        card.find('a.read-more[href]').first().attr('href') ||
        card.find('a[href*=".pdf"]').first().attr('href') ||
        undefined;
      const directUrl = pdfRawHref ? resolvePortalUrl(pdfRawHref, portal) : portal.tendersUrl;

      if (isNonBidEvaluationOrPlanTitle(title, directUrl) || isAuctionOrDisposalTender(title)) return;

      const dateText = card.find('.date-month').first().text().replace(/\s+/g, ' ').trim();
      const publishDate = parseDateString(dateText) ?? undefined;

      const attachments = orderAttachmentLinks([
        ...(pdfRawHref ? [resolvePortalUrl(pdfRawHref, portal)] : []),
        ...collectRowAttachments($, el, portal)
      ]);
      const rowText = card.text().replace(/\s+/g, ' ').trim();

      items.push({
        referenceNo: extractRefFromText(rowText),
        title,
        organization: 'Sindh Technical Education & Vocational Training Authority (STEVTA)',
        location: 'Sindh, Pakistan',
        directUrl,
        publishDate,
        closingDate: null,
        description: label && label !== title ? `${label} — ${title}` : cleanRowSummary(rowText, title, card),
        attachmentUrls: attachments
      });
    });

    return { matched: true, items, stopOnEmpty: true, sanitize: true };
  }
};

function hasPopulatedAwardLink($: cheerio.CheerioAPI, cell: cheerio.Cheerio<AnyNode>): boolean {
  let populated = false;
  cell.find('a[href]').each((_, a) => {
    const href = ($(a).attr('href') || '').trim();
    if (href && href !== '#' && !/^javascript:/i.test(href)) {
      populated = true;
    }
  });
  return populated;
}

/**
 * Extracts open Sindh Education Foundation (SEF) DataTables tenders (`table#example tbody tr`),
 * skipping rows that already carry a Bid Report, Contract Report, or Contract award link.
 */
export const sefAdapter: PortalAdapter = {
  portalIds: ['sef'],
  parseHtml($, portal) {
    const rows = $('table#example tbody tr');
    if (rows.length === 0) {
      return { matched: false, items: [] };
    }
    const headerText = $('table#example thead th')
      .map((_, th) => $(th).text().replace(/\s+/g, ' ').trim())
      .get()
      .join(' | ');
    if (portal.id !== 'sef' && !(/tender\s*opening\s*date/i.test(headerText) && /bid\s*document/i.test(headerText))) {
      return { matched: false, items: [] };
    }

    const items: RawScrapedItem[] = [];
    rows.each((_, el) => {
      const cells = $(el).find('td');
      if (cells.length < 4) return;

      // Columns 5..7 are Bid Report, Contract Report, Contract: skip evaluated/awarded rows.
      if (
        hasPopulatedAwardLink($, cells.eq(4)) ||
        hasPopulatedAwardLink($, cells.eq(5)) ||
        hasPopulatedAwardLink($, cells.eq(6))
      ) {
        return;
      }

      const title = cells.eq(1).text().replace(/\s+/g, ' ').trim();
      if (title.length <= 5) return;

      const rawDocLinks: string[] = [];
      cells
        .eq(3)
        .find('a[href]')
        .each((__, a) => {
          const href = ($(a).attr('href') || '').trim();
          if (!href || href === '#' || /^javascript:/i.test(href)) return;
          rawDocLinks.push(normalizeAttachmentSlashes(resolvePortalUrl(href, portal)));
        });
      const attachmentUrls = orderAttachmentLinks(rawDocLinks);
      const directUrl = attachmentUrls[0] || portal.tendersUrl;

      if (isNonBidEvaluationOrPlanTitle(title, directUrl) || isAuctionOrDisposalTender(title)) return;

      const openingRaw = cells.eq(2).text().replace(/\s+/g, ' ').trim();
      const closingDate = parseDateString(openingRaw);
      const rowText = $(el).text().replace(/\s+/g, ' ').trim();

      items.push({
        referenceNo: extractRefFromText(title),
        title,
        organization: 'Sindh Education Foundation (SEF)',
        location: 'Sindh, Pakistan',
        directUrl,
        closingDate,
        description: cleanRowSummary(rowText, title, $(el)),
        attachmentUrls
      });
    });

    return { matched: true, items, stopOnEmpty: true, sanitize: true };
  }
};
