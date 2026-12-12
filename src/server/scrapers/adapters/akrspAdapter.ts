import { asErrorLike, httpStatusError } from '../../../shared/errors.js';
import type { PortalDefinition } from '../../domain/portalList.js';
import { fetchWithDispatcher, sslTolerantDispatcher } from '../../domain/tlsTransport.js';
import { fetchHtmlWithMetadata } from '../htmlFetcher.js';
import type { RawScrapedItem, ScrapeResult } from '../parserHelpers.js';
import { KnownTenderStopEntry, resolvePaginationMaxPages, shouldEarlyStopKnownPage } from '../scraperUtils.js';
import { AkrspWpPost, parseAkrspDetailHtml, parseAkrspWpPost, type AkrspDetailFields } from './akrspParsing.js';
import type { PortalAdapter } from './types.js';

export const AKRSP_WP_API_URL = 'https://akrsp.org.pk/wp-json/wp/v2/tender';
const AKRSP_PER_PAGE = 25;
/** AKRSP deadlines run one to four weeks, so posts older than this are closed and skipped. */
export const AKRSP_MAX_AGE_MS = 120 * 24 * 60 * 60 * 1000;
/** Detail pages opened per scan at most (only tenders whose closing date is still unknown). */
const AKRSP_MAX_DETAIL_FETCHES = 30;

type DetailFetcher = (url: string, timeoutMs: number) => Promise<string>;

const defaultDetailFetcher: DetailFetcher = async (url, timeoutMs) =>
  (await fetchHtmlWithMetadata(url, 0, undefined, false, false, timeoutMs)).html;

async function fetchPostsPage(url: string, timeoutMs: number): Promise<{ posts: AkrspWpPost[]; totalPages: number }> {
  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchWithDispatcher(
        url,
        { method: 'GET', headers: { accept: 'application/json' }, signal: controller.signal },
        sslTolerantDispatcher
      );
      if (!res.ok) throw httpStatusError(`AKRSP WP API HTTP ${res.status}`, res.status);
      const headerTotal = Number(res.headers?.get?.('x-wp-totalpages'));
      const json = await res.json();
      return {
        posts: Array.isArray(json) ? (json as AkrspWpPost[]) : [],
        totalPages: Number.isFinite(headerTotal) && headerTotal >= 1 ? headerTotal : 1
      };
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      const transient =
        /fetch failed|ECONNRESET|ETIMEDOUT|AbortError/i.test(`${err.name} ${err.code || ''} ${err.message}`) ||
        [502, 503, 504].includes(Number(err.statusCode));
      if (attempt === 0 && transient) {
        await new Promise(resolve => setTimeout(resolve, 300));
        continue;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Reads AKRSP tenders from the WordPress REST feed (newest first), skips posts older than 120 days,
 * and opens each new tender's page once for the closing date and location the feed does not carry.
 */
export async function scrapeAkrspPortal(
  portal: PortalDefinition,
  options?: {
    depth?: 'quick' | 'deep';
    knownMap?: Map<string, KnownTenderStopEntry> | null;
    timeoutMs?: number;
    nowMs?: number;
    fetchDetail?: DetailFetcher;
  }
): Promise<ScrapeResult> {
  const depth = options?.depth === 'deep' ? 'deep' : 'quick';
  const maxPages = resolvePaginationMaxPages(portal, depth, 1);
  const timeoutMs = options?.timeoutMs ?? 20000;
  const nowMs = options?.nowMs ?? Date.now();
  const fetchDetail = options?.fetchDetail ?? defaultDetailFetcher;
  const knownMap = options?.knownMap ?? null;

  const items: RawScrapedItem[] = [];
  const seen = new Set<string>();
  let pagesScanned = 0;

  for (let page = 1; page <= maxPages; page++) {
    let result: { posts: AkrspWpPost[]; totalPages: number };
    try {
      result = await fetchPostsPage(`${AKRSP_WP_API_URL}?per_page=${AKRSP_PER_PAGE}&page=${page}`, timeoutMs);
    } catch (err) {
      if (pagesScanned === 0) throw err;
      console.warn(`[AKRSP] Stopping on page ${page} after ${items.length} item(s): ${asErrorLike(err).message}`);
      break;
    }
    pagesScanned++;

    const pageItems: RawScrapedItem[] = [];
    let reachedOld = false;
    for (const post of result.posts) {
      const postMs = post.date ? Date.parse(post.date) : NaN;
      if (Number.isFinite(postMs) && nowMs - postMs > AKRSP_MAX_AGE_MS) {
        reachedOld = true;
        continue;
      }
      const mapped = parseAkrspWpPost(post, portal);
      if (!mapped) continue;
      const key = (mapped.directUrl || mapped.title).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(mapped);
      pageItems.push(mapped);
    }

    if (reachedOld || result.posts.length < AKRSP_PER_PAGE || page >= result.totalPages) break;
    if (shouldEarlyStopKnownPage(pageItems, knownMap)) break;
  }

  await fillDetailFields(items, knownMap, fetchDetail, timeoutMs);
  return { items, hitlRequired: false, pagesScanned };
}

/** Closing date and location: the stored values for known tenders, else one visit to the tender's page. */
async function fillDetailFields(
  items: RawScrapedItem[],
  knownMap: Map<string, KnownTenderStopEntry> | null,
  fetchDetail: DetailFetcher,
  timeoutMs: number
): Promise<void> {
  let fetches = 0;
  for (const item of items) {
    const known = item.directUrl ? knownMap?.get(item.directUrl.toLowerCase()) : undefined;
    if (known?.closing_date) {
      item.closingDate ??= known.closing_date;
      continue;
    }
    if (!item.directUrl || fetches >= AKRSP_MAX_DETAIL_FETCHES) continue;
    fetches++;
    let fields: AkrspDetailFields;
    try {
      fields = parseAkrspDetailHtml(await fetchDetail(item.directUrl, timeoutMs));
    } catch (err) {
      console.warn(`[AKRSP] Detail page failed for ${item.directUrl}: ${asErrorLike(err).message}`);
      continue;
    }
    if (fields.closingDate) item.closingDate = fields.closingDate;
    if (fields.location && !item.location) item.location = fields.location;
  }
}

export const akrspAdapter: PortalAdapter = {
  portalIds: ['akrsp'],
  async scrapeListings(portal, ctx) {
    return scrapeAkrspPortal(portal, {
      depth: ctx.depth,
      knownMap: ctx.getKnownMap(),
      timeoutMs: ctx.degradedMode ? 45000 : 20000
    });
  }
};
