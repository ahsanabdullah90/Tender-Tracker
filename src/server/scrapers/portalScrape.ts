/**
 * Single-portal listing scrape used by the crawler (crawlerEngine.ts re-exports it): adapter
 * hook, Playwright render with HTTP fallback (Bug B1), Phase 2 adaptive AI extraction, gated
 * Phase 3 auto-heal on dead links only, two-speed pagination and detail-page date enrichment.
 */
import { getKnownTenderMapForPortal, SESSIONS_DIR } from '../db/index.js';
import { getPortalAdapter } from './adapters/registry.js';
import type { PortalDefinition } from '../domain/portalList.js';
import { resolveSafeSubdir } from '../domain/fileUtils.js';
import { readSealedBrowserState } from './hitlSessionStore.js';
import { getHumanJitterDelay, HUMAN_CHROME_HEADERS } from './baseScraper.js';
import type { ScanDepth } from '../../shared/types.js';
import { extractListWithAiFallback } from './aiListFallback.js';
import {
  getCrawlerPorts,
  isUsingRealFetchTransport,
  fetchHtmlSmart,
  postFormSmart,
  type CrawlerPorts
} from './crawlerDeps.js';
import {
  ScrapeResult,
  parsePortalHtml,
  sanitizeScrapedItems,
  hasEmptyTenderTableState,
  hasProcurementSignals,
  compactHtmlForAiExtraction,
  buildAspNetPostBackBody,
  enrichUndatedItemsFromDetailPages
} from './portalParsers.js';
import { shouldTriggerAutoHeal, healPortalConnection, isValidHealedTendersUrl, sanitizeBaseOrigin } from './healer.js';
import { launchHeadlessChromium, type PlaywrightManager } from './playwrightEngine.js';
import type { Browser } from 'playwright';
import {
  detectListingPageCount,
  isClosedItem,
  resolvePaginationMaxPages,
  shouldEarlyStopKnownPage
} from './scraperUtils.js';
import { asErrorLike, type ErrorLike } from '../../shared/errors.js';

/** Wait for a retry after a timed-out portal fetch (D7-7); the first try keeps the normal 25 s. */
const RETRY_TIMEOUT_MS = 45000;

/** The fetch wait for a retry: double the first wait, at least 45 s. */
export function retryTimeoutMs(firstTryMs?: number): number {
  return Math.max((firstTryMs ?? 25000) * 2, RETRY_TIMEOUT_MS);
}

/**
 * Scrapes a portal via Playwright headless (if tier === 'playwright') with fallback to tolerant HTTP/Cheerio (Bug B1),
 * enhanced with Self-Healing Phase 2 (Adaptive AI Layout Extraction) and strictly gated Phase 3 (Auto-Healer on dead links only).
 */
