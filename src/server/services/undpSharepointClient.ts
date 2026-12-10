import https from 'https';
import { isUndpSharepointDownloadUrl } from '../../shared/documentUtils.js';
import { sslTolerantAgent, mergeCookieHeaders } from '../domain/tlsTransport.js';
import { isHtmlContent, withDownloadMeta, type DownloadedBuffer } from '../domain/fileUtils.js';
import { maxFileBytes } from './ingestBudget.js';
import { reportNetworkOutcome, PASSIVE_SLOW_DOC_MS } from './networkMonitor.js';

export const UNDP_SHAREPOINT_ORIGIN = 'https://undp.sharepoint.com';
export const UNDP_DOCS_PUBLIC_SITE = '/sites/Docs-Public';
export const UNDP_DEFAULT_SHARE_URL =
  'https://undp.sharepoint.com/:f:/s/Docs-Public/Ej0xTIhAuoZGr2MQnl3LcVMBYpIajxUk8mAyieFewxB7nQ?e=oK2ob7';

const FEDAUTH_CACHE_TTL_MS = 15 * 60 * 1000;
const fedAuthCache = new Map<string, { cookie: string; expiresAt: number }>();

const DOC_EXTENSION_RE = /\.(pdf|docx?|xlsx?|zip|jpe?g|png|webp)$/i;

export function clearUndpSharepointCacheForTests(): void {
  fedAuthCache.clear();
}

export interface UndpSharepointDownloadParams {
  sourceUrl: string;
  shareUrl: string;
}

/**
 * Parses a synthetic UNDP SharePoint download URL into `{ sourceUrl, shareUrl }`.
 */
export function parseUndpSharepointDownloadUrl(rawUrl: string): UndpSharepointDownloadParams | null {
  if (!isUndpSharepointDownloadUrl(rawUrl)) return null;
  try {
    const parsed = new URL(rawUrl);
    const sourceUrl = parsed.searchParams.get('SourceUrl')?.trim();
    if (!sourceUrl || !sourceUrl.startsWith('/')) return null;
    const shareUrl = parsed.searchParams.get('share')?.trim() || UNDP_DEFAULT_SHARE_URL;
    return { sourceUrl, shareUrl };
  } catch {
    return null;
  }
}

/**
 * Builds an authenticated-via-anonymous-share download URL handled by `downloadUndpSharepointFileBuffer`.
 */
export function buildUndpSharepointDownloadUrl(fileRef: string, shareBootstrapUrl?: string | null): string {
  const url = new URL(`${UNDP_SHAREPOINT_ORIGIN}${UNDP_DOCS_PUBLIC_SITE}/_layouts/15/download.aspx`);
  url.searchParams.set('SourceUrl', fileRef);
  url.searchParams.set('share', (shareBootstrapUrl || UNDP_DEFAULT_SHARE_URL).trim());
  return url.toString();
}

