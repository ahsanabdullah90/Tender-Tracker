import fs from 'fs';
import path from 'path';
import https from 'https';
import http from 'http';
import { CachedDossier } from '../../shared/types.js';
import {
  safeDecodeURIComponent,
  isGenericDossierLabel,
  isUndpSharepointDownloadUrl
} from '../../shared/documentUtils.js';
import { DOSSIERS_DIR, getTenderById } from '../db/index.js';
import { getPortalFileCode, saveTenderDocument } from './dossierStore.js';
import { deriveDossierLabel, relabelTemplateDossier } from './dossierLabel.js';

export { deriveDossierLabel };
import {
  detectExtensionAndMime,
  getMimeTypeFromExt,
  isHtmlContent,
  withDownloadMeta,
  type DownloadedBuffer
} from '../domain/fileUtils.js';

export { isHtmlContent };
import { maxFileBytes } from './ingestBudget.js';
import {
  sslTolerantAgent,
  legacySslTolerantAgent,
  ungmKeepAliveDispatcher,
  fetchWithDispatcher,
  isTlsFallbackError,
  isStrictTlsHandshakeError,
  isLegacyTlsHost,
  markLegacyTlsHost
} from '../domain/tlsTransport.js';
import { isSppraDownloadUrl, downloadSppraFileBuffer } from './sppraClient.js';
import { downloadUndpSharepointFileBuffer } from './undpSharepointClient.js';
import { isTransientNetworkError, reportNetworkOutcome, PASSIVE_SLOW_DOC_MS } from './networkMonitor.js';
import { reportIgnoredError } from '../../shared/errors.js';

export { detectExtensionAndMime };

// Same folder the rest of the app uses (honours TENDER_DATA_DIR).
const DOSSIERS_ROOT = DOSSIERS_DIR;
if (!fs.existsSync(DOSSIERS_ROOT)) {
  fs.mkdirSync(DOSSIERS_ROOT, { recursive: true });
}

export interface DownloadDossierOptions {
  signal?: AbortSignal;
  maxBytes?: number;
  timeoutMs?: number;
  referer?: string;
  onError?: (err: Error, meta: { isTransientNetwork: boolean }) => void;
  tenderMeta?: {
    portalId?: string | null;
    referenceNo?: string | null;
    title?: string | null;
  };
}

/**
 * Downloads a remote file, saves it to data/dossiers/{tenderId}/, and computes SHA-256
 */
