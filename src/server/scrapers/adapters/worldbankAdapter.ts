import { isDownloadableCandidateUrl } from '../../../shared/documentUtils.js';
import { endOfPktDayMs } from '../../../shared/pktDate.js';
import type { BidBrief, ScanDepth } from '../../../shared/types.js';
import { parseDateString } from '../../domain/dateParser.js';
import { isWorldBankDetailDiscoveryUrl } from '../../domain/detailDiscovery.js';
import type { PortalDefinition } from '../../domain/portalList.js';
import { isValidReferenceNo } from '../../domain/referenceNo.js';
import { reportNetworkOutcome, PASSIVE_SLOW_HTML_MS } from '../../services/networkMonitor.js';
import { RawScrapedItem, ScrapeResult, isNonBidEvaluationOrPlanTitle } from '../parserHelpers.js';
import {
  isAuctionOrDisposalTender,
  resolvePaginationMaxPages,
  shouldEarlyStopKnownPage,
  type KnownTenderStopEntry
} from '../scraperUtils.js';
import type { AdapterFieldUpdates, DetailEnrichmentResult, PortalAdapter } from './types.js';
import { asErrorLike, errorFields, httpStatusError } from '../../../shared/errors.js';

export const WORLDBANK_API_BASE = 'https://search.worldbank.org/api/v2/procnotices';
export const WORLDBANK_DETAIL_BASE = 'https://projects.worldbank.org/en/projects-operations/procurement-detail';
export const WORLDBANK_PAGE_SIZE = 50;

export interface WorldBankNoticeRecord {
  id?: string | null;
  notice_type?: string | null;
  notice_status?: string | null;
  noticedate?: string | null;
  submission_deadline_date?: string | null;
  submission_deadline_time?: string | null;
  project_ctry_name?: string | null;
  project_id?: string | null;
  project_name?: string | null;
  bid_reference_no?: string | null;
  bid_description?: string | null;
  procurement_group?: string | null;
  procurement_method_code?: string | null;
  procurement_method_name?: string | null;
  contact_organization?: string | null;
  contact_address?: string | null;
  contact_web_url?: string | null;
  notice_text?: string | null;
}

const WORLDBANK_TRANSIENT_STATUSES = new Set([429, 500, 502, 503, 504]);

const PK_LOCATIONS: ReadonlyArray<[RegExp, string]> = [
  [/\bislamabad\b/i, 'Islamabad'],
  [/\bkarachi\b/i, 'Karachi'],
  [/\blahore\b/i, 'Lahore'],
  [/\bpeshawar\b/i, 'Peshawar'],
  [/\bquetta\b/i, 'Quetta'],
  [/\bmultan\b/i, 'Multan'],
  [/\bfaisalabad\b/i, 'Faisalabad'],
  [/\brawalpindi\b/i, 'Rawalpindi'],
  [/\bhyderabad\b/i, 'Hyderabad'],
  [/\bsukkur\b/i, 'Sukkur'],
  [/\bgilgit\b/i, 'Gilgit'],
  [/\bmuzaffarabad\b/i, 'Muzaffarabad'],
  [/\bsindh\b/i, 'Sindh'],
  [/\bpunjab\b/i, 'Punjab'],
  [/\bbalochistan\b/i, 'Balochistan'],
  [/\bkhyber\s+pakhtunkhwa\b|\bkpk?\b/i, 'Khyber Pakhtunkhwa']
];

function cleanText(val?: string | null): string {
  return typeof val === 'string' ? val.replace(/\s+/g, ' ').trim() : '';
}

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

/**
 * Extracts a canonical World Bank notice ID (`OP...`) from its procurement-detail URL.
 */
export function extractWorldBankNoticeId(url?: string | null): string | null {
  if (!url) return null;
  const m = url.match(/\/procurement-detail\/(OP\d+)/i);
  return m ? m[1].toUpperCase() : null;
}

/**
 * Filters World Bank procurement notices strictly to active Pakistan firm-level opportunities
 * (excluding Individual Consultants, Contract Awards, GPNs, Cancelled/Closed notices, and other countries).
 */
export function isWorldBankFirmNotice(rec: WorldBankNoticeRecord): boolean {
  const ctry = cleanText(rec.project_ctry_name);
  if (ctry && !/pakistan/i.test(ctry)) return false;

  const status = cleanText(rec.notice_status);
  if (/\b(?:cancel(?:led|ed)?|closed|awarded|expired)\b/i.test(status)) return false;

  const type = cleanText(rec.notice_type);
  if (/\b(?:contract\s+award|general\s+procurement\s+notice|cancel(?:led|ed)?)\b/i.test(type)) return false;

  const methodCode = cleanText(rec.procurement_method_code).toUpperCase();
  const methodName = cleanText(rec.procurement_method_name);
  const refNo = cleanText(rec.bid_reference_no);
  if (methodCode === 'INDV' || /individual\s+consultant/i.test(methodName) || /-INDV\b/i.test(refNo)) {
    return false;
  }

  return true;
}

/**
 * Converts World Bank API date + optional `HH:MM` deadline time into a PKT ISO string.
 */