interface RawHttpResult {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

function requestSharepointHttps(
  targetUrl: string,
  options: {
    method?: 'GET' | 'POST';
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
    maxBytes?: number;
    signal?: AbortSignal;
  } = {}
): Promise<RawHttpResult> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      return reject(new Error('File download aborted'));
    }

    let parsed: URL;
    try {
      parsed = new URL(targetUrl);
    } catch {
      return reject(new Error(`Invalid UNDP SharePoint URL: ${targetUrl}`));
    }
    if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'undp.sharepoint.com') {
      return reject(new Error(`Untrusted UNDP SharePoint host: ${parsed.hostname}`));
    }

    const reqHeaders: Record<string, string> = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      ...options.headers
    };
    if (options.body !== undefined) {
      reqHeaders['Content-Length'] = String(Buffer.byteLength(options.body));
    }

    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      if (options.signal) {
        options.signal.removeEventListener('abort', onAbort);
      }
      fn();
    };

    const req = https.request(
      {
        hostname: parsed.hostname,
        port: 443,
        path: `${parsed.pathname}${parsed.search}`,
        method: options.method || 'GET',
        headers: reqHeaders,
        family: 4,
        agent: sslTolerantAgent,
        timeout: options.timeoutMs ?? 12000
      },
      res => {
        const chunks: Buffer[] = [];
        let receivedBytes = 0;
        const limitBytes = options.maxBytes ?? 0;

        res.on('data', (chunk: Buffer) => {
          const bufChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          receivedBytes += bufChunk.length;
          if (limitBytes > 0 && receivedBytes > limitBytes) {
            req.destroy();
            finish(() => reject(new Error(`File download exceeded maximum size limit (${limitBytes} bytes)`)));
            return;
          }
          chunks.push(bufChunk);
        });

        res.on('end', () => {
          finish(() => {
            if (res.complete === false) {
              return reject(new Error('UNDP SharePoint response truncated before completion'));
            }
            resolve({
              status: res.statusCode || 0,
              headers: res.headers as Record<string, string | string[] | undefined>,
              body: Buffer.concat(chunks)
            });
          });
        });
        res.on('aborted', () => finish(() => reject(new Error('UNDP SharePoint response aborted'))));
        res.on('error', err => finish(() => reject(err)));
      }
    );

    const onAbort = () => {
      req.destroy();
      finish(() => reject(new Error('File download aborted')));
    };
    if (options.signal) {
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    req.on('error', err => finish(() => reject(err)));
    req.on('timeout', () => {
      req.destroy();
      finish(() => reject(new Error('UNDP SharePoint request timed out')));
    });

    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

async function resolveAnonymousFedAuthCookie(
  shareBootstrapUrl: string,
  options?: { timeoutMs?: number; signal?: AbortSignal }
): Promise<string | null> {
  const cacheKey = shareBootstrapUrl.trim() || UNDP_DEFAULT_SHARE_URL;
  const cached = fedAuthCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.cookie;
  }

  const timeoutMs = options?.timeoutMs ?? 8000;
  const r1 = await requestSharepointHttps(cacheKey, { timeoutMs, signal: options?.signal, maxBytes: 1024 * 1024 });
  let cookies = mergeCookieHeaders(undefined, r1.headers['set-cookie']);

  const location = Array.isArray(r1.headers.location) ? r1.headers.location[0] : r1.headers.location;
  if (r1.status >= 300 && r1.status < 400 && location) {
    const nextUrl = new URL(location, cacheKey).toString();
    const r2 = await requestSharepointHttps(nextUrl, {
      timeoutMs,
      signal: options?.signal,
      headers: cookies ? { Cookie: cookies } : undefined,
      maxBytes: 2 * 1024 * 1024
    });
    cookies = mergeCookieHeaders(cookies, r2.headers['set-cookie']);
  }

  const fedAuthOnly = (cookies || '')
    .split(';')
    .map(c => c.trim())
    .filter(c => c.startsWith('FedAuth='));
  if (fedAuthOnly.length === 0) return null;

  const cookieHeader = fedAuthOnly.join('; ');
  fedAuthCache.set(cacheKey, { cookie: cookieHeader, expiresAt: Date.now() + FEDAUTH_CACHE_TTL_MS });
  return cookieHeader;
}

/**
 * Works out which SharePoint list and negotiation number to query. The notice's own "Negotiation
 * Document(s)" link wins over the parsed reference, because only it carries the amendment
 * suffix (`UNDP-PAK-01762,1`) under which the amended files are filed.
 */