export async function downloadAndCacheDossier(
  tenderId: string,
  remoteUrl: string,
  label: string,
  cookieHeader?: string,
  docIndex?: number,
  options?: DownloadDossierOptions
): Promise<CachedDossier | null> {
  // Derive smart label if passed label is generic, empty, or legacy *_Doc fallback
  const effectiveLabel = isGenericDossierLabel(label) ? deriveDossierLabel(remoteUrl, label, docIndex) : label.trim();

  let hostForTelemetry = '';
  try {
    hostForTelemetry = new URL(remoteUrl).hostname;
  } catch {
    /* invalid URL leaves telemetry host unset */
  }
  const startedAt = Date.now();

  try {
    const buffer = await fetchFileBuffer(remoteUrl, cookieHeader, 0, options);
    if (options?.signal?.aborted) return null;

    if (hostForTelemetry) {
      reportNetworkOutcome(hostForTelemetry, true, {
        durationMs: Date.now() - startedAt,
        slowThresholdMs: PASSIVE_SLOW_DOC_MS
      });
    }

    const ctHeader = buffer.contentType;
    if (isHtmlContent(buffer, ctHeader)) {
      console.warn(`[DossierManager] Rejected HTML content from ${remoteUrl}`);
      return null;
    }

    // Extension is chosen strictly from magic bytes, Content-Type, or URL (never the label) (B4)
    const { ext, mimeType } = detectExtensionAndMime(buffer, ctHeader, remoteUrl);
    const cdHeader = buffer.contentDisposition;

    let tender: ReturnType<typeof getTenderById> | undefined;
    try {
      tender = getTenderById(tenderId);
    } catch (err) {
      reportIgnoredError('Dossier', err);
    }

    const portalId = tender?.portal_id ?? options?.tenderMeta?.portalId ?? null;
    const referenceNo = tender?.reference_no ?? options?.tenderMeta?.referenceNo ?? null;
    const title = tender?.title ?? options?.tenderMeta?.title ?? null;

    let remoteBasename: string | undefined;
    try {
      const candidateName = path.basename(new URL(remoteUrl).pathname);
      if (candidateName && candidateName !== '/' && !/^download$/i.test(candidateName)) {
        remoteBasename = safeDecodeURIComponent(candidateName);
      }
    } catch {
      /* invalid URL keeps the default basename */
    }

    return saveTenderDocument(tenderId, buffer, {
      portalCode: portalId ? getPortalFileCode(portalId) : undefined,
      referenceNo,
      title,
      label: relabelTemplateDossier(effectiveLabel, cdHeader),
      originalUrl: remoteUrl,
      originalName: remoteBasename,
      contentDisposition: cdHeader,
      extension: ext,
      mimeType,
      index: docIndex,
      existingDossiers: Array.isArray(tender?.cached_dossiers) ? tender.cached_dossiers : undefined,
      source: 'portal_scrape'
    });
  } catch (err) {
    const errObj = err instanceof Error ? err : new Error(String(err));
    const transient = isTransientNetworkError(errObj);
    if (hostForTelemetry && transient) {
      reportNetworkOutcome(hostForTelemetry, false, { isTimeout: true });
    }
    try {
      options?.onError?.(errObj, { isTransientNetwork: transient });
    } catch {
      /* a throwing onError callback must not mask the download error */
    }
    console.warn(`Failed to download dossier from ${remoteUrl}:`, errObj.message || err);
    return null;
  }
}

/**
 * Saves an uploaded or pasted file buffer directly to data/dossiers/{tenderId}/
 */
export function saveManualDossier(
  tenderId: string,
  originalFilename: string,
  buffer: Buffer,
  label?: string,
  explicitMimeType?: string
): CachedDossier {
  let tender: ReturnType<typeof getTenderById> | undefined;
  try {
    tender = getTenderById(tenderId);
  } catch (err) {
    reportIgnoredError('Dossier', err);
  }

  const rawExt = path.extname(originalFilename || '').toLowerCase();
  const detected = detectExtensionAndMime(buffer, explicitMimeType, originalFilename);
  const hasStrongMagicMatch =
    detected.mimeType === 'application/pdf' ||
    detected.mimeType.startsWith('image/') ||
    detected.mimeType.includes('wordprocessingml') ||
    detected.mimeType.includes('spreadsheetml');
  const ext = hasStrongMagicMatch ? detected.ext : rawExt || detected.ext;
  const mimeType = hasStrongMagicMatch
    ? detected.mimeType
    : explicitMimeType || (rawExt ? getMimeTypeFromExt(rawExt) : detected.mimeType);

  const doc = saveTenderDocument(tenderId, buffer, {
    portalCode: tender?.portal_id ? getPortalFileCode(tender.portal_id) : undefined,
    referenceNo: tender?.reference_no ?? null,
    title: tender?.title ?? null,
    label: label?.trim(),
    originalName: originalFilename || `attachment${ext}`,
    extension: ext,
    mimeType,
    existingDossiers: Array.isArray(tender?.cached_dossiers) ? tender.cached_dossiers : undefined,
    source: 'manual_upload'
  });

  return {
    ...doc,
    originalUrl: doc.originalUrl || doc.localPath
  };
}

export function isUngmDownloadUrl(url: string): boolean {
  return /^https?:\/\/(?:www\.)?ungm\.org\/Public\/Notice\/DownloadDocument\b/i.test(url);
}

