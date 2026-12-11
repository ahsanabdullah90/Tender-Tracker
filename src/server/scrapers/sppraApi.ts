import { RawScrapedItem, ScrapeResult } from './parserHelpers.js';
import { PortalDefinition } from '../domain/portalList.js';
import { parseDateString, formatClosingDate } from '../domain/dateParser.js';
import {
  SPPRA_LIST_URL,
  SINDH_EPADS,
  type EpadsEnvironment,
  type SppraRetryOptions,
  fetchSppraJson,
  type SppraEnvelope
} from '../services/sppraClient.js';
import { CLOSED_STATUS_RE, resolvePaginationMaxPages, KnownTenderStopEntry } from './scraperUtils.js';
import { asErrorLike } from '../../shared/errors.js';
import { endOfPktDayMs } from '../../shared/pktDate.js';

export {
  SPPRA_API_BASE,
  SPPRA_LIST_URL,
  SPPRA_DOCS_URL,
  SPPRA_DOWNLOAD_URL,
  SPPRA_PORTAL_ORIGIN,
  SPPRA_OFFICE_ID,
  SPPRA_MAX_ATTEMPTS,
  SPPRA_RETRY_DELAYS_MS,
  SPPRA_PUBLIC_HEADERS,
  getSppraDispatcher,
  buildSppraDownloadUrl,
  parseSppraDownloadUrl,
  isSppraDownloadUrl,
  isSppraTemplateNoticeUrl,
  extractSppraPublishedDocId,
  fetchSppraPublishedDocuments,
  downloadSppraFileBuffer
} from '../services/sppraClient.js';
export type { SppraRetryOptions, SppraPublishedDocRecord, SppraDownloadFileParams } from '../services/sppraClient.js';

export const SPPRA_DEFAULT_PAGE_SIZE = 50;

export interface SppraTenderRecord {
  publishedDocumentID?: number;
  tR_DocumentTemplateID?: number;
  procurementPlansDetailID?: number;
  name?: string | null;
  description?: string | null;
  documentId?: number | null;
  documentGUID?: string | null;
  ppraTenderNumber?: string | null;
  tenderNumber?: string | null;
  tenderNumbers?: string | null;
  publishDate?: string | null;
  lastSubmissionDate?: string | null;
  bidOpeningDate?: string | null;
  bidValidityDate?: string | null;
  departmentName?: string | null;
  statusName?: string | null;
  location?: string | null;
  procurementCategory?: string | null;
  estimatedCost?: string | number | null;
  procurementMethod?: string | null;
  procurementProcedure?: string | null;
}

function parseSppraIsoDate(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const s = String(raw).trim();
  if (!s || s.startsWith('0001-01-01')) return undefined;
  // SPPRA returns local Pakistan Standard Time (UTC+05:00) timestamps without timezone suffix
  return parseDateString(s) ?? undefined;
}

function formatEstimatedCostPkr(raw?: string | number | null): string | undefined {
  if (raw === null || raw === undefined || raw === '') return undefined;
  const num = Number(String(raw).replace(/,/g, '').trim());
  if (!Number.isFinite(num) || num <= 0) return undefined;
  if (num >= 1_000_000) {
    const m = (num / 1_000_000).toFixed(2).replace(/\.00$/, '');
    return `PKR ${m}M (${num.toLocaleString('en-US')})`;
  }
  return `PKR ${num.toLocaleString('en-US')}`;
}

/**
 * Maps a single raw SPPRA EPADS JSON record into a normalized `ScrapedTender`.
 * Returns `null` for non-open (closed/cancelled/completed) or malformed records.
 */
