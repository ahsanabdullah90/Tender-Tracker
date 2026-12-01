import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { DOSSIERS_DIR } from '../db/connection.js';
import { PORTAL_DEFINITIONS } from '../domain/portalList.js';
import { safeDecodeURIComponent, isGenericDossierLabel } from '../../shared/documentUtils.js';
import { CachedDossier, DocType, Tender } from '../../shared/types.js';
import { resolveSafeSubdir } from '../domain/fileUtils.js';

const DOC_TYPE_FILENAME_TOKENS: Record<DocType, string> = {
  'bidding-document': 'Bidding-Document',
  corrigendum: 'Corrigendum',
  notice: 'Tender-Notice',
  rfp: 'RFP',
  boq: 'BOQ',
  tor: 'TOR',
  drawings: 'Drawings',
  clarification: 'Clarification',
  other: 'Document'
};

const DOC_TYPE_DISPLAY_LABELS: Record<DocType, string> = {
  'bidding-document': 'Bidding Document',
  corrigendum: 'Corrigendum',
  notice: 'Tender Notice',
  rfp: 'RFP',
  boq: 'BOQ',
  tor: 'TOR',
  drawings: 'Drawings',
  clarification: 'Clarification',
  other: 'Tender Document'
};

export function formatDocTypeForFilename(docType: DocType): string {
  return DOC_TYPE_FILENAME_TOKENS[docType] || 'Document';
}

export function formatDocTypeDisplayLabel(docType: DocType, index?: number): string {
  const base = DOC_TYPE_DISPLAY_LABELS[docType] || 'Tender Document';
  return typeof index === 'number' && index > 1 ? `${base} ${index}` : base;
}

/**
 * Standard portal file codes mapping derived from PORTAL_DEFINITIONS
 */
export const PORTAL_FILE_CODES: Record<string, string> = {
  ...Object.fromEntries(
    PORTAL_DEFINITIONS.filter((p): p is typeof p & { fileCode: string } => Boolean(p.fileCode)).map(p => [
      p.id,
      p.fileCode
    ])
  ),
  manual: 'MAN'
};

export function getPortalFileCode(portalId?: string | null): string {
  if (!portalId) return 'GEN';
  const clean = portalId.toLowerCase().trim();
  if (PORTAL_FILE_CODES[clean]) return PORTAL_FILE_CODES[clean];
  return (
    clean
      .replace(/[^a-z0-9]/g, '')
      .slice(0, 6)
      .toUpperCase() || 'GEN'
  );
}

const GENERIC_TITLE_SLUGS = new Set(['tender', 'tender-notice', 'notice', 'corrigendum', 'document', 'item']);

/**
 * Derives a clean, human-readable reference or title slug trimmed on word boundaries:
 * - Ref: up to 45 chars (capped at maxLen)
 * - No ref: clean word-boundary title slug (up to maxLen), appending id suffix only for generic/empty titles.
 */
export function deriveRefSlug(
  referenceNo?: string | null,
  title?: string | null,
  tenderId?: string | null,
  maxLen: number = 60
): string {
  const limit = Math.max(12, maxLen);
  if (referenceNo && referenceNo.trim() && !/^(n\/a|nil|none|no\s*ref)/i.test(referenceNo.trim())) {
    const cleanRef = referenceNo
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '');
    if (cleanRef) {
      return cleanRef.slice(0, Math.min(limit, 45)).replace(/-+$/g, '') || cleanRef.slice(0, limit);
    }
  }

  const normalized = (title || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');

  const idSuffix = (tenderId || '').replace(/[^a-zA-Z0-9]/g, '').slice(-4) || 'item';
  if (!normalized) {
    return `tender-${idSuffix}`.slice(0, limit);
  }

  let slug = normalized;
  if (slug.length > limit) {
    const cut = slug.slice(0, limit);
    const lastDash = cut.lastIndexOf('-');
    slug = lastDash >= Math.min(12, Math.floor(limit * 0.4)) ? cut.slice(0, lastDash) : cut;
    slug = slug.replace(/-+$/g, '');
  }

  if (GENERIC_TITLE_SLUGS.has(slug.toLowerCase())) {
    const suffix = `-${idSuffix}`;
    const trimmedBase = slug.slice(0, Math.max(4, limit - suffix.length)).replace(/-+$/g, '') || 'tender';
    return `${trimmedBase}${suffix}`;
  }

  return slug || `tender-${idSuffix}`;
}

export interface FilenameOptions {
  portalCode?: string;
  referenceNo?: string | null;
  title?: string | null;
  tenderId?: string | null;
  docType?: DocType;
  index?: number;
  version?: number;
  buffer?: Buffer;
  extension?: string;
}

