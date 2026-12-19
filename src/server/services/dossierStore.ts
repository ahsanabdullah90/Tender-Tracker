import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { DOSSIERS_DIR } from '../db/connection.js';
import { safeDecodeURIComponent, isTemplateDossierLabel } from '../../shared/documentUtils.js';
import { getMimeTypeFromExt, inferDocType, resolveSafeSubdir } from '../domain/fileUtils.js';
import { readsLikeWords } from '../domain/bidFolderNaming.js';
import { getTenderById } from '../db/repositories/tendersRepo.js';
import { CachedDossier, DocType } from '../../shared/types.js';
import {
  computeFileSha256,
  fallbackTitleFromLabel,
  formatDocTypeDisplayLabel,
  generateCanonicalFilename,
  getPortalFileCode,
  isGenericOrNoisyLabel,
  parseContentDispositionFilename
} from './dossierNaming.js';
import { reportIgnoredError } from '../../shared/errors.js';

export type { DocType };
export { inferDocType };
export * from './dossierNaming.js';
export * from './dossierMaintenance.js';

/**
 * Atomic and deduplicated document saver for dossiers using unified canonical naming:
 * `{PORTAL}_{Ref_or_Title}_{DocType}-{N}.{ext}`
 */
export function saveTenderDocument(
  tenderId: string,
  buffer: Buffer,
  meta: {
    portalCode?: string;
    referenceNo?: string | null;
    title?: string | null;
    label?: string;
    originalUrl?: string;
    originalName?: string;
    contentDisposition?: string;
    docType?: DocType;
    mimeType?: string;
    index?: number;
    extension?: string;
    existingDossiers?: CachedDossier[];
    source?: 'portal_scrape' | 'manual_upload';
    clientDocument?: boolean;
  }
): CachedDossier {
  const tenderDir = resolveSafeSubdir(DOSSIERS_DIR, tenderId);
  if (!tenderDir) {
    throw new Error(`Invalid tender dossier directory segment: ${tenderId}`);
  }
  if (!fs.existsSync(tenderDir)) {
    fs.mkdirSync(tenderDir, { recursive: true });
  }

  const needsTenderLookup =
    meta.portalCode === undefined ||
    meta.referenceNo === undefined ||
    meta.title === undefined ||
    meta.existingDossiers === undefined;
  let tender: ReturnType<typeof getTenderById> | undefined;
  if (needsTenderLookup) {
    try {
      tender = getTenderById(tenderId);
    } catch (err) {
      reportIgnoredError('DossierStore', err);
    }
  }

  const portalCode = meta.portalCode || (tender?.portal_id ? getPortalFileCode(tender.portal_id) : 'GEN');
  const referenceNo = meta.referenceNo !== undefined ? meta.referenceNo : (tender?.reference_no ?? null);
  const titleForSlug = meta.title || tender?.title || fallbackTitleFromLabel(meta.label, meta.originalName) || tenderId;

  const cdFilename = parseContentDispositionFilename(meta.contentDisposition);
  // A noisy address name (`1702345678.pdf`, `download`) loses to a readable Content-Disposition name.
  const originalName =
    (!readsLikeWords(meta.originalName) && readsLikeWords(cdFilename) ? cdFilename : meta.originalName) ||
    cdFilename ||
    undefined;
  const combinedHint = [originalName, meta.label, cdFilename].filter(Boolean).join(' ');
  const effectiveDocType = meta.docType || inferDocType(combinedHint, meta.originalUrl);

  const rawExt =
    meta.extension ||
    (originalName ? path.extname(originalName) : '') ||
    (cdFilename ? path.extname(cdFilename) : '') ||
    '.pdf';
  const ext = (rawExt.startsWith('.') ? rawExt : `.${rawExt}`).toLowerCase();

  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  const existingDossiers =
    meta.existingDossiers ?? (Array.isArray(tender?.cached_dossiers) ? tender.cached_dossiers : []);

  const exactHashMatch = existingDossiers.find(d => d.sha256 === sha256);
  if (exactHashMatch) {
    const existingDiskName = safeDecodeURIComponent(path.basename(exactHashMatch.localPath || ''));
    const existingDiskPath = existingDiskName ? path.resolve(tenderDir, existingDiskName) : '';
    if (existingDiskPath && fs.existsSync(existingDiskPath)) {
      return {
        ...exactHashMatch,
        originalUrl: exactHashMatch.originalUrl || meta.originalUrl || '',
        ...(isTemplateDossierLabel(exactHashMatch.label) && meta.label && !isTemplateDossierLabel(meta.label)
          ? { label: meta.label }
          : {}),
        ...(meta.clientDocument !== undefined ? { clientDocument: meta.clientDocument } : {})
      };
    }
  }

  const startIdx = meta.index && meta.index > 0 ? meta.index : 1;
  let resolvedIdx = startIdx;
  let version: number | undefined;
  let filename = '';
  let alreadyExistsWithSameBytes = false;

  for (let idx = startIdx; idx < startIdx + 50; idx++) {
    const candidate = generateCanonicalFilename({
      portalCode,
      referenceNo,
      title: titleForSlug,
      tenderId,
      docType: effectiveDocType,
      index: idx,
      buffer,
      extension: ext
    }).filename;
    const candidatePath = path.resolve(tenderDir, candidate);

    if (!fs.existsSync(candidatePath)) {
      filename = candidate;
      resolvedIdx = idx;
      break;
    }

    const diskHash = computeFileSha256(candidatePath);
    if (diskHash === sha256) {
      filename = candidate;
      resolvedIdx = idx;
      alreadyExistsWithSameBytes = true;
      break;
    }

    const ownerDossier = existingDossiers.find(
      d => safeDecodeURIComponent(path.basename(d.localPath || '')).toLowerCase() === candidate.toLowerCase()
    );
    const hasTenderContext = Boolean(tender || meta.existingDossiers !== undefined);
    const isSameUrl =
      Boolean(meta.originalUrl) &&
      ((ownerDossier && ownerDossier.originalUrl === meta.originalUrl) || (!ownerDossier && !hasTenderContext));

    if (isSameUrl) {
      for (let v = 2; v <= 20; v++) {
        const versioned = generateCanonicalFilename({
          portalCode,
          referenceNo,
          title: titleForSlug,
          tenderId,
          docType: effectiveDocType,
          index: idx,
          version: v,
          buffer,
          extension: ext
        }).filename;
        const versionedPath = path.resolve(tenderDir, versioned);
        if (!fs.existsSync(versionedPath)) {
          filename = versioned;
          resolvedIdx = idx;
          version = v;
          break;
        }
        if (computeFileSha256(versionedPath) === sha256) {
          filename = versioned;
          resolvedIdx = idx;
          version = v;
          alreadyExistsWithSameBytes = true;
          break;
        }
      }
      if (filename) break;
    }
  }

  if (!filename) {
    filename = generateCanonicalFilename({
      portalCode,
      referenceNo,
      title: titleForSlug,
      tenderId,
      docType: effectiveDocType,
      index: startIdx + (Date.now() % 1000),
      buffer,
      extension: ext
    }).filename;
  }

  const finalPath = path.resolve(tenderDir, filename);
  if (!alreadyExistsWithSameBytes) {
    const tempPath = path.resolve(tenderDir, `.${filename}.tmp-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`);
    try {
      fs.writeFileSync(tempPath, buffer);
      fs.renameSync(tempPath, finalPath);
    } catch (err) {
      try {
        if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
      } catch {
        /* temp file cleanup is best-effort */
      }
      throw err;
    }
  }

  const mimeType = meta.mimeType || getMimeTypeFromExt(filename);
  const webUrl = `/api/dossiers/${encodeURIComponent(tenderId)}/${encodeURIComponent(filename)}`;

  let friendlyLabel = isGenericOrNoisyLabel(meta.label)
    ? formatDocTypeDisplayLabel(effectiveDocType, resolvedIdx)
    : meta.label!.trim();
  if (version && version > 1 && !/\bupdated\b/i.test(friendlyLabel)) {
    friendlyLabel = `${friendlyLabel} (Updated)`;
  }

  return {
    label: friendlyLabel,
    localPath: webUrl,
    originalUrl: meta.originalUrl || '',
    originalName: originalName || filename,
    mimeType,
    sha256,
    sizeBytes: buffer.length,
    docType: effectiveDocType,
    addedAt: new Date().toISOString(),
    source: meta.source || 'portal_scrape',
    ...(meta.clientDocument !== undefined ? { clientDocument: meta.clientDocument } : {})
  };
}
