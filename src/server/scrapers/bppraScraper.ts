import https from 'https';
import { ScanDepth } from '../../shared/types.js';
import { PortalDefinition } from '../domain/portalList.js';
import { HUMAN_CHROME_HEADERS, sslTolerantAgent } from './baseScraper.js';
import { fetchHtmlSmart } from './crawlerDeps.js';
import { resolvePaginationMaxPages, KnownTenderStopEntry } from './scraperUtils.js';
import { RawScrapedItem, ScrapeResult } from './parserHelpers.js';
import { asErrorLike } from '../../shared/errors.js';
import {
  BPPRA_EXTRA_TABS,
  BPPRA_PORTAL_ORIGIN,
  BPPRA_REPORT_API_BASE,
  BppraDetailMeta,
  BppraReportKind
} from './bppra/bppraUrls.js';
import { fetchBppraBlazorPages } from './bppra/bppraBlazor.js';
import {
  parseBppraNitApiResponse,
  parseBppraPqnApiResponse,
  parseBppraRfpApiResponse
} from './bppra/bppraReportParsers.js';
import { buildBppraFullReportText } from './bppra/bppraReportText.js';
import { mergeParsedItems, parseBppraPageHtml } from './bppra/bppraListing.js';
export {
  type BppraDetailMeta,
  normalizeBppraUrl,
  type BppraReportKind,
  type BppraReportTarget,
  extractBppraReportTarget,
  extractBppraBidId
} from './bppra/bppraUrls.js';
export {
  parseBppraNitApiResponse,
  parseBppraRfpApiResponse,
  parseBppraPqnApiResponse
} from './bppra/bppraReportParsers.js';
export { parseBppraHtml } from './bppra/bppraListing.js';

/**
 * Fetches structured NIT, RFP, or PQN/EOI Eligibility metadata from `bpptwo.vdc.services:9446` JSON APIs
 * over HTTPS using `sslTolerantAgent`. Returns `null` on non-200 or invalid payloads.
 */
export function fetchBppraDetailMetadata(
  bidId: number,
  timeoutMs: number = 15000,
  kind: BppraReportKind = 'nit'
): Promise<BppraDetailMeta | null> {
  if (!Number.isFinite(bidId) || bidId <= 0) return Promise.resolve(null);
  const endpoint =
    kind === 'rfp'
      ? `${BPPRA_REPORT_API_BASE}/api/CSDocument/GetRFPReportLatest/${bidId}`
      : kind === 'pqn'
        ? `${BPPRA_REPORT_API_BASE}/api/BiddingDocumentWorks/PQGet?PlanID=${bidId}`
        : `${BPPRA_REPORT_API_BASE}/api/BiddingDocument/GetProc_NITItemsReportDataHTML?id=${bidId}`;

  return new Promise((resolve, reject) => {
    let settled = false;
    const finishResolve = (val: BppraDetailMeta | null) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const finishReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const req = https.get(
      endpoint,
      {
        agent: sslTolerantAgent,
        timeout: timeoutMs,
        headers: {
          Accept: 'application/json, text/plain, */*',
          'User-Agent': HUMAN_CHROME_HEADERS['User-Agent']
        }
      },
      res => {
        const MAX_BPPRA_JSON_BYTES = 2 * 1024 * 1024;
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        res.on('data', (chunk: Buffer) => {
          totalBytes += chunk.length;
          if (totalBytes > MAX_BPPRA_JSON_BYTES) {
            req.destroy(
              new Error(`BPPRA report API response exceeded ${MAX_BPPRA_JSON_BYTES} bytes for bidId=${bidId}`)
            );
            return;
          }
          chunks.push(chunk);
        });
        res.on('error', finishReject);
        res.on('aborted', () => finishReject(new Error(`BPPRA report API stream aborted for bidId=${bidId}`)));
        res.on('end', () => {
          if (res.complete === false) {
            return finishReject(new Error(`BPPRA report API stream incomplete for bidId=${bidId}`));
          }
          if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
            return finishResolve(null);
          }
          try {
            const rawText = Buffer.concat(chunks).toString('utf8');
            if (!rawText || !rawText.trim().startsWith('{')) return finishResolve(null);
            const parsed = JSON.parse(rawText);
            const meta =
              kind === 'rfp'
                ? parseBppraRfpApiResponse(parsed)
                : kind === 'pqn'
                  ? parseBppraPqnApiResponse(parsed)
                  : parseBppraNitApiResponse(parsed);
            if (meta) meta.reportText = buildBppraFullReportText(parsed) || undefined;
            finishResolve(meta);
          } catch {
            finishResolve(null);
          }
        });
      }
    );

    req.on('error', finishReject);
    req.on('timeout', () => {
      req.destroy(new Error(`BPPRA report API timeout for bidId=${bidId}`));
    });
  });
}

