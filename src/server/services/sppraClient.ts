import { maxFileBytes } from './ingestBudget.js';
import { reportNetworkOutcome, PASSIVE_SLOW_DOC_MS } from './networkMonitor.js';
import { createSslTolerantDispatcher, fetchWithDispatcher } from '../domain/tlsTransport.js';
import { isHtmlContent, withDownloadMeta, type DownloadedBuffer } from '../domain/fileUtils.js';
import { asErrorLike, httpStatusError, type ErrorLike } from '../../shared/errors.js';
import { isSppraTemplateNoticeLink } from '../../shared/documentUtils.js';
import { isForeignEpadsFile } from '../domain/sppraFileOwnership.js';

const SPPRA_API_BASE = 'https://apiprd.eprocure.gov.pk';
export const SPPRA_LIST_URL = `${SPPRA_API_BASE}/websiteportal/publicportal/1.0.0/api/v1/publicportal/getallpublictenders`;
export const SPPRA_DOCS_URL = `${SPPRA_API_BASE}/websiteportal/publicportal/1.0.0/api/v1/publicportal/getallpublisheddocumentdetailbypdid`;
export const SPPRA_DOWNLOAD_URL = `${SPPRA_API_BASE}/documentmanagementsystem/dmspublicapi/1.0.0/api/v1/dmspublicapi/downloadportalfilebyguid`;
const SPPRA_PORTAL_ORIGIN = 'https://portalsindh.eprocure.gov.pk';
const SPPRA_OFFICE_ID = 31640;

/**
 * One province on the shared EPADS public API (apiprd.eprocure.gov.pk). The `OfficeDetail` header
 * picks the province. `order` is how `getallpublictenders` sorts: Sindh newest deadline first, KP
 * oldest first (its open tenders sit on the last pages).
 */
export interface EpadsEnvironment {
  officeDetail: string;
  officeId: number;
  portalOrigin: string;
  region: string;
  defaultOrganization: string;
  order: 'deadline_desc' | 'deadline_asc';
}

export const SINDH_EPADS: EpadsEnvironment = {
  officeDetail: 'Sindh-PPRA-Dev',
  officeId: SPPRA_OFFICE_ID,
  portalOrigin: SPPRA_PORTAL_ORIGIN,
  region: 'Sindh',
  defaultOrganization: 'Sindh Public Procurement Regulatory Authority',
  order: 'deadline_desc'
};

export const KP_EPADS: EpadsEnvironment = {
  officeDetail: 'KPK-PPRA-Dev',
  officeId: 31603,
  portalOrigin: 'https://portalkp.eprocure.gov.pk',
  region: 'Khyber Pakhtunkhwa',
  defaultOrganization: 'Khyber Pakhtunkhwa Procurement (KPPRA)',
  order: 'deadline_asc'
};
const SPPRA_MAX_ATTEMPTS = 6;
const SPPRA_RETRY_DELAYS_MS = [100, 200, 400, 800, 1200] as const;

let sppraDispatcher = createSslTolerantDispatcher();

/**
 * Returns the active Undici dispatcher pool used by SPPRA API requests.
 */
export function getSppraDispatcher() {
  return sppraDispatcher;
}

function rotateSppraDispatcher(failedDispatcher: typeof sppraDispatcher): void {
  if (sppraDispatcher !== failedDispatcher) return;
  sppraDispatcher = createSslTolerantDispatcher();
  void failedDispatcher.close().catch(() => {});
}

export interface SppraRetryOptions {
  maxAttempts?: number;
  retryDelaysMs?: readonly number[];
}

function isRetryableSppraStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

function sleepWithAbort(ms: number, signal?: AbortSignal, abortMessage: string = 'Request aborted'): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new Error(abortMessage));
  }
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error(abortMessage));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

const SPPRA_PUBLIC_HEADERS: Record<string, string> = {
  accept: 'application/json, text/plain, */*',
  'accept-language': 'en-US,en;q=0.9',
  authorization: 'Basic YWRtaW46cHByYTEy',
  'content-type': 'application/json',
  officedetail: 'Sindh-PPRA-Dev',
  origin: SPPRA_PORTAL_ORIGIN,
  referer: `${SPPRA_PORTAL_ORIGIN}/`
};