async function downloadUngmDocumentBuffer(
  url: string,
  cookie?: string,
  options?: DownloadDossierOptions
): Promise<DownloadedBuffer> {
  const limitBytes = options?.maxBytes ?? maxFileBytes();
  const totalTimeoutMs = options?.timeoutMs ?? 45_000;
  const maxRetries = 3;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (options?.signal?.aborted) {
      throw new Error('File download aborted');
    }
    const timeoutSignal = AbortSignal.timeout(totalTimeoutMs);
    const signal = options?.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
    try {
      const res = await fetchWithDispatcher(
        url,
        {
          method: 'GET',
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
            Accept: 'application/pdf,application/octet-stream,image/*,*/*;q=0.8',
            Referer: options?.referer || 'https://www.ungm.org/Public/Notice',
            ...(cookie ? { Cookie: cookie } : {})
          },
          signal
        },
        ungmKeepAliveDispatcher
      );

      if (!res.ok) {
        throw new Error(`HTTP ${res.status} loading file`);
      }

      const contentType = res.headers.get('content-type') || '';
      const contentDisposition = res.headers.get('content-disposition') || '';
      if (isHtmlContent(Buffer.alloc(0), contentType)) {
        throw new Error('Downloaded file is HTML (text/html), not a valid document');
      }

      const buf = Buffer.from(await res.arrayBuffer());
      if (limitBytes > 0 && buf.length > limitBytes) {
        throw new Error(`File size (${buf.length} bytes) exceeds maximum limit (${limitBytes} bytes)`);
      }
      if (isHtmlContent(buf, contentType)) {
        throw new Error('Downloaded file content is HTML, not a valid document');
      }
      return withDownloadMeta(buf, { contentType, contentDisposition });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isTransient =
        !options?.signal?.aborted &&
        (isTransientNetworkError(err) || /ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|ECONNRESET|fetch failed/i.test(msg));
      if (!isTransient || attempt >= maxRetries) {
        throw err;
      }
      await new Promise(resolve => setTimeout(resolve, 300 * (attempt + 1)));
    }
  }
  throw new Error('UNGM download failed after retries');
}

