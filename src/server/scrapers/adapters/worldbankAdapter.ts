import { endOfPktDayMs } from '../../../shared/pktDate.js';
import type { BidBrief, ScanDepth } from '../../../shared/types.js';
import type { PortalDefinition } from '../../domain/portalList.js';
import { isWorldBankDetailDiscoveryUrl } from '../../domain/detailDiscovery.js';
import { reportNetworkOutcome, PASSIVE_SLOW_HTML_MS } from '../../services/networkMonitor.js';
import { RawScrapedItem, ScrapeResult } from '../parserHelpers.js';
import { resolvePaginationMaxPages, shouldEarlyStopKnownPage, type KnownTenderStopEntry } from '../scraperUtils.js';
import type { AdapterFieldUpdates, DetailEnrichmentResult, PortalAdapter } from './types.js';
import { asErrorLike, errorFields, httpStatusError } from '../../../shared/errors.js';
import {
  WORLDBANK_DETAIL_BASE,
  cleanText,
  cleanWorldBankNoticeText,
  extractWorldBankLocation,
  extractWorldBankNoticeAttachments,
  extractWorldBankNoticeId,
  isWorldBankFirmNotice,
  mapWorldBankRecordToScrapedItem,
  parseWorldBankDeadline,
  type WorldBankNoticeRecord
} from './worldbankParsing.js';

export {
  WORLDBANK_DETAIL_BASE,
  cleanWorldBankNoticeText,
  extractWorldBankLocation,
  extractWorldBankNoticeAttachments,
  extractWorldBankNoticeId,
  isWorldBankFirmNotice,
  mapWorldBankRecordToScrapedItem,
  parseWorldBankDeadline,
  type WorldBankNoticeRecord
};

export const WORLDBANK_API_BASE = 'https://search.worldbank.org/api/v2/procnotices';
export const WORLDBANK_PAGE_SIZE = 50;

const WORLDBANK_TRANSIENT_STATUSES = new Set([429, 500, 502, 503, 504]);

/** Raw `v2/procnotices` payload: notices arrive as an array or as an id-keyed object. */
interface WorldBankApiResponse {
  procnotices?: WorldBankNoticeRecord[] | Record<string, WorldBankNoticeRecord>;
  total?: unknown;
}

function isTransientWbError(caught: unknown): boolean {
  const err = errorFields(caught);
  const status = Number(err?.statusCode);
  if (Number.isFinite(status) && WORLDBANK_TRANSIENT_STATUSES.has(status)) return true;
  const msg = String(err?.message || '').toLowerCase();
  return (
    err?.name === 'AbortError' ||
    msg.includes('timeout') ||
    msg.includes('aborted') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('fetch failed')
  );
}

async function fetchWorldBankJson(url: string, timeoutMs: number): Promise<WorldBankApiResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json, text/plain, */*',
        'User-Agent': 'Mozilla/5.0'
      },
      signal: controller.signal
    });

    if (!res.ok) {
      throw httpStatusError(`World Bank API HTTP ${res.status}`, res.status);
    }

    reportNetworkOutcome('search.worldbank.org', true, {
      durationMs: Date.now() - startedAt,
      slowThresholdMs: PASSIVE_SLOW_HTML_MS
    });

    const rawText = await res.text();
    return rawText ? JSON.parse(rawText) : {};
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWorldBankJsonWithRetry(
  url: string,
  timeoutMs: number,
  maxRetries: number = 2
): Promise<WorldBankApiResponse> {
  let attempt = 0;
  while (true) {
    try {
      return await fetchWorldBankJson(url, timeoutMs);
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      if (attempt >= maxRetries || !isTransientWbError(err)) {
        throw err;
      }
      attempt++;
      await new Promise(resolve => setTimeout(resolve, 250 * attempt));
    }
  }
}

export async function fetchWorldBankNoticesPage(
  offset: number = 0,
  rows: number = WORLDBANK_PAGE_SIZE,
  timeoutMs: number = 20000
): Promise<{ records: WorldBankNoticeRecord[]; total: number }> {
  const url =
    `${WORLDBANK_API_BASE}?format=json&project_ctry_code=PK` +
    `&rows=${encodeURIComponent(String(rows))}&os=${encodeURIComponent(String(offset))}` +
    `&srt=submission_deadline_date&order=desc&apilang=en`;
  const json = await fetchWorldBankJsonWithRetry(url, timeoutMs);
  const procnotices = json?.procnotices;
  const records: WorldBankNoticeRecord[] = Array.isArray(procnotices)
    ? procnotices
    : procnotices && typeof procnotices === 'object'
      ? Object.values(procnotices)
      : [];
  const total = Number(json?.total ?? records.length) || records.length;
  return { records, total };
}

export async function fetchWorldBankNoticeDetail(
  noticeId: string,
  timeoutMs: number = 15000
): Promise<WorldBankNoticeRecord | null> {
  const cleanId = cleanText(noticeId).toUpperCase();
  if (!cleanId) return null;
  const url = `${WORLDBANK_API_BASE}?format=json&id=${encodeURIComponent(cleanId)}&apilang=en`;
  const json = await fetchWorldBankJsonWithRetry(url, timeoutMs);
  const procnotices = json?.procnotices;
  const records: WorldBankNoticeRecord[] = Array.isArray(procnotices)
    ? procnotices
    : procnotices && typeof procnotices === 'object'
      ? Object.values(procnotices)
      : [];
  return records[0] ?? null;
}

/**
 * Scrapes active Pakistan firm-level World Bank procurement notices using paginated `v2/procnotices` REST API.
 */
