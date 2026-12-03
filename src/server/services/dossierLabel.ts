import path from 'path';
import { safeDecodeURIComponent, isCorrigendumLabel, isGenericDossierLabel } from '../../shared/documentUtils.js';
import { formatDocTypeDisplayLabel, inferDocType } from './dossierStore.js';
import { parseSppraDownloadUrl } from './sppraClient.js';
import { parseUndpSharepointDownloadUrl } from './undpSharepointClient.js';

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