/** Shape shared by SPPRA EPADS JSON responses; `data` varies per endpoint. */
export interface SppraEnvelope<D> {
  data?: D;
  success?: boolean;
  responseCode?: string | number;
  responseMessage?: unknown;
}

export async function fetchSppraJson<T>(
  url: string,
  payload: Record<string, unknown>,
  formatHttpError: (status: number) => string,
  opts?: SppraRetryOptions & { timeoutMs?: number; signal?: AbortSignal; abortMessage?: string; officeDetail?: string }
): Promise<T> {
  const headers = opts?.officeDetail
    ? { ...SPPRA_PUBLIC_HEADERS, officedetail: opts.officeDetail }
    : SPPRA_PUBLIC_HEADERS;
  const maxAttempts = Math.max(1, opts?.maxAttempts ?? SPPRA_MAX_ATTEMPTS);
  const retryDelays = opts?.retryDelaysMs ?? SPPRA_RETRY_DELAYS_MS;
  const timeoutMs = opts?.timeoutMs ?? 20000;
  const abortMessage = opts?.abortMessage ?? 'Request aborted';

  if (opts?.signal?.aborted) {
    throw new Error(abortMessage);
  }

  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (opts?.signal?.aborted) {
      throw new Error(abortMessage);
    }

    const attemptDispatcher = sppraDispatcher;
    const controller = new AbortController();
    const onParentAbort = () => controller.abort();
    if (opts?.signal) {
      opts.signal.addEventListener('abort', onParentAbort, { once: true });
    }
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetchWithDispatcher(
        url,
        {
          method: 'POST',
          headers,
          signal: controller.signal,
          body: JSON.stringify(payload)
        },
        attemptDispatcher
      );

      if (!res.ok) {
        // Drain error body so Undici recycles/closes the socket cleanly on transient WSO2 500s.
        if (typeof res.text === 'function') {
          await res.text().catch(() => '');
        }
        const err: ErrorLike = httpStatusError(formatHttpError(res.status), res.status);
        lastError = err;

        if (!isRetryableSppraStatus(res.status) || attempt >= maxAttempts || opts?.signal?.aborted) {
          throw err;
        }
      } else {
        return (await res.json()) as T;
      }
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      if (opts?.signal?.aborted) {
        throw new Error(abortMessage, { cause: errCaught });
      }
      if (typeof err?.statusCode === 'number' && !isRetryableSppraStatus(err.statusCode)) {
        throw err;
      }
      lastError = err;
      if (attempt >= maxAttempts) {
        throw err;
      }
    } finally {
      clearTimeout(timer);
      if (opts?.signal) {
        opts.signal.removeEventListener('abort', onParentAbort);
      }
    }

    rotateSppraDispatcher(attemptDispatcher);
    const delayIdx = Math.min(attempt - 1, Math.max(0, retryDelays.length - 1));
    const delayMs = retryDelays.length > 0 ? retryDelays[delayIdx] : 0;
    await sleepWithAbort(delayMs, opts?.signal, abortMessage);
  }

  throw lastError;
}

export interface SppraPublishedDocRecord {
  dmS_FileID?: number | null;
  dmS_FileGUID?: string | null;
  documentTemplateName?: string | null;
  displayName?: string | null;
  isCorrigendum?: number | boolean | null;
  /** The tender the file was published under, when the reply names it. */
  publishedDocumentID?: number | string | null;
}

export interface SppraDownloadFileParams {
  fileId: number;
  guid: string;
  label?: string;
}

/**
 * Builds a synthetic HTTPS URL representing a Sindh SPPRA DMS file downloadable via
 * `downloadportalfilebyguid` POST API.
 */
export function buildSppraDownloadUrl(fileId: number, guid: string, label?: string): string {
  const url = new URL(SPPRA_DOWNLOAD_URL);
  url.searchParams.set('id', String(fileId));
  url.searchParams.set('guid', guid.trim());
  if (label && label.trim()) {
    url.searchParams.set('name', label.trim());
  }
  return url.toString();
}

/**
 * Parses a synthetic Sindh SPPRA DMS download URL back into `{ fileId, guid, label }`.
 */