/**
 * Scrapes Balochistan BPPRA across Blazor `/Tenders` (`Active Tenders`, up to 100/page pagination)
 * plus `/RFP`, `/PreQualification`, and `/EOI` active listings.
 */
export async function scrapeBppraPortal(
  portal: PortalDefinition & { sessionCookies?: string },
  options?: {
    depth?: ScanDepth;
    knownMap?: Map<string, KnownTenderStopEntry> | null;
    timeoutMs?: number;
  }
): Promise<ScrapeResult> {
  const depth: ScanDepth = options?.depth === 'deep' ? 'deep' : 'quick';
  const maxPages = resolvePaginationMaxPages(portal, depth, 2);
  const timeoutMs = options?.timeoutMs ?? 25000;

  const items: RawScrapedItem[] = [];
  const seen = new Set<string>();
  let pagesScanned = 0;
  let pagesAvailable: number | undefined;
  let hitlRequired = false;
  let isLoginRequired = false;

  // Step A: Primary /Tenders via Playwright Blazor pagination (falling back to plain HTTP SSR if Playwright fails)
  try {
    const blazorRes = await fetchBppraBlazorPages(
      portal,
      maxPages,
      depth === 'quick' ? options?.knownMap : null,
      timeoutMs
    );
    pagesScanned += blazorRes.pagesScanned;
    pagesAvailable = blazorRes.pagesAvailable;
    if (blazorRes.hitlRequired) hitlRequired = true;
    if (blazorRes.isLoginRequired) isLoginRequired = true;
    mergeParsedItems(items, seen, blazorRes.items);
  } catch (pwErrCaught) {
    const pwErr = asErrorLike(pwErrCaught);
    console.warn(`[BPPRA] Playwright pagination fallback to HTTP SSR (${pwErr?.message || pwErr})`);
    const fetched = await fetchHtmlSmart(portal.tendersUrl, portal.sessionCookies, timeoutMs);
    const parsed = parseBppraPageHtml(fetched.html, portal);
    pagesScanned = 1;
    if (parsed.hitlRequired) hitlRequired = true;
    if (parsed.isLoginRequired) isLoginRequired = true;
    mergeParsedItems(items, seen, parsed.items);
  }

  // Step B: Supplemental active solicitation tabs (/RFP, /PreQualification, /EOI)
  const origin = (portal.baseUrl || BPPRA_PORTAL_ORIGIN).replace(/\/$/, '');
  for (const tabPath of BPPRA_EXTRA_TABS) {
    const tabUrl = `${origin}${tabPath}`;
    try {
      const fetched = await fetchHtmlSmart(tabUrl, portal.sessionCookies, timeoutMs);
      if (!fetched.html) continue;
      const tabPortal: PortalDefinition = { ...portal, tendersUrl: tabUrl };
      const parsed = parseBppraPageHtml(fetched.html, tabPortal);
      if (parsed.hitlRequired) hitlRequired = true;
      if (parsed.isLoginRequired) isLoginRequired = true;
      if (parsed.items.length > 0) {
        pagesScanned++;
        mergeParsedItems(items, seen, parsed.items);
      }
    } catch (tabErrCaught) {
      const tabErr = asErrorLike(tabErrCaught);
      console.warn(`[BPPRA] Failed to fetch extra tab ${tabPath}: ${tabErr?.message || tabErr}`);
    }
  }

  return {
    items,
    hitlRequired: items.length === 0 ? hitlRequired : false,
    isLoginRequired: items.length === 0 ? isLoginRequired : false,
    pagesScanned: Math.max(1, pagesScanned),
    pagesAvailable
  };
}