export function mapSppraRecordToScrapedTender(
  record: SppraTenderRecord,
  env: EpadsEnvironment = SINDH_EPADS
): RawScrapedItem | null {
  const title = (record.name || '').replace(/\s+/g, ' ').trim();
  if (!title || title.length < 4) return null;

  const statusName = (record.statusName || '').trim();
  if (statusName && CLOSED_STATUS_RE.test(statusName)) {
    return null;
  }

  const referenceNo =
    (record.tenderNumbers || record.tenderNumber || record.ppraTenderNumber || '').trim() || undefined;
  const organization = (record.departmentName || '').replace(/\s+/g, ' ').trim() || env.defaultOrganization;

  const rawLocation = (record.location || '').replace(/\s+/g, ' ').trim();
  const regionWord = env.region.split(' ')[0].toLowerCase();
  const location = rawLocation
    ? rawLocation.toLowerCase().includes(regionWord)
      ? rawLocation
      : `${rawLocation}, ${env.region}`
    : `${env.region}, Pakistan`;

  const publishDate = parseSppraIsoDate(record.publishDate);
  const closingDate = parseSppraIsoDate(record.lastSubmissionDate);

  const pdid = Number(record.publishedDocumentID);
  const queryParts: string[] = [];
  if (referenceNo) queryParts.push(`tender=${encodeURIComponent(referenceNo)}`);
  if (Number.isFinite(pdid) && pdid > 0) queryParts.push(`pdid=${pdid}`);
  const directUrl = queryParts.length > 0 ? `${env.portalOrigin}/#/?${queryParts.join('&')}` : `${env.portalOrigin}/#/`;

  // The listing's documentId/documentGUID point at the shared document template (always equal to
  // tR_DocumentTemplateID), not this tender's file: the DMS answers with an unrelated 2024 upload or a
  // Base-64 error. Real files come from the published-documents API via the pdid detail job.

  const descParts: string[] = [];
  if (record.description && record.description.trim()) {
    descParts.push(record.description.trim());
  } else {
    descParts.push(title);
  }
  const metaParts: string[] = [];
  if (referenceNo) metaParts.push(`Ref: ${referenceNo}`);
  if (organization) metaParts.push(`Department: ${organization}`);
  if (rawLocation) metaParts.push(`Location: ${location}`);
  const costLabel = formatEstimatedCostPkr(record.estimatedCost);
  if (costLabel) metaParts.push(`Estimated Cost: ${costLabel}`);
  if (closingDate) metaParts.push(`Closing: ${formatClosingDate(closingDate) || closingDate}`);
  if (record.procurementMethod) metaParts.push(`Method: ${record.procurementMethod}`);
  if (record.procurementProcedure) metaParts.push(`Procedure: ${record.procurementProcedure}`);

  const description =
    metaParts.length > 0 ? `${descParts.join(' — ')} | ${metaParts.join(' • ')}` : descParts.join(' — ');

  return {
    title,
    organization,
    referenceNo,
    publishDate,
    closingDate,
    location,
    directUrl,
    description
  };
}

/**
 * Fetches one page of public tenders from the EPADS JSON API for one province (`env`).
 */
export async function fetchSppraTendersPage(
  pageNumber: number = 1,
  pageSize: number = SPPRA_DEFAULT_PAGE_SIZE,
  timeoutMs: number = 20000,
  retryOptions?: SppraRetryOptions,
  env: EpadsEnvironment = SINDH_EPADS
): Promise<{ totalRecords: number; records: SppraTenderRecord[] }> {
  const json = await fetchSppraJson<SppraEnvelope<{ records?: SppraTenderRecord[]; totalRecords?: number }>>(
    SPPRA_LIST_URL,
    {
      pagination: {
        pageNumber: String(pageNumber),
        pageSize: String(pageSize),
        orderBy: '',
        orderByColumnName: '',
        approvalStatusID: 0,
        refTypeID: 0
      },
      filter: {
        sortOrder: '',
        activityStatus: null,
        keywords: '',
        tenderNo: '',
        departmentName: null,
        dateOfAdvertisement: null,
        closingDate: null,
        selectedWorth: null
      },
      loggedInUserID: 1,
      loggedInUserOfficeID: env.officeId
    },
    status => `${env === SINDH_EPADS ? 'SPPRA' : `EPADS ${env.region}`} API HTTP ${status} on page ${pageNumber}`,
    {
      timeoutMs,
      maxAttempts: retryOptions?.maxAttempts,
      retryDelaysMs: retryOptions?.retryDelaysMs,
      officeDetail: env.officeDetail
    }
  );
  const records: SppraTenderRecord[] = Array.isArray(json?.data?.records) ? json.data.records : [];
  const totalRecords = Number(json?.data?.totalRecords ?? records.length) || records.length;
  return { totalRecords, records };
}