export function parseWorldBankDeadline(deadlineDate?: string | null, deadlineTime?: string | null): string | null {
  const rawDate = cleanText(deadlineDate);
  if (!rawDate) return null;

  const ymdMatch = rawDate.match(/^(\d{4}-\d{2}-\d{2})/);
  if (!ymdMatch) {
    return parseDateString(rawDate);
  }
  const ymd = ymdMatch[1];

  let timeStr = '17:00';
  const rawTime = cleanText(deadlineTime);
  const timeMatch = rawTime.match(/^(\d{1,2}):(\d{2})/);
  if (timeMatch) {
    const h = Number(timeMatch[1]);
    const min = Number(timeMatch[2]);
    if (
      Number.isFinite(h) &&
      Number.isFinite(min) &&
      h >= 0 &&
      h <= 23 &&
      min >= 0 &&
      min <= 59 &&
      !(h === 0 && min === 0)
    ) {
      timeStr = `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
    }
  }

  const parsed = new Date(`${ymd}T${timeStr}:00+05:00`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

/**
 * Infers a Pakistani city/province location label from organization, address, or project title.
 */
export function extractWorldBankLocation(
  address?: string | null,
  org?: string | null,
  projectName?: string | null
): string {
  const combined = [cleanText(address), cleanText(org), cleanText(projectName)].filter(Boolean).join(' ');
  for (const [rx, label] of PK_LOCATIONS) {
    if (rx.test(combined)) {
      return `${label}, Pakistan`;
    }
  }
  return 'Pakistan';
}

/**
 * Cleans HTML markup & entities inside `notice_text` into plain searchable prose capped at 16,000 chars.
 */
export function cleanWorldBankNoticeText(html?: string | null): string {
  if (!html) return '';
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\s*(?:br|\/p|\/div|\/li|\/tr|\/h[1-6])\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#(?:39|x27);/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim()
    .slice(0, 16_000);
}

/**
 * Extracts unique downloadable document URLs embedded inside World Bank notice text or contact URL.
 */
export function extractWorldBankNoticeAttachments(html?: string | null, contactWebUrl?: string | null): string[] {
  const seen = new Set<string>();
  const addCandidate = (raw: string) => {
    const cleaned = raw.trim().replace(/[),.;]+$/, '');
    if (!/^https?:\/\//i.test(cleaned)) return;
    if (!isDownloadableCandidateUrl(cleaned)) return;
    seen.add(cleaned);
  };

  if (html) {
    const cleanHtml = html.replace(/&(?:nbsp|lt|gt|quot|#39|#x27);/gi, ' ').replace(/&amp;/gi, '&');
    const urlMatches = cleanHtml.match(/https?:\/\/[^\s"'<>]+/gi) || [];
    for (const m of urlMatches) addCandidate(m);
  }
  if (contactWebUrl) {
    addCandidate(contactWebUrl);
  }
  return Array.from(seen);
}

/**
 * Maps one World Bank API `procnotices` record to a normalized `RawScrapedItem`,
 * filtering non-Pakistan, Individual Consultant, or already-expired rows.
 */
export function mapWorldBankRecordToScrapedItem(
  rec: WorldBankNoticeRecord,
  nowMs: number = Date.now()
): RawScrapedItem | null {
  const noticeId = cleanText(rec.id).toUpperCase();
  if (!noticeId || !isWorldBankFirmNotice(rec)) return null;

  const title = cleanText(rec.bid_description || rec.project_name);
  if (title.length <= 5 || isAuctionOrDisposalTender(title) || isNonBidEvaluationOrPlanTitle(title)) {
    return null;
  }

  const closingDate = parseWorldBankDeadline(rec.submission_deadline_date, rec.submission_deadline_time);
  if (closingDate) {
    const closingEnd = endOfPktDayMs(closingDate);
    if (Number.isFinite(closingEnd) && closingEnd < nowMs) {
      return null;
    }
  }

  const publishDate = parseDateString(cleanText(rec.noticedate)) || undefined;
  const directUrl = `${WORLDBANK_DETAIL_BASE}/${encodeURIComponent(noticeId)}`;
  const rawRef = cleanText(rec.bid_reference_no);
  const referenceNo = rawRef && isValidReferenceNo(rawRef) ? rawRef : noticeId;
  const organization = cleanText(rec.contact_organization) || 'World Bank Funded Project (Pakistan)';
  const location = extractWorldBankLocation(rec.contact_address, rec.contact_organization, rec.project_name);
  const noticeType = cleanText(rec.notice_type);
  const isCorrigendum = /\b(?:corrigendum|addendum|amendment|extension)\b/i.test(`${noticeType} ${title}`) || undefined;
  const textSnippet = cleanWorldBankNoticeText(rec.notice_text).slice(0, 260);
  const description = [cleanText(rec.project_name), cleanText(rec.procurement_method_name), textSnippet]
    .filter(Boolean)
    .join(' | ')
    .slice(0, 400);

  return {
    referenceNo,
    title,
    organization,
    location,
    directUrl,
    publishDate,
    closingDate,
    description,
    isCorrigendum,
    attachmentUrls: extractWorldBankNoticeAttachments(rec.notice_text, rec.contact_web_url)
  };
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