export function fetchFileBuffer(
  url: string,
  cookie?: string,
  redirectCount: number = 0,
  options?: DownloadDossierOptions,
  useLegacyTls: boolean = false
): Promise<DownloadedBuffer> {
  if (isSppraDownloadUrl(url)) {
    return downloadSppraFileBuffer(url, options);
  }
  if (isUndpSharepointDownloadUrl(url)) {
    return downloadUndpSharepointFileBuffer(url, options);
  }
  if (isUngmDownloadUrl(url)) {
    return downloadUngmDocumentBuffer(url, cookie, options);
  }
  return new Promise((resolve, reject) => {
    if (options?.signal?.aborted) {
      return reject(new Error('File download aborted'));
    }
    if (redirectCount > 5) {
      return reject(new Error('Too many redirects while downloading dossier'));
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        return reject(new Error(`Unsupported URL scheme: ${parsedUrl.protocol}`));
      }
    } catch {
      return reject(new Error(`Invalid URL: ${url}`));
    }

    const limitBytes = options?.maxBytes ?? maxFileBytes();
    const isHttps = parsedUrl.protocol === 'https:';
    const hostKey = parsedUrl.hostname.toLowerCase();
    const effectiveUseLegacyTls = useLegacyTls || (isHttps && isLegacyTlsHost(hostKey));
    const client = isHttps ? https : http;

    const headers: Record<string, string> = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      Accept: 'application/pdf,application/octet-stream,image/*,*/*;q=0.8',
      Referer: options?.referer || `${parsedUrl.origin}/`
    };
    if (cookie) headers['Cookie'] = cookie;

    const totalTimeoutMs = options?.timeoutMs ?? 45000;
    let wallClockTimer: ReturnType<typeof setTimeout> | null = null;
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      if (wallClockTimer) {
        clearTimeout(wallClockTimer);
        wallClockTimer = null;
      }
      if (options?.signal) options.signal.removeEventListener('abort', onAbort);
      fn();
    };

    const req = client.get(
      url,
      {
        agent: isHttps ? (effectiveUseLegacyTls ? legacySslTolerantAgent : sslTolerantAgent) : undefined,
        headers,
        timeout: totalTimeoutMs
      },
      res => {
        // Follow redirects cleanly without leaking weak TLS or cookies across cross-origin hosts
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          let resolvedRedirect: URL;
          try {
            resolvedRedirect = new URL(res.headers.location, url);
            if (resolvedRedirect.protocol !== 'http:' && resolvedRedirect.protocol !== 'https:') {
              return finish(() => reject(new Error(`Blocked non-HTTP redirect scheme: ${resolvedRedirect.protocol}`)));
            }
          } catch {
            return finish(() => reject(new Error(`Invalid redirect URL: ${res.headers.location}`)));
          }
          const nextUrl = resolvedRedirect.toString();
          const nextHost = resolvedRedirect.hostname.toLowerCase();
          return finish(() => {
            fetchFileBuffer(
              nextUrl,
              nextHost === hostKey ? cookie : undefined,
              redirectCount + 1,
              options,
              nextHost === hostKey ? effectiveUseLegacyTls : false
            )
              .then(resolve)
              .catch(reject);
          });
        }

        if (res.statusCode && res.statusCode >= 400) {
          res.resume();
          return finish(() => reject(new Error(`HTTP ${res.statusCode} loading file`)));
        }

        const contentType = String(res.headers?.['content-type'] || '');
        const contentDisposition = String(res.headers?.['content-disposition'] || '');
        if (isHtmlContent(Buffer.alloc(0), contentType)) {
          res.resume();
          req.destroy();
          return finish(() => reject(new Error('Downloaded file is HTML (text/html), not a valid document')));
        }

        const contentLength = parseInt(String(res.headers?.['content-length'] || ''), 10);
        if (Number.isFinite(contentLength) && limitBytes > 0 && contentLength > limitBytes) {
          res.resume();
          req.destroy();
          return finish(() =>
            reject(new Error(`File size (${contentLength} bytes) exceeds maximum limit (${limitBytes} bytes)`))
          );
        }

        const chunks: Buffer[] = [];
        let receivedBytes = 0;
        res.on('data', (chunk: Buffer) => {
          receivedBytes += chunk.length;
          if (limitBytes > 0 && receivedBytes > limitBytes) {
            req.destroy();
            finish(() => reject(new Error(`File download exceeded maximum size limit (${limitBytes} bytes)`)));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () =>
          finish(() => {
            if (res.complete === false) {
              return reject(new Error('File download truncated before completion'));
            }
            const fullBuf = Buffer.concat(chunks);
            if (Number.isFinite(contentLength) && contentLength > 0 && fullBuf.length < contentLength) {
              return reject(
                new Error(`File download truncated (received ${fullBuf.length} of ${contentLength} bytes)`)
              );
            }
            if (isHtmlContent(fullBuf, contentType)) {
              return reject(new Error('Downloaded file content is HTML, not a valid document'));
            }
            resolve(withDownloadMeta(fullBuf, { contentType, contentDisposition }));
          })
        );
        res.on('aborted', () => finish(() => reject(new Error('File download aborted by remote host'))));
        res.on('error', err => finish(() => reject(err)));
      }
    );

    wallClockTimer = setTimeout(() => {
      req.destroy();
      finish(() => reject(new Error('File download timed out')));
    }, totalTimeoutMs);
    wallClockTimer.unref?.();

    const onAbort = () => {
      req.destroy();
      finish(() => reject(new Error('File download aborted')));
    };
    if (options?.signal) {
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    req.on('error', err => {
      if (isHttps && !effectiveUseLegacyTls && isTlsFallbackError(err)) {
        const shouldCacheHost = isStrictTlsHandshakeError(err);
        return finish(() => {
          fetchFileBuffer(url, cookie, redirectCount, options, true)
            .then(buf => {
              if (shouldCacheHost) markLegacyTlsHost(hostKey);
              resolve(buf);
            })
            .catch(retryErr => reject(retryErr));
        });
      }
      finish(() => reject(err));
    });
    req.on('timeout', () => {
      req.destroy();
      finish(() => reject(new Error('File download timed out')));
    });
  });
}
