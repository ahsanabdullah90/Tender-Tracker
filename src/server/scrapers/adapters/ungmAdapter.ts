import * as cheerio from 'cheerio';
import { Agent, fetch as ufetch } from 'undici';
import type { ScanDepth } from '../../../shared/types.js';
import { asErrorLike, httpStatusError } from '../../../shared/errors.js';
import { isUngmDetailDiscoveryUrl } from '../../domain/detailDiscovery.js';
import type { PortalDefinition } from '../../domain/portalList.js';
import { PASSIVE_SLOW_HTML_MS, reportNetworkOutcome } from '../../services/networkMonitor.js';
import type { RawScrapedItem, ScrapeResult } from '../parserHelpers.js';
import {
  isTransientFetchError,
  resolvePaginationMaxPages,
  shouldEarlyStopKnownPage,
  withRetry,
  type KnownTenderStopEntry
} from '../scraperUtils.js';
import type { AdapterFieldUpdates, DetailEnrichmentResult, PortalAdapter } from './types.js';
import {
  extractUngmNoticeId,
  extractUngmPakistanCountryId,
  extractUngmVerificationToken,
  parseUngmDetailHtml,
  parseUngmSearchRows
} from './ungmParsing.js';

const UNGM_BASE = 'https://www.ungm.org';
const UNGM_NOTICE_URL = `${UNGM_BASE}/Public/Notice`;
const UNGM_SEARCH_URL = `${UNGM_BASE}/Public/Notice/Search`;
export const UNGM_PAGE_SIZE = 15;
const UNGM_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface UngmSession {
  cookies: string;
  token: string;
  pakistanCountryId: string;
}

function createUngmDispatcher(): Agent {
  return new Agent({ connect: { timeout: 25_000 } });
}

async function fetchUngmText(
  dispatcher: Agent,
  url: string,
  init: Parameters<typeof ufetch>[1],
  timeoutMs: number
): Promise<{ status: number; text: string; setCookies: string[] }> {
  const startedAt = Date.now();
  const res = await ufetch(url, {
    ...init,
    dispatcher,
    signal: AbortSignal.timeout(timeoutMs)
  });

  if (!res.ok) {
    throw httpStatusError(`UNGM HTTP ${res.status}`, res.status);
  }

  reportNetworkOutcome('www.ungm.org', true, {
    durationMs: Date.now() - startedAt,
    slowThresholdMs: PASSIVE_SLOW_HTML_MS
  });

  const text = await res.text();
  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  return { status: res.status, text, setCookies };
}

async function bootstrapUngmSession(dispatcher: Agent, timeoutMs: number): Promise<UngmSession> {
  const res = await withRetry(
    () =>
      fetchUngmText(
        dispatcher,
        UNGM_NOTICE_URL,
        {
          method: 'GET',
          headers: {
            'User-Agent': UNGM_UA,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
          }
        },
        timeoutMs
      ),
    { maxRetries: 2, isTransient: isTransientFetchError, delayMs: attempt => 400 * attempt }
  );

  const cookies = res.setCookies
    .map(c => c.split(';')[0])
    .filter(Boolean)
    .join('; ');
  const token = extractUngmVerificationToken(res.text) || '';
  const pakistanCountryId = extractUngmPakistanCountryId(res.text);
  return { cookies, token, pakistanCountryId };
}

async function fetchUngmSearchPage(
  dispatcher: Agent,
  session: UngmSession,
  pageIndex: number,
  timeoutMs: number
): Promise<string> {
  const payload = {
    PageIndex: pageIndex,
    PageSize: UNGM_PAGE_SIZE,
    Title: '',
    Description: '',
    Reference: '',
    PublishedFrom: '',
    PublishedTo: '',
    DeadlineFrom: '',
    DeadlineTo: '',
    Countries: [session.pakistanCountryId],
    Agencies: [],
    UNSPSCs: [],
    NoticeTypes: [],
    SortField: 'DatePublished',
    SortAscending: false,
    isPicker: false,
    NoticeTASStatus: [],
    IsSustainable: false,
    NoticeDisplayType: null,
    NoticeSearchTotalLabelId: 'noticeSearchTotal',
    TypeOfCompetitions: []
  };

  const res = await withRetry(
    () =>
      fetchUngmText(
        dispatcher,
        UNGM_SEARCH_URL,
        {
          method: 'POST',
          headers: {
            'User-Agent': UNGM_UA,
            'Content-Type': 'application/json; charset=UTF-8',
            Accept: '*/*',
            'X-Requested-With': 'XMLHttpRequest',
            Origin: UNGM_BASE,
            Referer: UNGM_NOTICE_URL,
            ...(session.cookies ? { Cookie: session.cookies } : {}),
            ...(session.token
              ? { RequestVerificationToken: session.token, __RequestVerificationToken: session.token }
              : {})
          },
          body: JSON.stringify(payload)
        },
        timeoutMs
      ),
    { maxRetries: 2, isTransient: isTransientFetchError, delayMs: attempt => 400 * attempt }
  );

  return res.text;
}

