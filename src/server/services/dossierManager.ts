import fs from 'fs';
import path from 'path';
import https from 'https';
import http from 'http';
import { CachedDossier } from '../../shared/types.js';
import {
  safeDecodeURIComponent,
  isCorrigendumLabel,
  isGenericDossierLabel,
  isUndpSharepointDownloadUrl
} from '../../shared/documentUtils.js';
import { DOSSIERS_DIR, getTenderById } from '../db/index.js';
import { formatDocTypeDisplayLabel, getPortalFileCode, inferDocType, saveTenderDocument } from './dossierStore.js';
import { detectExtensionAndMime, getMimeTypeFromExt, isHtmlContent } from '../domain/fileUtils.js';

export { isHtmlContent };
import { maxFileBytes } from './ingestBudget.js';
import {
  sslTolerantAgent,
  legacySslTolerantAgent,
  isTlsFallbackError,
  isStrictTlsHandshakeError,
  isLegacyTlsHost,
  markLegacyTlsHost
} from '../domain/tlsTransport.js';
import { isSppraDownloadUrl, parseSppraDownloadUrl, downloadSppraFileBuffer } from './sppraClient.js';
import { parseUndpSharepointDownloadUrl, downloadUndpSharepointFileBuffer } from './undpSharepointClient.js';
import { isTransientNetworkError, reportNetworkOutcome, PASSIVE_SLOW_DOC_MS } from './networkMonitor.js';
import { reportIgnoredError } from '../../shared/errors.js';

export { detectExtensionAndMime };

// Same folder the rest of the app uses (honours TENDER_DATA_DIR).
const DOSSIERS_ROOT = DOSSIERS_DIR;
if (!fs.existsSync(DOSSIERS_ROOT)) {
  fs.mkdirSync(DOSSIERS_ROOT, { recursive: true });
}

/**
 * Derives a human-readable document label from a remote URL.
 * Automatically decodes Laravel / Filament -meta<base64>- filenames,
 * humanizes standard URL slugs, and disambiguates generic labels with an index.
 */