export function parseSppraDownloadUrl(rawUrl: string): SppraDownloadFileParams | null {
  if (!rawUrl || !rawUrl.includes('downloadportalfilebyguid')) return null;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (parsed.protocol !== 'https:') return null;
    if (host !== 'eprocure.gov.pk' && !host.endsWith('.eprocure.gov.pk')) return null;
    if (!parsed.pathname.toLowerCase().includes('downloadportalfilebyguid')) return null;
    const idStr = parsed.searchParams.get('id');
    const guid = parsed.searchParams.get('guid')?.trim();
    const label = parsed.searchParams.get('name')?.trim() || undefined;
    const fileId = idStr ? Number(idStr) : NaN;
    if (!Number.isFinite(fileId) || fileId <= 0 || !guid) return null;
    return { fileId, guid, label };
  } catch {
    return null;
  }
}

export function isSppraDownloadUrl(rawUrl: string): boolean {
  return parseSppraDownloadUrl(rawUrl) !== null;
}

/**
 * True for the "Tender Notice" link older scans built from the listing's documentId, which is the
 * shared document template ID, not the tender's file (it downloads an unrelated 2024 upload or fails).
 * Published documents carry their own labels, so this label marks only those links.
 */
export function isSppraTemplateNoticeUrl(rawUrl: string): boolean {
  return isSppraTemplateNoticeLink(rawUrl);
}

/**
 * Extracts `publishedDocumentID` from a SPPRA tender `direct_url` (`.../#/?tender=...&pdid=717150`).
 */
export function extractSppraPublishedDocId(directUrl?: string | null): number | null {
  if (!directUrl) return null;
  const match = directUrl.match(/[?&]pdid=(\d+)/i);
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isFinite(id) && id > 0 ? id : null;
}

/**
 * Turns a published-documents reply into download URLs, keeping only the tender's own files: a
 * record naming another `publishedDocumentID`, or a file uploaded long before the tender was
 * published (`isForeignEpadsFile`), belongs to another tender and is left out.
 */
export function publishedDocsToUrls(
  list: SppraPublishedDocRecord[],
  publishedDocumentId: number,
  publishDate?: string | null
): { urls: string[]; foreign: number } {
  const urls: string[] = [];
  const seen = new Set<string>();
  let foreign = 0;
  for (const item of list) {
    const fileId = Number(item.dmS_FileID);
    const guid = (item.dmS_FileGUID || '').trim();
    if (!Number.isFinite(fileId) || fileId <= 0 || !guid) continue;
    const ownerPdid = Number(item.publishedDocumentID);
    if (
      (Number.isFinite(ownerPdid) && ownerPdid > 0 && ownerPdid !== publishedDocumentId) ||
      isForeignEpadsFile(guid, publishDate)
    ) {
      foreign++;
      continue;
    }
    const isCorr = item.isCorrigendum === 1 || item.isCorrigendum === true;
    const rawLabel = (item.displayName || item.documentTemplateName || '').trim();
    const label = isCorr
      ? rawLabel && /corrigendum/i.test(rawLabel)
        ? rawLabel
        : 'Corrigendum'
      : rawLabel || 'Standard Bidding Document';
    const u = buildSppraDownloadUrl(fileId, guid, label);
    if (!seen.has(u)) {
      seen.add(u);
      urls.push(u);
    }
  }
  return { urls, foreign };
}

/**
 * Fetches PA Published Documents (Standard Bidding Document, Corrigenda, BOQ, etc.)
 * for a Sindh SPPRA tender by its `publishedDocumentID`. Pass the tender's `publishDate` so files
 * that belong to other tenders are left out (`publishedDocsToUrls`).
 */