/**
 * Scrapes active Pakistan UNGM procurement notices via `POST /Public/Notice/Search`,
 * skipping UNDP (covered by `undpAdapter`) and non-firm calls.
 */
export async function scrapeUngmPortal(
  portal: PortalDefinition,
  options?: {
    depth?: ScanDepth;
    knownMap?: Map<string, KnownTenderStopEntry> | null;
    timeoutMs?: number;
  }
): Promise<ScrapeResult> {
  const depth: ScanDepth = options?.depth === 'deep' ? 'deep' : 'quick';
  const maxPages = resolvePaginationMaxPages(portal, depth, 2);
  const timeoutMs = options?.timeoutMs ?? 30_000;
  const dispatcher = createUngmDispatcher();

  try {
    const session = await bootstrapUngmSession(dispatcher, timeoutMs);
    const allItems: RawScrapedItem[] = [];
    const seenKeys = new Set<string>();
    let pagesScanned = 0;

    for (let pageIndex = 0; pageIndex < maxPages; pageIndex++) {
      let html: string;
      try {
        html = await fetchUngmSearchPage(dispatcher, session, pageIndex, timeoutMs);
      } catch (errCaught) {
        const err = asErrorLike(errCaught);
        if (pagesScanned > 0) {
          console.warn(
            `[UNGM] Stopping pagination on page ${pageIndex + 1} after collecting ${allItems.length} item(s): ${err?.message || err}`
          );
          break;
        }
        throw err;
      }

      pagesScanned++;
      const $ = cheerio.load(html);
      const rawRowCount = $('.tableRow.dataRow, .ungm-list-item, div[data-noticeid]').length;
      if (rawRowCount === 0) break;

      const parsed = parseUngmSearchRows($, portal, { skipUndp: true });
      const pageItems: RawScrapedItem[] = [];
      for (const item of parsed) {
        const key = (item.directUrl || item.referenceNo || item.title).toLowerCase();
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        pageItems.push(item);
      }

      allItems.push(...pageItems);

      if (rawRowCount < UNGM_PAGE_SIZE) break;
      if (shouldEarlyStopKnownPage(pageItems, options?.knownMap)) break;
    }

    return { items: allItems, hitlRequired: false, pagesScanned };
  } finally {
    await dispatcher.close();
  }
}

export const ungmAdapter: PortalAdapter = {
  portalIds: ['ungm'],
  async scrapeListings(portal, ctx) {
    if (!ctx.usingRealTransport) {
      return null;
    }
    return scrapeUngmPortal(portal, {
      depth: ctx.depth,
      knownMap: ctx.getKnownMap(),
      timeoutMs: ctx.degradedMode ? 45_000 : 30_000
    });
  },
  parseHtml($, portal) {
    if ($('.tableRow.dataRow, .ungm-list-item, div[data-noticeid]').length === 0) {
      return { matched: false, items: [] };
    }
    const items = parseUngmSearchRows($, portal, { skipUndp: false });
    return { matched: true, items, stopOnEmpty: false, sanitize: true };
  },
  isDetailDiscoveryUrl: isUngmDetailDiscoveryUrl,
  async enrichDetail(ctx): Promise<DetailEnrichmentResult> {
    const noticeId = extractUngmNoticeId(ctx.tender.direct_url);
    if (!noticeId || !(ctx.forceRefresh || !ctx.tender.description || ctx.existingDossierCount === 0)) {
      return { handled: true, checked: false, discoveredUrls: [] };
    }

    const detailUrl = `${UNGM_BASE}/Public/Notice/${noticeId}`;
    let html: string;
    if (ctx.usingRealTransport) {
      const dispatcher = createUngmDispatcher();
      try {
        const res = await withRetry(
          () => fetchUngmText(dispatcher, detailUrl, { method: 'GET', headers: { 'User-Agent': UNGM_UA } }, 30_000),
          { maxRetries: 2, isTransient: isTransientFetchError, delayMs: attempt => 400 * attempt }
        );
        html = res.text;
      } finally {
        await dispatcher.close();
      }
    } else {
      html = await ctx.fetchHtml(detailUrl);
    }

    const parsed = parseUngmDetailHtml(html, ctx.portal);
    const fieldUpdates: AdapterFieldUpdates = {};
    if (parsed.description && (ctx.forceRefresh || !ctx.tender.description)) {
      fieldUpdates.description = parsed.description;
    }

    return {
      handled: true,
      checked: true,
      fieldUpdates: Object.keys(fieldUpdates).length > 0 ? fieldUpdates : undefined,
      extractedText: parsed.extractedText || undefined,
      detailText: parsed.extractedText.slice(0, 12_000) || undefined,
      discoveredUrls: parsed.attachmentUrls
    };
  }
};
