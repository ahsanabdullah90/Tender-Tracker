import { PortalDefinition } from '../../domain/portalList.js';
import { HUMAN_CHROME_HEADERS } from '../baseScraper.js';
import { launchHeadlessChromium } from '../playwrightEngine.js';
import type { Browser, Page, Response as PwResponse, Route } from 'playwright';
import { pagesFromShowingText, shouldEarlyStopKnownPage, KnownTenderStopEntry } from '../scraperUtils.js';
import { RawScrapedItem } from '../parserHelpers.js';
import { asErrorLike } from '../../../shared/errors.js';
import { mergeParsedItems, parseBppraPageHtml } from './bppraListing.js';

/** Headless-Chromium pagination of the BPPRA Blazor listing (Active Tenders filter, page-by-page capture). */

export async function readShowingText(page: Page): Promise<string> {
  return page
    .locator('text=/Showing\\s+\\d+\\s+to\\s+\\d+/')
    .first()
    .textContent({ timeout: 2500 })
    .then((s: string | null) => (s || '').replace(/\s+/g, ' ').trim())
    .catch(() => '');
}

export async function waitForShowingChange(page: Page, prevShowing: string, timeoutMs: number = 6000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const current = await readShowingText(page);
    if (current && current !== prevShowing) return;
    await page.waitForTimeout(250);
  }
}