export function resolveUndpSharepointQuery(params: {
  allItemsUrl?: string | null;
  negotiationNumber?: string | null;
}): { negotiationNumber: string; filterField: string; listDecodedPath: string } {
  let negotiationNumber = params.negotiationNumber?.trim() || '';
  let listDecodedPath = '/sites/Docs-Public/Procurement';
  let filterField = 'NegotiationNumber';

  if (params.allItemsUrl) {
    try {
      const parsed = new URL(params.allItemsUrl);
      const fv = parsed.searchParams.get('FilterValue1')?.trim();
      const ff = parsed.searchParams.get('FilterField1')?.trim();
      if (fv) negotiationNumber = fv;
      if (ff) filterField = ff;
      const formsIdx = parsed.pathname.toLowerCase().indexOf('/forms/');
      if (formsIdx > 0) {
        listDecodedPath = parsed.pathname.slice(0, formsIdx);
      }
    } catch {
      /* invalid URL keeps the default list path */
    }
  }
  return { negotiationNumber, filterField, listDecodedPath };
}

/**
 * Reads the file paths out of a `RenderListDataAsStream` reply. With `RenderOptions: 2`
 * SharePoint returns `{ Row: [...] }` at the top level; the older wrapped shapes are kept as
 * fallbacks. Folders and non-document files are skipped.
 */
export function extractUndpSharepointFileRefs(json: unknown): string[] {
  const body = json as {
    Row?: unknown;
    ListData?: { Row?: unknown };
    d?: { RenderListDataAsStream?: { Row?: unknown } };
  } | null;
  const candidates = [body?.Row, body?.ListData?.Row, body?.d?.RenderListDataAsStream?.Row];
  const rows = (candidates.find(Array.isArray) as Array<Record<string, unknown>> | undefined) || [];
  const refs: string[] = [];
  for (const row of rows) {
    if (String(row?.FSObjType ?? '') === '1') continue;
    const fileRef = typeof row?.FileRef === 'string' ? row.FileRef.trim() : '';
    if (!fileRef || !DOC_EXTENSION_RE.test(fileRef) || refs.includes(fileRef)) continue;
    refs.push(fileRef);
  }
  return refs;
}

/**
 * Discovers publicly exposed tender documents on `undp.sharepoint.com/sites/Docs-Public`
 * using the notice's anonymous folder sharing link and SharePoint's `RenderListDataAsStream` API.
 * Returns `[]` cleanly when the folder contains no public files or when SharePoint is unreachable.
 */
export async function discoverUndpSharepointFiles(params: {
  allItemsUrl?: string | null;
  shareBootstrapUrl?: string | null;
  negotiationNumber?: string | null;
  timeoutMs?: number;
}): Promise<string[]> {
  try {
    const { negotiationNumber, filterField, listDecodedPath } = resolveUndpSharepointQuery(params);
    if (!negotiationNumber) return [];

    const shareUrl = params.shareBootstrapUrl?.trim() || UNDP_DEFAULT_SHARE_URL;
    const timeoutMs = params.timeoutMs ?? 10000;
    const cookieHeader = await resolveAnonymousFedAuthCookie(shareUrl, { timeoutMs });
    if (!cookieHeader) return [];

    const apiUrl = new URL(
      `${UNDP_SHAREPOINT_ORIGIN}${UNDP_DOCS_PUBLIC_SITE}/_api/web/GetListUsingPath(DecodedUrl='${listDecodedPath}')/RenderListDataAsStream`
    );
    apiUrl.searchParams.set('FilterField1', filterField);
    apiUrl.searchParams.set('FilterValue1', negotiationNumber);
    apiUrl.searchParams.set('FilterType1', 'Text');

    const res = await requestSharepointHttps(apiUrl.toString(), {
      method: 'POST',
      timeoutMs,
      maxBytes: 2 * 1024 * 1024,
      headers: {
        Cookie: cookieHeader,
        Accept: 'application/json;odata=verbose',
        'Content-Type': 'application/json;odata=verbose'
      },
      body: JSON.stringify({
        parameters: {
          RenderOptions: 2,
          FolderServerRelativeUrl: `${listDecodedPath}/Sourcing`,
          ViewXml:
            "<View Scope='RecursiveAll'><Query><OrderBy><FieldRef Name='Modified' Ascending='FALSE'/></OrderBy></Query><RowLimit Paged='TRUE'>30</RowLimit></View>"
        }
      })
    });

    if (res.status !== 200) return [];
    const json: unknown = JSON.parse(res.body.toString('utf8'));
    return extractUndpSharepointFileRefs(json).map(fileRef => buildUndpSharepointDownloadUrl(fileRef, shareUrl));
  } catch {
    return [];
  }
}