export async function scrapeWorldBankPortal(
  portal: PortalDefinition,
  options?: {
    depth?: ScanDepth;
    knownMap?: Map<string, KnownTenderStopEntry> | null;
    timeoutMs?: number;
  }
): Promise<ScrapeResult> {
  const depth: ScanDepth = options?.depth === 'deep' ? 'deep' : 'quick';
  const maxPages = resolvePaginationMaxPages(portal, depth, 2);
  const timeoutMs = options?.timeoutMs ?? 20000;

  const allItems: RawScrapedItem[] = [];
  const seenKeys = new Set<string>();
  let pagesScanned = 0;

  for (let page = 0; page < maxPages; page++) {
    let pageData: { records: WorldBankNoticeRecord[]; total: number };
    try {
      pageData = await fetchWorldBankNoticesPage(page * WORLDBANK_PAGE_SIZE, WORLDBANK_PAGE_SIZE, timeoutMs);
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      if (pagesScanned > 0) {
        console.warn(
          `[WorldBank] Stopping pagination on page ${page + 1} after collecting ${allItems.length} item(s): ${err?.message || err}`
        );
        break;
      }
      throw err;
    }

    const { records } = pageData;
    pagesScanned++;
    if (records.length === 0) break;

    const nowMs = Date.now();
    const pageItems: RawScrapedItem[] = [];
    let datedCount = 0;
    let expiredDatedCount = 0;

    for (const rec of records) {
      const deadline = parseWorldBankDeadline(rec.submission_deadline_date, rec.submission_deadline_time);
      if (deadline) {
        datedCount++;
        const endMs = endOfPktDayMs(deadline);
        if (Number.isFinite(endMs) && endMs < nowMs) {
          expiredDatedCount++;
        }
      }
      const mapped = mapWorldBankRecordToScrapedItem(rec, nowMs);
      if (!mapped) continue;
      const key = (mapped.directUrl || mapped.referenceNo || mapped.title).toLowerCase();
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      pageItems.push(mapped);
    }

    allItems.push(...pageItems);

    if (page > 0 && pageItems.length === 0) break;
    // Results are ordered descending by submission_deadline_date, so all-expired means all later pages are expired.
    if (datedCount > 0 && expiredDatedCount === datedCount) break;
    if (records.length < WORLDBANK_PAGE_SIZE) break;
    if (shouldEarlyStopKnownPage(pageItems, options?.knownMap)) break;
  }

  return { items: allItems, hitlRequired: false, pagesScanned };
}

export const worldbankAdapter: PortalAdapter = {
  portalIds: ['worldbank'],
  async scrapeListings(portal, ctx) {
    if (!ctx.usingRealTransport) {
      return null;
    }
    return scrapeWorldBankPortal(portal, {
      depth: ctx.depth,
      knownMap: ctx.getKnownMap(),
      timeoutMs: ctx.degradedMode ? 45000 : 20000
    });
  },
  isDetailDiscoveryUrl: isWorldBankDetailDiscoveryUrl,
  async enrichDetail(ctx): Promise<DetailEnrichmentResult> {
    const noticeId = extractWorldBankNoticeId(ctx.tender.direct_url);
    if (!noticeId || !(ctx.forceRefresh || !ctx.tender.bid_brief || ctx.existingDossierCount === 0)) {
      return { handled: true, checked: false, discoveredUrls: [] };
    }

    const rec = await fetchWorldBankNoticeDetail(noticeId);
    if (!rec) {
      return { handled: true, checked: true, discoveredUrls: [] };
    }

    const fullText = cleanWorldBankNoticeText(rec.notice_text);
    const bidMethod =
      [cleanText(rec.procurement_method_name), cleanText(rec.procurement_group)].filter(Boolean).join(' • ') || null;
    const deliverablesSummary: string[] = [];
    for (const candidate of [cleanText(rec.bid_description), cleanText(rec.project_name)]) {
      if (candidate && !deliverablesSummary.includes(candidate)) {
        deliverablesSummary.push(candidate);
      }
    }

    const bidBrief: BidBrief = {
      bidSecurityAmount: null,
      tenderFee: null,
      requiredRegistrations: [],
      requiredExperience: null,
      deliverablesSummary,
      bidMethod
    };

    const fieldUpdates: AdapterFieldUpdates = {};
    if (ctx.forceRefresh || !ctx.tender.bid_brief) {
      fieldUpdates.bid_brief = bidBrief;
    }
    if (fullText && !ctx.tender.description) {
      fieldUpdates.description = fullText.slice(0, 400);
    }

    const extractedText = [
      cleanText(rec.bid_reference_no),
      cleanText(rec.project_name),
      cleanText(rec.bid_description),
      cleanText(rec.contact_organization),
      cleanText(rec.contact_address),
      fullText
    ]
      .filter(Boolean)
      .join('\n')
      .slice(0, 20_000);

    return {
      handled: true,
      checked: true,
      fieldUpdates: Object.keys(fieldUpdates).length > 0 ? fieldUpdates : undefined,
      extractedText: extractedText || undefined,
      detailText: fullText.slice(0, 12_000) || undefined,
      discoveredUrls: extractWorldBankNoticeAttachments(rec.notice_text, rec.contact_web_url)
    };
  }
};