export async function fetchBppraBlazorPages(
  portal: PortalDefinition & { sessionCookies?: string },
  maxPages: number,
  knownMap: Map<string, KnownTenderStopEntry> | null | undefined,
  timeoutMs: number
): Promise<{
  items: RawScrapedItem[];
  pagesScanned: number;
  pagesAvailable?: number;
  hitlRequired?: boolean;
  isLoginRequired?: boolean;
}> {
  let browser: Browser | null = null;
  try {
    browser = await launchHeadlessChromium();

    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      userAgent: HUMAN_CHROME_HEADERS['User-Agent']
    });
    const page = await context.newPage();

    if (typeof page.route === 'function') {
      await page.route('**/*', (route: Route) => {
        const req = route.request();
        const url = req.url();
        const rt = req.resourceType();
        if (
          rt === 'image' ||
          rt === 'font' ||
          rt === 'media' ||
          /recaptcha|ipify\.org|fonts\.googleapis\.com|fonts\.gstatic\.com|googletagmanager/i.test(url)
        ) {
          return route.abort();
        }
        return route.continue();
      });
    }

    const spinnerCss =
      '#spinner, #spinner.show { display: none !important; pointer-events: none !important; visibility: hidden !important; }';
    if (typeof page.addInitScript === 'function') {
      await page.addInitScript((css: string) => {
        // Runs in the browser page; typed structurally because the server build has no DOM lib.
        const doc = (
          globalThis as {
            document?: {
              head: { appendChild(node: unknown): void } | null;
              createElement(tag: string): { textContent: string | null };
              addEventListener(type: string, listener: () => void, opts?: { once: boolean }): void;
            };
          }
        ).document;
        if (!doc) return;
        const inject = () => {
          if (!doc.head) return;
          const style = doc.createElement('style');
          style.textContent = css;
          doc.head.appendChild(style);
        };
        if (doc.head) inject();
        else doc.addEventListener('DOMContentLoaded', inject, { once: true });
      }, spinnerCss);
    }

    const blazorReady =
      typeof page.waitForResponse === 'function'
        ? page
            .waitForResponse(
              (r: PwResponse) => typeof r?.url === 'function' && r.url().includes('/_blazor/negotiate'),
              {
                timeout: Math.min(timeoutMs, 12000)
              }
            )
            .catch(() => null)
        : Promise.resolve(null);

    await page.goto(portal.tendersUrl, { waitUntil: 'domcontentloaded', timeout: Math.max(timeoutMs, 25000) });
    if (typeof page.addStyleTag === 'function') {
      await page.addStyleTag({ content: spinnerCss }).catch(() => {});
    }
    await page
      .locator('tr.tender-row-main')
      .first()
      .waitFor({ state: 'attached', timeout: 12000 })
      .catch(() => {});
    await blazorReady;
    await page.waitForTimeout(350);

    // Switch filter dropdown from "All Tenders" (85k+) to "Active Tenders" (~400)
    try {
      const switchActiveTenders = async (): Promise<string> => {
        const beforeFilter = await readShowingText(page);
        const toggle = page.locator('.dropdown-toggle:has-text("All Tenders")').first();
        if ((await toggle.count()) > 0) {
          await toggle.click({ timeout: 4000 });
          await page.locator('.dropdown-item:has-text("Active Tenders")').first().click({ timeout: 4000 });
          await waitForShowingChange(page, beforeFilter, 6000);
          await page.waitForTimeout(300);
        }
        return beforeFilter;
      };
      const beforeFilter = await switchActiveTenders();
      if (beforeFilter && (await readShowingText(page)) === beforeFilter) {
        await page.waitForTimeout(500);
        await switchActiveTenders();
      }
    } catch (eCaught) {
      const e = asErrorLike(eCaught);
      console.warn('[BPPRA] Could not switch to Active Tenders dropdown:', e?.message || e);
    }

    // Set Records Per Page = 100 and trigger Reload if Blazor defers rendering on select change
    try {
      const recSelect = page.locator('select[name="tenderListView.RecordsPerPage"]').first();
      if ((await recSelect.count()) > 0) {
        await recSelect.selectOption('100');
        await page
          .locator('tr.tender-row-main')
          .nth(15)
          .waitFor({ state: 'attached', timeout: 1500 })
          .catch(() => {});
        const rowsAfterSelect = await page.locator('tr.tender-row-main').count();
        if (rowsAfterSelect <= 15) {
          const reloadBtn = page.locator('button[title="Reload"]').first();
          if ((await reloadBtn.count()) > 0) {
            await reloadBtn.click({ timeout: 4000 });
            const deadline = Date.now() + 5000;
            while (Date.now() < deadline) {
              if ((await page.locator('tr.tender-row-main').count()) > 15) break;
              await page.waitForTimeout(250);
            }
          }
        }
      }
    } catch (eCaught) {
      const e = asErrorLike(eCaught);
      console.warn('[BPPRA] RecordsPerPage=100 adjustment note:', e?.message || e);
    }

    const collected: RawScrapedItem[] = [];
    const seen = new Set<string>();
    let pagesScanned = 0;

    // Page 1
    const page1Html = await page.content();
    const pagesAvailable = pagesFromShowingText(await readShowingText(page));
    const page1Parsed = parseBppraPageHtml(page1Html, portal);
    pagesScanned++;
    if (page1Parsed.hitlRequired || page1Parsed.isLoginRequired) {
      return {
        items: [],
        pagesScanned,
        hitlRequired: page1Parsed.hitlRequired,
        isLoginRequired: page1Parsed.isLoginRequired
      };
    }
    mergeParsedItems(collected, seen, page1Parsed.items);

    // Pages 2..maxPages
    for (let pageNum = 2; pageNum <= maxPages; pageNum++) {
      const pageLink = page.locator('.pagination a.page-link', { hasText: new RegExp(`^${pageNum}$`) }).first();
      if ((await pageLink.count()) === 0) break;

      const beforeShowing = await readShowingText(page);
      await pageLink.click({ timeout: 5000 });
      await waitForShowingChange(page, beforeShowing, 6000);
      await page.waitForTimeout(400);

      const pageHtml = await page.content();
      const parsed = parseBppraPageHtml(pageHtml, portal);
      pagesScanned++;
      if (parsed.hitlRequired || parsed.isLoginRequired) {
        return {
          items: collected,
          pagesScanned,
          hitlRequired: parsed.hitlRequired,
          isLoginRequired: parsed.isLoginRequired
        };
      }
      if (parsed.items.length === 0) break;

      const added = mergeParsedItems(collected, seen, parsed.items);
      if (added === 0) break;
      if (shouldEarlyStopKnownPage(parsed.items, knownMap)) {
        break;
      }
    }

    return { items: collected, pagesScanned, pagesAvailable };
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
  }
}
