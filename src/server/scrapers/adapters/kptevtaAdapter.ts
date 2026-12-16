import * as cheerio from 'cheerio';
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

const STALE_POST_MS = 365 * 24 * 60 * 60 * 1000;

/** True for a WordPress upload filed under a year before last year (`/wp-content/uploads/2023/05/...`). */
export function isPastYearUpload(url: string, thisYear: number): boolean {
  const m = /\/wp-content\/uploads\/(\d{4})\//i.exec(url);
  return Boolean(m) && Number(m![1]) < thisYear - 1;
}

function isDownloadableUploadHref(href: string): boolean {
  const clean = href.split('#')[0].split('?')[0].toLowerCase();
  return /\.(pdf|docx?|xlsx?|jpe?g|png|webp)$/i.test(clean);
}

/**
 * Converts one WordPress REST API post from KP-TEVTA into a normalized `RawScrapedItem`.
 * Leaves `closingDate` null unless the post body states an explicit submission deadline (`DL-8`).
 */
export function parseKpTevtaWpPost(
  post: KpTevtaWpPost,
  portal: PortalDefinition,
  nowMs: number = Date.now()
): RawScrapedItem | null {
  const title = decodeHtmlText(post.title?.rendered);
  if (!title || title.length <= 5) return null;
  // A post over a year old is a closed tender whose files only waste the download budget (D7-14).
  const postMs = post.date ? Date.parse(post.date) : NaN;
  if (Number.isFinite(postMs) && nowMs - postMs > STALE_POST_MS) return null;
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

  const thisYear = new Date(nowMs).getUTCFullYear();
  const attachmentUrls = orderAttachmentLinks(rawAttachments.filter(u => !isPastYearUpload(u, thisYear)));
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
      const mapped = parseKpTevtaWpPost(post, portal, nowMs);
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
