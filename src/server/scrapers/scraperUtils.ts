import { PortalDefinition } from '../domain/portalList.js';
import { parseDateString } from '../domain/dateParser.js';
import { endOfPktDayMs, getPktDateKey } from '../../shared/pktDate.js';
import { errorFields } from '../../shared/errors.js';

export const CLOSED_STATUS_RE = /\b(closed|cancelled|canceled|completed|awarded|archived|expired|dropped)\b/i;

const AUCTION_TYPE_RE = /\b(?:sales?\s*\/\s*auction|auction|disposal|sales?|sale\s+of\s+scrap)\b/i;

const AUCTION_TITLE_RE =
  /^(?:auction|disposal|sale)\b|\b(?:open\s+auction|public\s+auction|auction\s+(?:notice|of\b)|auction\s+of\s+toll\s+tax|toll\s+tax\s+auction|sale\s+of\s+(?:scrap|condemned|unserviceable|obsolete|vehicles|trees|fruit|wood)|disposal\s+of\s+(?:scrap|condemned|unserviceable|obsolete|old|surplus|assets))\b/i;

export function isAuctionOrDisposalTender(title: string, ...typeFields: Array<string | null | undefined>): boolean {
  if (typeFields.some(f => Boolean(f && AUCTION_TYPE_RE.test(f)))) {
    return true;
  }
  return AUCTION_TITLE_RE.test(title || '');
}

export function resolvePaginationMaxPages(portal: PortalDefinition, depth: 'quick' | 'deep', fallback: number): number {
  if (!portal.pagination) return fallback;
  return depth === 'deep'
    ? (portal.pagination.deepMaxPages ?? portal.pagination.maxPages)
    : (portal.pagination.quickMaxPages ?? portal.pagination.maxPages);
}

function normalizeClosingDayKey(val?: string | null): string {
  if (!val) return '';
  const trimmed = val.trim();
  if (!trimmed) return '';
  const isOffsetIso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed);
  const resolved = isOffsetIso
    ? trimmed
    : parseDateString(trimmed) || (/^\d{4}-\d{2}-\d{2}/.test(trimmed) ? trimmed : '');
  if (resolved) {
    return getPktDateKey(resolved) || trimmed.toLowerCase();
  }
  return trimmed.toLowerCase();
}

export interface KnownTenderStopEntry {
  closing_date?: string | null;
  has_corrigendum?: number;
  title?: string | null;
}

export function shouldEarlyStopKnownPage(
  items: Array<{
    directUrl?: string | null;
    title?: string | null;
    closingDate?: string | null;
    isCorrigendum?: boolean;
  }>,
  knownMap: Map<string, KnownTenderStopEntry> | null | undefined,
  options?: { threshold?: number; keyMode?: 'url' | 'urlOrTitle' }
): boolean {
  if (!knownMap || knownMap.size === 0 || items.length === 0) return false;
  const threshold = options?.threshold ?? 0.85;
  const keyMode = options?.keyMode ?? 'url';

  let knownUnchanged = 0;
  for (const item of items) {
    const lookupKey =
      keyMode === 'urlOrTitle'
        ? (item.directUrl || item.title || '').toLowerCase()
        : (item.directUrl || '').toLowerCase();
    if (!lookupKey) continue;
    const existing = knownMap.get(lookupKey);
    if (!existing) continue;
    if (item.isCorrigendum && !existing.has_corrigendum) continue;
    if (normalizeClosingDayKey(item.closingDate) === normalizeClosingDayKey(existing.closing_date)) {
      knownUnchanged++;
    }
  }
  return knownUnchanged / items.length >= threshold;
}

const TRANSIENT_HTTP_STATUSES = new Set([429, 500, 502, 503, 504]);

/** A JSON-API fetch failure worth retrying: HTTP 429/5xx, an abort or timeout, or a dropped connection. */
export function isTransientFetchError(caught: unknown): boolean {
  const err = errorFields(caught);
  const status = Number(err?.statusCode);
  if (Number.isFinite(status) && TRANSIENT_HTTP_STATUSES.has(status)) return true;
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

/**
 * Runs `fn`, retrying up to `maxRetries` more times while `isTransient(error)` holds, waiting
 * `delayMs(attempt)` before retry `attempt` (1-based). The last error, or a non-transient one, is thrown.
 */
export async function withRetry<T>(
  fn: (attempt: number) => Promise<T>,
  opts: {
    maxRetries: number;
    isTransient: (err: unknown) => boolean;
    delayMs: (attempt: number) => number;
    sleep?: (ms: number) => Promise<void>;
  }
): Promise<T> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      if (attempt >= opts.maxRetries || !opts.isTransient(err)) throw err;
      await sleep(opts.delayMs(attempt + 1));
    }
  }
}

/** True when the item has a closing date before `nowMs` (undated items count as open). */
export function isClosedItem(item: { closingDate?: string | null }, nowMs: number = Date.now()): boolean {
  const ms = item.closingDate ? endOfPktDayMs(item.closingDate) : NaN;
  return Number.isFinite(ms) && ms < nowMs;
}

/**
 * Number of listing pages a portal page shows in its pager: the highest `param=N` link for query
 * pagination, the highest `Page$N` postback for ASP.NET pagers, or a "Showing a to b of N" total.
 * Returns undefined when the page shows none.
 */
export function detectListingPageCount(html: string, pagination?: PortalDefinition['pagination']): number | undefined {
  let max = 0;
  if (pagination?.kind === 'query') {
    const param = (pagination.param || 'page').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    for (const m of html.matchAll(new RegExp(`[?&](?:amp;)?${param}=(\\d{1,5})\\b`, 'g'))) {
      max = Math.max(max, Number(m[1]));
    }
  } else if (pagination?.kind === 'postback') {
    for (const m of html.matchAll(/Page\$(\d{1,5})\b/g)) max = Math.max(max, Number(m[1]));
  }
  const showing = pagesFromShowingText(html);
  if (showing) max = Math.max(max, showing);
  return max > 0 ? max : undefined;
}

/** Pages implied by "Showing 1 to 100 of 412 entries" (or undefined). */
export function pagesFromShowingText(text: string): number | undefined {
  const m = text.match(/Showing\s+(\d[\d,]*)\s+to\s+(\d[\d,]*)\s+of\s+(\d[\d,]*)/i);
  if (!m) return undefined;
  const [from, to, total] = m.slice(1).map(s => Number(s.replace(/,/g, '')));
  const perPage = to - from + 1;
  return perPage > 0 && total > 0 ? Math.ceil(total / perPage) : undefined;
}