/**
 * Downloads a file from a synthetic UNDP SharePoint download URL using the anonymous `FedAuth`
 * session obtained from the paired folder-sharing bootstrap link.
 */
export async function downloadUndpSharepointFileBuffer(
  rawUrl: string,
  options?: {
    signal?: AbortSignal;
    maxBytes?: number;
    timeoutMs?: number;
  }
): Promise<DownloadedBuffer> {
  const params = parseUndpSharepointDownloadUrl(rawUrl);
  if (!params) {
    throw new Error(`Invalid UNDP SharePoint download URL: ${rawUrl}`);
  }

  const cacheKey = params.shareUrl.trim() || UNDP_DEFAULT_SHARE_URL;
  const startedAt = Date.now();
  const timeoutMs = options?.timeoutMs ?? 45000;
  const limitBytes = options?.maxBytes ?? maxFileBytes();
  let cookieHeader = await resolveAnonymousFedAuthCookie(cacheKey, {
    timeoutMs: Math.min(timeoutMs, 12000),
    signal: options?.signal
  });
  if (!cookieHeader) {
    throw new Error('Could not establish anonymous UNDP SharePoint session');
  }

  const remoteDl = new URL(`${UNDP_SHAREPOINT_ORIGIN}${UNDP_DOCS_PUBLIC_SITE}/_layouts/15/download.aspx`);
  remoteDl.searchParams.set('SourceUrl', params.sourceUrl);

  const attemptDownload = (cookie: string) =>
    requestSharepointHttps(remoteDl.toString(), {
      method: 'GET',
      timeoutMs,
      maxBytes: limitBytes,
      signal: options?.signal,
      headers: {
        Cookie: cookie,
        Accept: 'application/pdf,application/octet-stream,image/*,*/*;q=0.8',
        Referer: `${UNDP_SHAREPOINT_ORIGIN}${UNDP_DOCS_PUBLIC_SITE}/`
      }
    });

  let res = await attemptDownload(cookieHeader);
  const initialCt = String(res.headers['content-type'] || '');
  if (
    res.status === 401 ||
    res.status === 403 ||
    (res.status >= 300 && res.status < 400) ||
    isHtmlContent(res.body, initialCt)
  ) {
    fedAuthCache.delete(cacheKey);
    const freshCookie = await resolveAnonymousFedAuthCookie(cacheKey, {
      timeoutMs: Math.min(timeoutMs, 12000),
      signal: options?.signal
    });
    if (freshCookie) {
      cookieHeader = freshCookie;
      res = await attemptDownload(cookieHeader);
    }
  }

  if (res.status < 200 || res.status >= 300) {
    throw new Error(`HTTP ${res.status} loading UNDP SharePoint file`);
  }
  if (!res.body || res.body.length === 0) {
    throw new Error('Downloaded UNDP SharePoint file is empty');
  }

  const contentType = String(res.headers['content-type'] || '');
  const contentDisposition = String(res.headers['content-disposition'] || '');
  if (isHtmlContent(res.body, contentType)) {
    throw new Error('Downloaded UNDP SharePoint file is HTML, not a valid document');
  }

  reportNetworkOutcome('undp.sharepoint.com', true, {
    durationMs: Date.now() - startedAt,
    slowThresholdMs: PASSIVE_SLOW_DOC_MS
  });

  return withDownloadMeta(res.body, { contentType, contentDisposition: contentDisposition || undefined });
}