/**
 * Formats canonical filename per unified rule:
 * {PORTAL}_{Ref_or_Title}_{DocType}-{N}{-vK}.{ext}
 * Total length capped at 100 characters while keeping prefix & suffix intact.
 */
export function generateCanonicalFilename(opts: FilenameOptions): { filename: string; sha256: string; hash8: string } {
  const sha256 = opts.buffer ? crypto.createHash('sha256').update(opts.buffer).digest('hex') : '';
  const hash8 = sha256 ? sha256.slice(0, 8) : '';

  const portal = (opts.portalCode || 'GEN').replace(/[^a-zA-Z0-9]/g, '').toUpperCase() || 'GEN';
  const typeToken = formatDocTypeForFilename(opts.docType || 'bidding-document');
  const n = opts.index && opts.index > 0 ? opts.index : 1;
  const versionSuffix = opts.version && opts.version > 1 ? `-v${opts.version}` : '';

  let ext = opts.extension || '.pdf';
  if (!ext.startsWith('.')) ext = `.${ext}`;
  ext = ext.replace(/[^a-zA-Z0-9.]/g, '').toLowerCase() || '.pdf';

  const fixedOverhead =
    portal.length + 1 + 1 + typeToken.length + 1 + String(n).length + versionSuffix.length + ext.length;
  const availableSlugLen = Math.max(12, 100 - fixedOverhead);
  const refSlug = deriveRefSlug(opts.referenceNo, opts.title, opts.tenderId, availableSlugLen);

  let filename = `${portal}_${refSlug}_${typeToken}-${n}${versionSuffix}${ext}`;
  if (filename.length > 100) {
    const maxSlug = Math.max(8, 100 - fixedOverhead);
    const trimmed = refSlug.slice(0, maxSlug).replace(/-+$/g, '') || 'tender';
    filename = `${portal}_${trimmed}_${typeToken}-${n}${versionSuffix}${ext}`;
  }

  return {
    filename,
    sha256,
    hash8
  };
}