export function deriveDossierLabel(remoteUrl: string, fallbackLabel?: string, index?: number): string {
  // 0. Check for Sindh SPPRA synthetic DMS download URL (?name=...)
  const spParams = parseSppraDownloadUrl(remoteUrl);
  if (spParams?.label) {
    const base = spParams.label.trim();
    if (typeof index === 'number' && index > 1 && !base.endsWith(` ${index}`)) {
      return `${base} ${index}`;
    }
    return base;
  }

  // 0b. Check for UNDP SharePoint Docs-Public download URL (?SourceUrl=...)
  const undpSpParams = parseUndpSharepointDownloadUrl(remoteUrl);
  if (undpSpParams?.sourceUrl) {
    const rawName = path.basename(safeDecodeURIComponent(undpSpParams.sourceUrl));
    const cleanName = rawName
      .replace(/\.[a-z0-9]+$/i, '')
      .replace(/[-_]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleanName.length > 2) {
      return cleanName;
    }
  }

  try {
    const rawFilename = path.basename(remoteUrl.split('?')[0]);

    // 1. Check for Laravel / Filament / Livewire -meta<base64>- pattern
    const metaMatch = rawFilename.match(/-meta([A-Za-z0-9+/=]+)-/i);
    if (metaMatch && metaMatch[1]) {
      try {
        const decoded = Buffer.from(metaMatch[1], 'base64').toString('utf8').trim();
        if (decoded && decoded.length > 3) {
          const cleanDecoded = decoded
            .replace(/\.[a-z0-9]+$/i, '')
            .replace(/[-_]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
          if (cleanDecoded.length > 2) {
            return cleanDecoded;
          }
        }
      } catch {
        /* undecodable name; try the next naming strategy */
      }
    }

    // 1b. Check for EPMS PPRA ?file=<base64> pattern (e.g. tender_attachments/bidding-document_1_415.pdf)
    try {
      const fileParam = new URL(remoteUrl, 'https://localhost').searchParams.get('file');
      if (fileParam && /^[A-Za-z0-9+/=]{8,}$/.test(fileParam)) {
        const decodedPath = Buffer.from(fileParam, 'base64').toString('utf8').trim();
        if (/^[\w./-]+$/.test(decodedPath) && /\.(pdf|docx?|xlsx?|jpe?g|png|webp)$/i.test(decodedPath)) {
          const decodedBase = path
            .basename(decodedPath)
            .replace(/\.[a-z0-9]+$/i, '')
            .replace(/[-_]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
          const isOpaqueOrNumericBase =
            !decodedBase ||
            decodedBase.length <= 2 ||
            /^\d+$/.test(decodedBase) ||
            /^[0-9a-f]{20,}$/i.test(decodedBase) ||
            /^[0-9a-f]{8}\s[0-9a-f]{4}\s[0-9a-f]{4}\s[0-9a-f]{4}\s[0-9a-f]{12}$/i.test(decodedBase) ||
            /^[a-zA-Z0-9]{25,}$/.test(decodedBase);
          if (!isOpaqueOrNumericBase) {
            return decodedBase;
          }
          const lowerDir = decodedPath.toLowerCase();
          let folderLabel = 'Bidding Document';
          if (isCorrigendumLabel(lowerDir)) {
            folderLabel = 'Corrigendum';
          } else if (/advertisement|notice|\bnit\b/.test(lowerDir)) {
            folderLabel = 'Tender Notice';
          } else if (/boq/.test(lowerDir)) {
            folderLabel = 'BOQ';
          } else if (/tender_attachments|bidding/.test(lowerDir)) {
            folderLabel = 'Bidding Document';
          }
          if (typeof index === 'number' && index > 1 && !folderLabel.endsWith(` ${index}`)) {
            return `${folderLabel} ${index}`;
          }
          return folderLabel;
        }
      }
    } catch {
      /* undecodable name; try the next naming strategy */
    }

    // 2. Check if raw filename is meaningful (not an opaque hash or ID)
    const baseNameWithoutExt = rawFilename.replace(/\.[a-z0-9]+$/i, '');
    const isOpaqueHash =
      /^[0-9a-f]{20,}$/i.test(baseNameWithoutExt) ||
      /^\d+$/.test(baseNameWithoutExt) ||
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(baseNameWithoutExt) ||
      /^[a-zA-Z0-9]{25,}$/.test(baseNameWithoutExt);
    if (!isOpaqueHash && baseNameWithoutExt.length > 3) {
      const humanized = safeDecodeURIComponent(baseNameWithoutExt).replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
      if (humanized.length > 3 && !/^(download|view|file|document|notice|tender|rfp)$/i.test(humanized)) {
        return humanized;
      }
    }
  } catch {
    /* undecodable name; try the next naming strategy */
  }

  const urlInferred = inferDocType('', remoteUrl);
  const urlFallback = urlInferred !== 'other' ? formatDocTypeDisplayLabel(urlInferred) : 'Bidding Document';
  const base = isGenericDossierLabel(fallbackLabel)
    ? fallbackLabel && /^(tender notice image)$/i.test(fallbackLabel.trim())
      ? fallbackLabel.trim()
      : urlFallback
    : fallbackLabel!.trim();
  if (typeof index === 'number' && index > 1 && !base.endsWith(` ${index}`)) {
    return `${base} ${index}`;
  }
  return base;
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

    const ctHeader = (buffer as any)?.contentType;
    if (isHtmlContent(buffer, ctHeader)) {
      console.warn(`[DossierManager] Rejected HTML content from ${remoteUrl}`);
      return null;
    }

    // Extension is chosen strictly from magic bytes, Content-Type, or URL (never the label) (B4)
    const { ext, mimeType } = detectExtensionAndMime(buffer, ctHeader, remoteUrl);
    const cdHeader = (buffer as any)?.contentDisposition as string | undefined;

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
      label: effectiveLabel,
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

export function fetchFileBuffer(
  url: string,
  cookie?: string,
  redirectCount: number = 0,
  options?: DownloadDossierOptions,
  useLegacyTls: boolean = false
): Promise<Buffer> {
  if (isSppraDownloadUrl(url)) {
    return downloadSppraFileBuffer(url, options);
  }
  if (isUndpSharepointDownloadUrl(url)) {
    return downloadUndpSharepointFileBuffer(url, options);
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
            if ((res as any).complete === false) {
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
            (fullBuf as any).contentType = contentType;
            (fullBuf as any).contentDisposition = contentDisposition;
            resolve(fullBuf);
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