export async function scrapePortal(
  portal: PortalDefinition & { sessionCookies?: string },
  options?: { depth?: ScanDepth; degradedMode?: boolean; ports?: CrawlerPorts; playwright?: PlaywrightManager }
): Promise<ScrapeResult> {
  const activePorts = options?.ports ?? getCrawlerPorts();
  const usingRealTransport = isUsingRealFetchTransport(activePorts);
  const adapter = getPortalAdapter(portal.id);

  if (adapter.scrapeListings) {
    const depth: ScanDepth = options?.depth === 'deep' ? 'deep' : 'quick';
    const customResult = await adapter.scrapeListings(portal, {
      depth,
      degradedMode: Boolean(options?.degradedMode),
      usingRealTransport,
      getKnownMap: () => (depth === 'quick' ? getKnownTenderMapForPortal(portal.id) : null)
    });
    if (customResult) {
      customResult.items = sanitizeScrapedItems(customResult.items, portal);
      return customResult;
    }
  }

  const htmlTimeoutMs = options?.degradedMode ? (adapter.transport?.degradedTimeoutMs ?? 45000) : undefined;
  let html: string | null = null;
  let fetchError: ErrorLike | null = null;
  let redirectedUrl: string | null = null;
  let responseCookies: string | undefined = portal.sessionCookies;
  let playwrightError: Error | null = null;

  if (portal.tier === 'playwright' && usingRealTransport) {
    let browser: Browser | null = null;
    try {
      const sessionDir = resolveSafeSubdir(SESSIONS_DIR, portal.id);
      const savedState = sessionDir ? readSealedBrowserState(sessionDir) : undefined;
      browser = options?.playwright
        ? await options.playwright.launchHeadlessChromium()
        : await launchHeadlessChromium();
      const context = await browser.newContext({
        ignoreHTTPSErrors: true,
        ...(!savedState && portal.accessMode !== 'cloudflare' ? { userAgent: HUMAN_CHROME_HEADERS['User-Agent'] } : {}),
        ...(savedState ? { storageState: savedState } : {})
      });
      const page = await context.newPage();
      await page.goto(portal.tendersUrl, { waitUntil: 'domcontentloaded', timeout: 25000 });
      await page
        .waitForSelector('table, .job-post-item, .notice-table, .tableRow.dataRow, .tender-card, a[href*=".pdf"]', {
          timeout: 6000
        })
        .catch(() => {});
      html = await page.content();
      await browser.close();
    } catch (pwErrCaught) {
      const pwErr = asErrorLike(pwErrCaught);
      playwrightError = pwErr;
      console.warn(`[Crawler] Playwright execution failed for ${portal.id}:`, pwErr?.message || pwErr);
      if (browser) {
        try {
          await browser.close();
        } catch {
          /* browser may already be closed */
        }
      }
    }
  }

  if (html === null) {
    const maxRetries = 2;
    // A portal that timed out (AJK, FDE on 16 Dec) is retried with a longer wait before the run counts as failed (D7-7).
    let attemptTimeoutMs = htmlTimeoutMs;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const fetched = await fetchHtmlSmart(portal.tendersUrl, portal.sessionCookies, attemptTimeoutMs, activePorts);
        html = fetched.html;
        if (fetched.cookies) responseCookies = fetched.cookies;
        if (fetched.finalUrl && fetched.finalUrl !== portal.tendersUrl) {
          redirectedUrl = fetched.finalUrl;
        }
        fetchError = null;
        break;
      } catch (errCaught) {
        const err = asErrorLike(errCaught);
        fetchError = err;
        const errInfo = `${err?.message || ''} ${err?.code || ''}`;
        const isTimeout = /timeout|timed out|ETIMEDOUT|ESOCKETTIMEDOUT/i.test(errInfo);
        if (isTimeout && attempt < maxRetries) {
          // Short waits: real outages are handled by the network monitor, not by holding a scan slot (SCR-5).
          const backoffMs = attempt === 0 ? 3000 : 10000;
          attemptTimeoutMs = retryTimeoutMs(htmlTimeoutMs);
          console.log(
            `[Crawler] Timed out fetching ${portal.id}, retrying attempt ${attempt + 1}/${maxRetries} after backoff...`
          );
          await activePorts.sleep(backoffMs);
          continue;
        }
        const isTransientReset = /ECONNRESET|socket hang up|wrong version number|EPROTO|fetch failed/i.test(errInfo);
        if (isTransientReset && attempt < maxRetries) {
          const backoffMs = attempt === 0 ? 800 : 2000;
          console.log(
            `[Crawler] Transient reset fetching ${portal.id}, retrying attempt ${attempt + 1}/${maxRetries} after ${backoffMs}ms...`
          );
          await activePorts.sleep(backoffMs);
          continue;
        }
        break;
      }
    }

    if (portal.tier === 'playwright' && playwrightError && (fetchError || html === null)) {
      const pwMsg = playwrightError.message || 'Playwright launch/render failed';
      fetchError = new Error(
        `Playwright error: ${pwMsg}${fetchError ? ` (HTTP fallback: ${fetchError.message})` : ''}`
      );
    }
  }

  // Rule 1: Only trigger Auto-Healer on explicit dead-link HTTP errors (404/410/500), NEVER on timeouts/TLS/0-item scans
  if (fetchError || html === null) {
    if (shouldTriggerAutoHeal(fetchError, false)) {
      const healed = await healPortalConnection(portal);
      if (healed) {
        return healed.result;
      }
    }
    throw fetchError || new Error('Scrape connection failure');
  }

  const result = parsePortalHtml(html, portal);
  result.items = sanitizeScrapedItems(result.items, portal);
  result.pageHtml = html;

  // Rule 2: Non-Destructive Redirect Handling — only update in-memory URL if redirect target is valid and yielded tenders
  if (redirectedUrl && result.items.length > 0 && isValidHealedTendersUrl(redirectedUrl, portal)) {
    portal.baseUrl = sanitizeBaseOrigin(redirectedUrl, portal.baseUrl);
    portal.tendersUrl = redirectedUrl;
  }

  // If 0 items returned and not a challenge/login wall or explicit empty state:
  // Run Phase 2 Adaptive AI Layout Extraction on the current page ONLY.
  // Rule 1: Do NOT run healPortalConnection on 0-item scans; preserve the URL and surface the manual URL check warning.
  if (result.items.length === 0 && !result.hitlRequired && !hasEmptyTenderTableState(html)) {
    if (hasProcurementSignals(html)) {
      const compacted = compactHtmlForAiExtraction(html, portal.baseUrl);
      const aiItems = await extractListWithAiFallback({
        portalId: portal.id,
        compactedHtml: compacted,
        portalName: portal.name,
        baseUrl: portal.baseUrl,
        tendersUrl: portal.tendersUrl
      });
      if (aiItems.length > 0) {
        // Flagged so portal health still counts a zero-selector yield (SCR-4).
        return {
          items: sanitizeScrapedItems(aiItems, portal),
          hitlRequired: false,
          pagesScanned: 1,
          usedAiFallback: true
        };
      }
    }
  }

  // Two-speed pagination (quick vs deep) + DB early-stop when page >= 2 repeats already-known unchanged notices
  const depth: ScanDepth = options?.depth === 'deep' ? 'deep' : 'quick';
  const maxPages = resolvePaginationMaxPages(portal, depth, 1);
  let pagesScanned = 1;
  // Pages holding open tenders: a closed-page stop or the last page proves it, otherwise the pager's count.
  const shownPages = detectListingPageCount(html, portal.pagination);
  const stopAfterClosed = portal.pagination?.stopAfterClosedPages ?? 0;
  let closedRun = stopAfterClosed > 0 && result.items.every(it => isClosedItem(it)) ? 1 : 0;
  let readAllOpenPages = !shownPages || shownPages <= 1;
  if (portal.pagination && maxPages > 1 && !result.hitlRequired && result.items.length > 0) {
    readAllOpenPages = false;
    const seenUrls = new Set(result.items.map(it => (it.directUrl || it.title).toLowerCase()));
    // A closed-page stop must reach past already-known pages, so it skips the known-page early stop.
    const knownMap = depth === 'quick' && !stopAfterClosed ? getKnownTenderMapForPortal(portal.id) : null;
    let currentPageHtml = html;
    let currentCookies = responseCookies;

    for (let page = 2; page <= maxPages; page++) {
      let pageUrl = portal.tendersUrl;
      let postBody: string | null = null;

      if (portal.pagination.kind === 'query') {
        try {
          const u = new URL(portal.tendersUrl);
          u.searchParams.set(portal.pagination.param || 'page', String(page));
          pageUrl = u.toString();
        } catch {
          break;
        }
      } else if (portal.pagination.kind === 'postback') {
        postBody = buildAspNetPostBackBody(currentPageHtml, page);
        if (!postBody) break;
      } else {
        break;
      }

      try {
        await activePorts.sleep(getHumanJitterDelay(1500, 3000));
        const forwardCookies = adapter.transport?.forwardResponseCookiesOnPagination ?? true;
        const pageFetched = postBody
          ? await postFormSmart(pageUrl, postBody, currentCookies, htmlTimeoutMs, activePorts)
          : await fetchHtmlSmart(
              pageUrl,
              forwardCookies ? currentCookies : portal.sessionCookies,
              htmlTimeoutMs,
              activePorts
            );
        if (!pageFetched.html) break;
        currentPageHtml = pageFetched.html;
        if (pageFetched.cookies) currentCookies = pageFetched.cookies;

        const pageParsed = parsePortalHtml(pageFetched.html, portal);
        const cleanPageItems = sanitizeScrapedItems(pageParsed.items, portal);
        if (cleanPageItems.length === 0) {
          // Stop on empty page (Rule 1: empty later page never triggers Auto-Heal or counts towards zero yields)
          readAllOpenPages = true;
          break;
        }

        let newOnThisPage = 0;
        for (const item of cleanPageItems) {
          const key = (item.directUrl || item.title).toLowerCase();
          if (!seenUrls.has(key)) {
            seenUrls.add(key);
            result.items.push(item);
            newOnThisPage++;
          }
        }

        if (newOnThisPage === 0) {
          readAllOpenPages = true;
          break; // Stop when page yields only items already seen
        }
        pagesScanned++;
        if (stopAfterClosed > 0) {
          closedRun = cleanPageItems.every(it => isClosedItem(it)) ? closedRun + 1 : 0;
          if (closedRun >= stopAfterClosed) {
            readAllOpenPages = true;
            break;
          }
        }
        if (shownPages && page >= shownPages) {
          readAllOpenPages = true;
          break;
        }
        if (shouldEarlyStopKnownPage(cleanPageItems, knownMap, { threshold: 1, keyMode: 'urlOrTitle' })) {
          // Quick scan caught up to already-indexed unchanged pages in SQLite
          break;
        }
      } catch {
        // A network or parse error on subsequent pages must not fail the entire scrape
        break;
      }
    }
  }
  result.pagesScanned = pagesScanned;
  // At least one more page when a closed-page board hit its page cap while still finding open tenders.
  result.pagesAvailable = readAllOpenPages ? pagesScanned : stopAfterClosed > 0 ? pagesScanned + 1 : shownPages;

  // Enrich dates for undated items from detail pages (e.g. WPDM / FDE cards where dates exist on detail page)
  await enrichUndatedItemsFromDetailPages(result.items, portal, url => activePorts.fetchHtml(url));

  if (adapter?.postProcessListings && !result.hitlRequired) {
    result.items = await adapter.postProcessListings(result.items, portal, {
      depth,
      cookies: responseCookies,
      timeoutMs: htmlTimeoutMs,
      fetchHtml: (url, cookies, timeoutMs) => fetchHtmlSmart(url, cookies, timeoutMs, activePorts),
      parseAndSanitize: htmlStr => sanitizeScrapedItems(parsePortalHtml(htmlStr, portal).items, portal)
    });
  }

  return result;
}