export async function fetchSppraPublishedDocuments(
  publishedDocumentId: number,
  timeoutMs: number = 15000,
  retryOptions?: SppraRetryOptions,
  env: EpadsEnvironment = SINDH_EPADS,
  publishDate?: string | null
): Promise<string[]> {
  if (!Number.isFinite(publishedDocumentId) || publishedDocumentId <= 0) return [];
  const json = await fetchSppraJson<SppraEnvelope<SppraPublishedDocRecord[]>>(
    SPPRA_DOCS_URL,
    {
      Id: publishedDocumentId,
      loggedInUserID: 1,
      loggedInUserOfficeID: 1
    },
    status => `SPPRA published docs HTTP ${status} for pdid=${publishedDocumentId}`,
    {
      timeoutMs,
      maxAttempts: retryOptions?.maxAttempts,
      retryDelaysMs: retryOptions?.retryDelaysMs,
      officeDetail: env.officeDetail
    }
  );
  const list: SppraPublishedDocRecord[] = Array.isArray(json?.data) ? json.data : [];
  const { urls, foreign } = publishedDocsToUrls(list, publishedDocumentId, publishDate);
  if (foreign > 0) {
    console.warn(
      `[EPADS ${env.region}] Left out ${foreign} file(s) of other tenders from pdid=${publishedDocumentId}.`
    );
  }
  return urls;
}

/**
 * Downloads a Sindh SPPRA DMS file via `downloadportalfilebyguid` POST API, decodes its
 * base64 payload into a raw `Buffer`, and attaches `contentType` and `contentDisposition`
 * metadata compatible with `dossierManager` and `tenderAnalysis`.
 */
export async function downloadSppraFileBuffer(
  rawUrl: string,
  options?: {
    signal?: AbortSignal;
    maxBytes?: number;
    timeoutMs?: number;
    maxAttempts?: number;
    retryDelaysMs?: readonly number[];
  }
): Promise<DownloadedBuffer> {
  const params = parseSppraDownloadUrl(rawUrl);
  if (!params) {
    throw new Error(`Invalid SPPRA download URL: ${rawUrl}`);
  }
  if (options?.signal?.aborted) {
    throw new Error('File download aborted');
  }

  const timeoutMs = options?.timeoutMs ?? 45000;
  const limitBytes = options?.maxBytes ?? maxFileBytes();
  const startedAt = Date.now();

  const json = await fetchSppraJson<SppraEnvelope<{ bytes?: unknown; fileName?: string; contentType?: string }>>(
    SPPRA_DOWNLOAD_URL,
    {
      loggedInUserOfficeID: SPPRA_OFFICE_ID,
      loggedInUserID: 1,
      ID: params.fileId,
      idsList: params.guid
    },
    status => `SPPRA file download HTTP ${status}`,
    {
      timeoutMs,
      signal: options?.signal,
      maxAttempts: options?.maxAttempts,
      retryDelaysMs: options?.retryDelaysMs,
      abortMessage: 'File download aborted'
    }
  );

  const base64Bytes = json?.data?.bytes;
  if (typeof base64Bytes !== 'string' || base64Bytes.length < 16) {
    const serverMsg = typeof json?.responseMessage === 'string' ? json.responseMessage.trim() : '';
    const err: Error & { permanent?: boolean } = new Error(
      `SPPRA DMS returned empty file payload for file ID ${params.fileId}${serverMsg ? `: ${serverMsg.slice(0, 140)}` : ''}`
    );
    if (
      json?.success === false &&
      (String(json?.responseCode ?? '') === '03' || /not a valid base-?64/i.test(serverMsg))
    ) {
      err.permanent = true;
    }
    throw err;
  }

  const buf = Buffer.from(base64Bytes, 'base64');
  if (buf.length > limitBytes) {
    throw new Error(`File too large (${(buf.length / 1024 / 1024).toFixed(1)} MB)`);
  }

  const contentType = (json?.data?.contentType || 'application/pdf').trim();
  if (buf.length === 0 || isHtmlContent(buf, contentType)) {
    throw new Error(`Downloaded SPPRA DMS file ${params.fileId} is HTML or empty, not a valid document`);
  }

  reportNetworkOutcome('apiprd.eprocure.gov.pk', true, {
    durationMs: Date.now() - startedAt,
    slowThresholdMs: PASSIVE_SLOW_DOC_MS
  });

  const fileName = (json?.data?.fileName || '').trim();
  return withDownloadMeta(buf, {
    contentType,
    contentDisposition: fileName ? `attachment; filename="${fileName.replace(/"/g, '')}"` : undefined
  });
}