export function parseContentDispositionFilename(header?: string): string {
  if (!header) return '';
  const utfMatch = header.match(/filename\*\s*=\s*UTF-8''([^;\r\n]+)/i);
  if (utfMatch?.[1]) {
    return path.basename(safeDecodeURIComponent(utfMatch[1].trim().replace(/^["']|["']$/g, '')));
  }
  const plainMatch = header.match(/filename\s*=\s*"?([^";\r\n]+)"?/i);
  if (plainMatch?.[1]) {
    return path.basename(safeDecodeURIComponent(plainMatch[1].trim()));
  }
  return '';
}

export function fallbackTitleFromLabel(label?: string, originalName?: string): string | null {
  for (const raw of [label, originalName]) {
    if (!raw) continue;
    const cleaned = raw
      .trim()
      .replace(/\.[a-z0-9]{2,5}$/i, '')
      .replace(/_Doc(?:\s+\d+)?$/i, '')
      .trim();
    if (!cleaned || isGenericOrNoisyLabel(cleaned) || /^corrigendum(?:\s+\d+)?$/i.test(cleaned)) {
      continue;
    }
    return cleaned;
  }
  return null;
}

export function isGenericOrNoisyLabel(label?: string | null): boolean {
  if (isGenericDossierLabel(label)) return true;
  const trimmed = (label || '').trim();
  return /^(bidding document|tender document|tender notice|tender notice image|document|notice|file|download)(?:\s+\d+)?(?:\s*\(Updated\))?$/i.test(
    trimmed
  );
}

export function computeFileSha256(filePath: string): string | null {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  } catch {
    return null;
  }
}

export function safeRenameFile(srcPath: string, destPath: string): boolean {
  if (srcPath === destPath) return true;
  if (!fs.existsSync(srcPath)) return false;
  const sameCaseInsensitive = srcPath.toLowerCase() === destPath.toLowerCase();
  if (!sameCaseInsensitive && fs.existsSync(destPath)) {
    return false;
  }
  try {
    if (sameCaseInsensitive) {
      const midPath = `${srcPath}.ren-${process.pid}-${Date.now()}.tmp`;
      fs.renameSync(srcPath, midPath);
      fs.renameSync(midPath, destPath);
    } else {
      fs.renameSync(srcPath, destPath);
    }
    return true;
  } catch {
    return false;
  }
}

/** True when document-text inspection provides a strictly more specific/important docType. */
export function shouldUpgradeDocType(currentType: DocType | undefined, extractedType: DocType): boolean {
  if (extractedType === 'corrigendum' && currentType !== 'corrigendum') return true;
  if ((!currentType || currentType === 'other') && extractedType !== 'other') return true;
  if (
    currentType === 'notice' &&
    (extractedType === 'boq' ||
      extractedType === 'rfp' ||
      extractedType === 'tor' ||
      extractedType === 'clarification' ||
      extractedType === 'bidding-document')
  ) {
    return true;
  }
  return false;
}

/**
 * Renames an already-saved dossier on disk to match a newly discovered `docType`
 * under `{PORTAL}_{Ref_or_Title}_{DocType}-{N}.{ext}` while avoiding sibling collisions.
 */
export function renameDossierToCanonical(
  tender: { id: string; portal_id?: string | null; reference_no?: string | null; title?: string | null },
  dossier: CachedDossier,
  nextDocType: DocType,
  allDossiers: CachedDossier[]
): { dossier: CachedDossier; renamed: boolean } {
  const tenderDir = resolveSafeSubdir(DOSSIERS_DIR, tender.id);
  const currentFilename = safeDecodeURIComponent(path.basename(dossier.localPath || ''));
  if (
    !tenderDir ||
    !currentFilename ||
    currentFilename === '.' ||
    currentFilename === '..' ||
    !fs.existsSync(tenderDir)
  ) {
    return { dossier: { ...dossier, docType: nextDocType }, renamed: false };
  }

  const srcPath = path.resolve(tenderDir, currentFilename);
  if (!srcPath.startsWith(tenderDir + path.sep) || !fs.existsSync(srcPath)) {
    return { dossier: { ...dossier, docType: nextDocType }, renamed: false };
  }

  const portalCode = getPortalFileCode(tender.portal_id);
  const ext = path.extname(currentFilename).toLowerCase() || '.pdf';
  const version = /\bupdated\b/i.test(dossier.label || '') ? 2 : undefined;

  const siblingNames = new Set<string>();
  try {
    for (const f of fs.readdirSync(tenderDir)) {
      if (f.toLowerCase() !== currentFilename.toLowerCase()) siblingNames.add(f.toLowerCase());
    }
  } catch {
    /* missing folder means no sibling names */
  }
  for (const other of allDossiers) {
    if (other === dossier || other.localPath === dossier.localPath) continue;
    const otherName = safeDecodeURIComponent(path.basename(other.localPath || ''));
    if (otherName && otherName.toLowerCase() !== currentFilename.toLowerCase()) {
      siblingNames.add(otherName.toLowerCase());
    }
  }

  let chosenIdx = 1;
  let targetFilename = currentFilename;
  for (let idx = 1; idx <= 50; idx++) {
    const candidate = generateCanonicalFilename({
      portalCode,
      referenceNo: tender.reference_no ?? null,
      title: tender.title || dossier.label || tender.id,
      tenderId: tender.id,
      docType: nextDocType,
      index: idx,
      version,
      extension: ext
    }).filename;
    if (!siblingNames.has(candidate.toLowerCase())) {
      targetFilename = candidate;
      chosenIdx = idx;
      break;
    }
  }

  const destPath = path.resolve(tenderDir, targetFilename);
  let renamed = false;
  if (currentFilename !== targetFilename) {
    renamed = safeRenameFile(srcPath, destPath);
  }

  const finalFilename = renamed || currentFilename === targetFilename ? targetFilename : currentFilename;
  const nextLabel = isGenericOrNoisyLabel(dossier.label)
    ? `${formatDocTypeDisplayLabel(nextDocType, chosenIdx)}${version ? ' (Updated)' : ''}`
    : dossier.label;

  return {
    renamed,
    dossier: {
      ...dossier,
      docType: nextDocType,
      label: nextLabel,
      localPath: `/api/dossiers/${encodeURIComponent(tender.id)}/${encodeURIComponent(finalFilename)}`
    }
  };
}

export function upgradeDossierDocTypeIfNeeded(
  tender: Pick<Tender, 'id' | 'portal_id' | 'reference_no' | 'title'>,
  doc: CachedDossier,
  extractedDocType: DocType | undefined,
  dossiers: CachedDossier[]
): { upgraded: boolean; dossiers: CachedDossier[]; index: number } {
  const index = dossiers.findIndex(
    d => d === doc || d.localPath === doc.localPath || (Boolean(doc.sha256) && d.sha256 === doc.sha256)
  );
  if (!extractedDocType || !shouldUpgradeDocType(doc.docType as DocType | undefined, extractedDocType) || index < 0) {
    return { upgraded: false, dossiers, index };
  }
  const updated = [...dossiers];
  const renamed = renameDossierToCanonical(tender, updated[index], extractedDocType, updated);
  updated[index] = renamed.dossier;
  return { upgraded: true, dossiers: updated, index };
}
