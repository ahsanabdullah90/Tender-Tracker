/**
 * Readable names for tender documents copied into a OneDrive bid folder's `01 Tender Documents`
 * (`bidFolderCopy.ts`): the portal's own file name when it reads like words, else
 * `<document type> - <reference>.<ext>`, such as `Bidding Document - 107122026-1.pdf` or `Corrigendum 2 - ….pdf`.
 */
import path from 'path';
import type { CachedDossier, Tender } from '../../shared/types.js';
import { safeDecodeURIComponent } from '../../shared/documentUtils.js';
import { readsLikeWords, shortReference } from '../domain/bidFolderNaming.js';
import { formatDocTypeDisplayLabel } from './dossierNaming.js';

const MIME_EXTENSIONS: Record<string, string> = {
  'application/pdf': '.pdf',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/zip': '.zip',
  'image/jpeg': '.jpg',
  'image/png': '.png'
};

function urlBaseName(url: string | undefined): string {
  try {
    return safeDecodeURIComponent(path.basename(new URL(url || '').pathname));
  } catch {
    /* not a URL */
    return '';
  }
}

function extensionOf(dossier: CachedDossier): string {
  const stored = path.extname(safeDecodeURIComponent(path.basename(dossier.localPath || ''))).toLowerCase();
  if (/^\.[a-z0-9]{2,5}$/.test(stored)) return stored;
  const fromName = path.extname(dossier.originalName || '').toLowerCase();
  if (/^\.[a-z0-9]{2,5}$/.test(fromName)) return fromName;
  return MIME_EXTENSIONS[(dossier.mimeType || '').toLowerCase()] || '.pdf';
}

const WEB_PAGE_EXT = /\.(aspx?|php|jsp|ashx|html?|do|cfm)$/i;

/** Keeps a chosen name's own extension; adds the stored file's when it has none or names a web page. */
function withExtension(name: string, ext: string): string {
  if (WEB_PAGE_EXT.test(name)) return `${name.replace(WEB_PAGE_EXT, '')}${ext}`;
  return /\.[a-z0-9]{2,5}$/i.test(name) ? name : `${name}${ext}`;
}

/**
 * The name a document gets in the bid folder. `index` is the document's 1-based position among the tender's
 * documents of the same type, so a second corrigendum reads `Corrigendum 2 - …`. The caller makes it unique and
 * short enough for the folder (`uniqueName`, `fitFileName`).
 */
export function bidDocumentFileName(
  dossier: CachedDossier,
  tender: Pick<Tender, 'reference_no'>,
  index: number
): string {
  const ext = extensionOf(dossier);
  // 1. The portal's name (`originalName` prefers the Content-Disposition name when the URL's is noisy).
  const original = path.basename(dossier.originalName?.trim() || '');
  if (readsLikeWords(original)) return withExtension(original, ext);
  // 2. The last part of the download address.
  const fromUrl = urlBaseName(dossier.originalUrl);
  if (readsLikeWords(fromUrl)) return withExtension(fromUrl, ext);
  // Older documents were stored under their portal name; today's stored names are codes and never read as words.
  const stored = safeDecodeURIComponent(path.basename(dossier.localPath || ''));
  if (readsLikeWords(stored)) return stored;
  // 3. `<type> - <reference>`.
  const label = formatDocTypeDisplayLabel(dossier.docType || 'bidding-document', index);
  const ref = shortReference(tender.reference_no, 30);
  return `${ref ? `${label} - ${ref}` : label}${ext}`;
}

/** 1-based position of each document among the tender's documents of the same type (for `bidDocumentFileName`). */
export function docTypeIndexes(dossiers: CachedDossier[]): Map<CachedDossier, number> {
  const counts = new Map<string, number>();
  const out = new Map<CachedDossier, number>();
  for (const d of dossiers) {
    const type = d.docType || 'bidding-document';
    const n = (counts.get(type) ?? 0) + 1;
    counts.set(type, n);
    out.set(d, n);
  }
  return out;
}