/**
 * Scrapes one province's EPADS public tender list until a page holds no open tender
 * (`lastSubmissionDate` before today PKT). Sindh sorts newest deadline first, so it reads from page 1;
 * KP sorts oldest first, so it reads backwards from the last page. Known-page early stopping is
 * bypassed because the order is by deadline, not by publish date. `pagesAvailable` equals
 * `pagesScanned` when the open window was read to its end, and is one more when the page cap stopped it.
 */
export async function scrapeSppraPortal(
  portal: PortalDefinition,
  options?: {
    depth?: 'quick' | 'deep';
    knownMap?: Map<string, KnownTenderStopEntry> | null;
    nowMs?: number;
    timeoutMs?: number;
    maxAttempts?: number;
    retryDelaysMs?: readonly number[];
    env?: EpadsEnvironment;
  }
): Promise<ScrapeResult> {
  const env = options?.env ?? SINDH_EPADS;
  const depth = options?.depth === 'deep' ? 'deep' : 'quick';
  const maxPages = resolvePaginationMaxPages(portal, depth, 12);
  const nowMs = options?.nowMs ?? Date.now();
  const timeoutMs = options?.timeoutMs ?? 20000;
  const retry = { maxAttempts: options?.maxAttempts, retryDelaysMs: options?.retryDelaysMs };

  const allItems: RawScrapedItem[] = [];
  const seenKeys = new Set<string>();
  let pagesScanned = 0;
  let reachedEnd = false;

  // Oldest-first lists start at the last page: page 1 only tells how many pages there are.
  let firstPage: { totalRecords: number; records: SppraTenderRecord[] } | null = null;
  let pageOrder: number[];
  if (env.order === 'deadline_asc') {
    firstPage = await fetchSppraTendersPage(1, SPPRA_DEFAULT_PAGE_SIZE, timeoutMs, retry, env);
    const lastPage = Math.max(1, Math.ceil(firstPage.totalRecords / SPPRA_DEFAULT_PAGE_SIZE));
    pageOrder = Array.from({ length: Math.min(maxPages, lastPage) }, (_, i) => lastPage - i);
    if (lastPage !== 1) firstPage = null;
    reachedEnd = lastPage <= maxPages;
  } else {
    pageOrder = Array.from({ length: maxPages }, (_, i) => i + 1);
  }

  for (const page of pageOrder) {
    let records: SppraTenderRecord[];
    try {
      records =
        firstPage?.records ??
        (await fetchSppraTendersPage(page, SPPRA_DEFAULT_PAGE_SIZE, timeoutMs, retry, env)).records;
      firstPage = null;
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      if (pagesScanned > 0) {
        console.warn(
          `[EPADS ${env.region}] Stopping pagination on page ${page} after collecting ${allItems.length} item(s): ${err?.message || err}`
        );
        reachedEnd = false;
        break;
      }
      throw err;
    }
    pagesScanned++;
    if (records.length === 0) {
      reachedEnd = true;
      break;
    }

    let datedOnPage = 0;
    let openDatedOnPage = 0;

    for (const rec of records) {
      const rawCloseIso = parseSppraIsoDate(rec.lastSubmissionDate);
      const closeMs = rawCloseIso ? endOfPktDayMs(rawCloseIso) : NaN;
      if (Number.isFinite(closeMs)) {
        datedOnPage++;
        if (closeMs >= nowMs) {
          openDatedOnPage++;
        } else {
          continue;
        }
      }

      const mapped = mapSppraRecordToScrapedTender(rec, env);
      if (!mapped) continue;
      const key = (mapped.referenceNo || mapped.directUrl || mapped.title).toLowerCase();
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);

      allItems.push(mapped);
    }

    if (datedOnPage > 0 && openDatedOnPage === 0) {
      reachedEnd = true;
      break;
    }
    if (env.order === 'deadline_desc' && records.length < SPPRA_DEFAULT_PAGE_SIZE) {
      reachedEnd = true;
      break;
    }
  }

  return {
    items: allItems,
    hitlRequired: false,
    pagesScanned,
    pagesAvailable: reachedEnd ? pagesScanned : pagesScanned + 1
  };
}
