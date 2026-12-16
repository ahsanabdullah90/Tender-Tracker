import fs from 'fs';
import path from 'path';
import { DOSSIERS_DIR, PROPOSALS_DIR, safeJsonParse } from '../db/connection.js';
import { safeDecodeURIComponent } from '../../shared/documentUtils.js';
import {
  KEPT_TRASH_MARKER,
  getMimeTypeFromExt,
  getPathSizeBytes,
  inferDocType,
  purgeTenderDirsOnDisk,
  resolveSafeSubdir
} from '../domain/fileUtils.js';
import { keepOnOtherPcEntry } from './dossierOtherPc.js';
import { getAppSetting, setAppSetting } from '../db/repositories/systemRepo.js';
import {
  enqueuePendingFilePurge,
  getPendingFilePurges,
  deletePendingFilePurge,
  incrementPendingFilePurgeAttempt
} from '../db/repositories/tenderLifecycleRepo.js';
import {
  getAllTenderDossierRows,
  getAllTendersWithDossiers,
  setTenderCachedDossiersRaw
} from '../db/repositories/tendersRepo.js';
import { CachedDossier, DocType } from '../../shared/types.js';
import {
  formatDocTypeDisplayLabel,
  generateCanonicalFilename,
  getPortalFileCode,
  isGenericOrNoisyLabel,
  renameDossierToCanonical,
  safeRenameFile,
  shouldUpgradeDocType
} from './dossierNaming.js';
import { asErrorLike, reportIgnoredError } from '../../shared/errors.js';

export const TRASH_DIR = path.resolve(DOSSIERS_DIR, '.trash');

/** How long a folder parked in `.trash` waits before it is deleted for good (D2-1). */
export const TRASH_RETENTION_DAYS = 14;

// Ensure trash directory exists
if (!fs.existsSync(TRASH_DIR)) {
  try {
    fs.mkdirSync(TRASH_DIR, { recursive: true });
  } catch (err) {
    reportIgnoredError('DossierMaintenance', err);
  }
}

/**
 * Idempotently migrates existing cached dossier filenames on disk (e.g. legacy `*_Doc.pdf` or
 * `PORTAL__REF__type-1__hash8.pdf`) to the unified `{PORTAL}_{Slug}_{DocType}-{N}.{ext}` rule.
 */
export function migrateDossierFilenames(options: { force?: boolean } = {}): {
  tendersUpdated: number;
  filesRenamed: number;
} {
  let tendersUpdated = 0;
  let filesRenamed = 0;
  // New files are already saved under the unified name, so the sweep runs once per install (DA-10).
  if (!options.force && getAppSetting('migration_dossier_filenames_v1_2026_12') === 'done') {
    return { tendersUpdated, filesRenamed };
  }
  if (!fs.existsSync(DOSSIERS_DIR)) return { tendersUpdated, filesRenamed };

  const rows = getAllTendersWithDossiers();
  for (const row of rows) {
    const dossiers = safeJsonParse<CachedDossier[]>(row.cached_dossiers, []);
    if (!Array.isArray(dossiers) || dossiers.length === 0) continue;

    const tenderDir = path.resolve(DOSSIERS_DIR, row.id);
    if (!fs.existsSync(tenderDir)) continue;

    const portalCode = getPortalFileCode(row.portal_id);
    const usedNames = new Set<string>();
    const currentNames = dossiers.map(d => safeDecodeURIComponent(path.basename(d.localPath || '')));
    // Seed usedNames with non-dossier files present in tenderDir so we never clobber them
    try {
      const currentSet = new Set(currentNames.map(n => n.toLowerCase()));
      for (const diskFile of fs.readdirSync(tenderDir)) {
        if (!currentSet.has(diskFile.toLowerCase())) {
          usedNames.add(diskFile.toLowerCase());
        }
      }
    } catch (err) {
      reportIgnoredError('DossierMaintenance', err);
    }

    let rowChanged = false;
    const updatedDossiers: CachedDossier[] = dossiers.map(doc => {
      const srcFilename = safeDecodeURIComponent(path.basename(doc.localPath || ''));
      if (!srcFilename) return doc;
      const srcPath = path.resolve(tenderDir, srcFilename);
      if (!srcPath.startsWith(tenderDir + path.sep) || !fs.existsSync(srcPath)) {
        return doc;
      }

      const inferred = inferDocType(`${doc.originalName || ''} ${doc.label || ''}`, doc.originalUrl);
      const docType: DocType =
        doc.docType && doc.docType !== 'other'
          ? inferred === 'corrigendum'
            ? 'corrigendum'
            : (doc.docType as DocType)
          : inferred;
      const ext = path.extname(srcFilename).toLowerCase() || '.pdf';
      const version = /\bupdated\b/i.test(doc.label || '') ? 2 : undefined;

      let chosenIdx = 1;
      let targetFilename = srcFilename;
      for (let idx = 1; idx <= 50; idx++) {
        const candidate = generateCanonicalFilename({
          portalCode,
          referenceNo: row.reference_no,
          title: row.title,
          tenderId: row.id,
          docType,
          index: idx,
          version,
          extension: ext
        }).filename;

        if (!usedNames.has(candidate.toLowerCase())) {
          const destPath = path.resolve(tenderDir, candidate);
          const blockedByOtherDiskFile =
            candidate.toLowerCase() !== srcFilename.toLowerCase() && fs.existsSync(destPath);
          if (!blockedByOtherDiskFile) {
            targetFilename = candidate;
            chosenIdx = idx;
            break;
          }
        }
      }

      usedNames.add(targetFilename.toLowerCase());

      let nextFilename = srcFilename;
      if (srcFilename !== targetFilename) {
        const destPath = path.resolve(tenderDir, targetFilename);
        if (safeRenameFile(srcPath, destPath)) {
          nextFilename = targetFilename;
          filesRenamed++;
          rowChanged = true;
        }
      }

      const nextLocalPath = `/api/dossiers/${encodeURIComponent(row.id)}/${encodeURIComponent(nextFilename)}`;
      const nextLabel = isGenericOrNoisyLabel(doc.label)
        ? `${formatDocTypeDisplayLabel(docType, chosenIdx)}${version ? ' (Updated)' : ''}`
        : doc.label;

      if (doc.localPath !== nextLocalPath || doc.label !== nextLabel || doc.docType !== docType) {
        rowChanged = true;
      }

      return {
        ...doc,
        localPath: nextLocalPath,
        label: nextLabel,
        docType
      };
    });

    if (rowChanged) {
      setTenderCachedDossiersRaw(row.id, JSON.stringify(updatedDossiers));
      tendersUpdated++;
    }
  }

  setAppSetting('migration_dossier_filenames_v1_2026_12', 'done');
  return { tendersUpdated, filesRenamed };
}

/**
 * One-time local PDF/DOCX text-based docType upgrade for existing cached dossiers whose
 * type was unknown or guessed from URL (`other` / `notice`), renaming upgraded files cleanly.
 */
export async function reclassifyExistingDossiersFromText(options?: {
  force?: boolean;
}): Promise<{ filesReclassified: number }> {
  if (!options?.force && getAppSetting('dossier_text_classify_v1') === 'done') {
    return { filesReclassified: 0 };
  }

  const { extractDocumentText } = await import('./documentExtractor.js');
  const { inferDocTypeFromText } = await import('./documentFieldExtractor.js');
  const rows = getAllTendersWithDossiers();
  let filesReclassified = 0;

  for (const row of rows) {
    const dossiers = safeJsonParse<CachedDossier[]>(row.cached_dossiers, []);
    if (!Array.isArray(dossiers) || dossiers.length === 0) continue;

    const tenderDir = path.resolve(DOSSIERS_DIR, row.id);
    if (!fs.existsSync(tenderDir)) continue;

    let rowChanged = false;
    const updatedList = [...dossiers];
    for (let i = 0; i < updatedList.length; i++) {
      const doc = updatedList[i];
      if (doc.docType && doc.docType !== 'other' && doc.docType !== 'notice') continue;
      if (
        doc.mimeType !== 'application/pdf' &&
        doc.mimeType !== 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' &&
        !/\.(pdf|docx)$/i.test(doc.localPath || '')
      ) {
        continue;
      }

      const filename = safeDecodeURIComponent(path.basename(doc.localPath || ''));
      const diskPath = path.resolve(tenderDir, filename);
      if (!diskPath.startsWith(tenderDir + path.sep) || !fs.existsSync(diskPath)) continue;

      try {
        const buf = fs.readFileSync(diskPath);
        const extracted = await extractDocumentText(buf, doc.mimeType || getMimeTypeFromExt(filename));
        if (!extracted.text || extracted.text.trim().length < 40) continue;

        const nextType = inferDocTypeFromText(extracted.text, (doc.docType as DocType) || 'other');
        if (!shouldUpgradeDocType(doc.docType as DocType | undefined, nextType)) continue;

        const { dossier: renamedDoc, renamed } = renameDossierToCanonical(row, doc, nextType, updatedList);
        updatedList[i] = renamedDoc;
        rowChanged = true;
        if (renamed || renamedDoc.docType !== doc.docType) {
          filesReclassified++;
        }
      } catch (err) {
        reportIgnoredError('DossierMaintenance', err);
      }
    }

    if (rowChanged) {
      setTenderCachedDossiersRaw(row.id, JSON.stringify(updatedList));
    }
  }

  setAppSetting('dossier_text_classify_v1', 'done');
  return { filesReclassified };
}

/** The saved file's path inside the tender's folder, or null when it is missing or unsafe. */
export function cachedDossierPath(tenderId: string, dossier: CachedDossier): string | null {
  const filename = safeDecodeURIComponent(path.basename(dossier.localPath || ''));
  if (!filename) return null;
  const diskPath = path.resolve(DOSSIERS_DIR, tenderId, filename);
  if (!diskPath.startsWith(path.resolve(DOSSIERS_DIR) + path.sep) || !fs.existsSync(diskPath)) return null;
  return diskPath;
}

export function readCachedDossier(tenderId: string, dossier: CachedDossier): Buffer | null {
  const diskPath = cachedDossierPath(tenderId, dossier);
  return diskPath ? fs.readFileSync(diskPath) : null;
}

/** Whether the saved file exists, without reading it (SCR-14). */
export function cachedDossierExists(tenderId: string, dossier: CachedDossier): boolean {
  return cachedDossierPath(tenderId, dossier) !== null;
}

/**
 * Moves tender folder to .trash with retry queue for Windows/Google Drive file locks
 */
export function purgeTenderFiles(tenderIds: string[]): { purged: string[]; queued: string[] } {
  return purgeTenderDirsOnDisk(DOSSIERS_DIR, TRASH_DIR, tenderIds, (id, folderPath, message) =>
    enqueuePendingFilePurge(`purge-${id}-${Date.now()}`, folderPath, message)
  );
}

/**
 * Retries queued file purges from pending_file_purges table
 */
export function retryPendingFilePurges(): number {
  let cleared = 0;
  try {
    const pending = getPendingFilePurges(10);
    for (const item of pending) {
      if (fs.existsSync(item.folder_path)) {
        try {
          fs.rmSync(item.folder_path, { recursive: true, force: true });
          deletePendingFilePurge(item.id);
          cleared++;
        } catch (eCaught) {
          const e = asErrorLike(eCaught);
          incrementPendingFilePurgeAttempt(item.id, e.message);
        }
      } else {
        deletePendingFilePurge(item.id);
        cleared++;
      }
    }
  } catch (err) {
    reportIgnoredError('DossierMaintenance', err);
  }
  return cleared;
}

export interface ReconcileResult {
  orphanFoldersCount: number;
  orphanFolders: { id: string; sizeBytes: number }[];
  missingFilesRemovedFromTenders: number;
  trashCleanedBytes: number;
}

function reconcileOrphanRootDirs(
  rootDir: string,
  trashDir: string,
  existingIdSet: ReadonlySet<string>,
  graceMs: number,
  now: number,
  dryRun: boolean,
  result: ReconcileResult
): void {
  if (!fs.existsSync(rootDir)) return;
  for (const entry of fs.readdirSync(rootDir)) {
    if (entry === '.trash' || entry.startsWith('.')) continue;
    const fullPath = path.resolve(rootDir, entry);
    try {
      const stat = fs.statSync(fullPath);
      if (!stat.isDirectory() || existingIdSet.has(entry)) continue;
      if (graceMs > 0 && now - stat.mtimeMs < graceMs) continue;
      const size = getPathSizeBytes(fullPath);
      result.orphanFoldersCount++;
      result.orphanFolders.push({ id: entry, sizeBytes: size });
      // D2-1: park it in `.trash` for TRASH_RETENTION_DAYS instead of deleting, so a restore or sync can bring it back.
      if (!dryRun) purgeTenderDirsOnDisk(rootDir, trashDir, [entry], undefined, { keep: true });
    } catch (err) {
      reportIgnoredError('DossierMaintenance', err);
    }
  }
}

/**
 * D2-1: puts a parked folder back (newest copy wins) when its tender is in the database again but its live folder is
 * missing, for example after the restore that made it an orphan is undone. Only folders parked by the orphan
 * clean-up (`<id>.kept_<ms>`) come back; a folder whose delete was queued by a purge never does.
 */
function recoverKeptFolders(
  rootDir: string,
  trashDir: string,
  existingIdSet: ReadonlySet<string>,
  dryRun: boolean
): number {
  if (dryRun || !fs.existsSync(trashDir)) return 0;
  const newest = new Map<string, { name: string; stamp: number }>();
  for (const name of fs.readdirSync(trashDir)) {
    const at = name.lastIndexOf(KEPT_TRASH_MARKER);
    if (at <= 0) continue;
    const id = name.slice(0, at);
    const stamp = Number(name.slice(at + KEPT_TRASH_MARKER.length));
    if (!existingIdSet.has(id) || !Number.isFinite(stamp)) continue;
    if (!newest.has(id) || stamp > (newest.get(id)?.stamp ?? 0)) newest.set(id, { name, stamp });
  }
  let recovered = 0;
  for (const [id, { name }] of newest) {
    const live = resolveSafeSubdir(rootDir, id);
    if (!live || fs.existsSync(live)) continue;
    try {
      fs.renameSync(path.resolve(trashDir, name), live);
      recovered++;
    } catch (err) {
      reportIgnoredError('DossierMaintenance', err);
    }
  }
  return recovered;
}

function cleanExpiredTrashDir(trashDir: string, now: number, dryRun: boolean): number {
  let cleanedBytes = 0;
  if (!fs.existsSync(trashDir)) return 0;
  try {
    for (const item of fs.readdirSync(trashDir)) {
      const itemPath = path.resolve(trashDir, item);
      try {
        const stat = fs.statSync(itemPath);
        if (now - stat.mtimeMs > TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000) {
          cleanedBytes += getPathSizeBytes(itemPath);
          if (!dryRun) fs.rmSync(itemPath, { recursive: true, force: true });
        }
      } catch (err) {
        reportIgnoredError('DossierMaintenance', err);
      }
    }
  } catch (err) {
    reportIgnoredError('DossierMaintenance', err);
  }
  return cleanedBytes;
}

/** When the per-file existence check last ran (see `fileCheckEveryMs`). */
let lastFileCheckAt = 0;

/**
 * Reconciles dossiers and proposals on disk with SQLite database
 */
export function reconcileDossiers(
  options: { dryRun?: boolean; graceMinutes?: number; fileCheckEveryMs?: number } = {}
): ReconcileResult {
  const graceMinutes = options.graceMinutes ?? 60;
  const now = Date.now();
  const graceMs = graceMinutes * 60 * 1000;
  const dryRun = Boolean(options.dryRun);

  const result: ReconcileResult = {
    orphanFoldersCount: 0,
    orphanFolders: [],
    missingFilesRemovedFromTenders: 0,
    trashCleanedBytes: 0
  };

  // 1. Find all active and passed tender IDs in SQLite
  const existingRows = getAllTenderDossierRows();
  const existingIdSet = new Set(existingRows.map(r => r.id));

  // 2. Scan dossiers and proposals folders on disk for orphan directories
  reconcileOrphanRootDirs(DOSSIERS_DIR, TRASH_DIR, existingIdSet, graceMs, now, dryRun, result);
  const proposalsTrashDir = path.resolve(PROPOSALS_DIR, '.trash');
  reconcileOrphanRootDirs(PROPOSALS_DIR, proposalsTrashDir, existingIdSet, graceMs, now, dryRun, result);

  // 2b. Bring back parked folders of tenders that exist again, before missing files are dropped from their lists
  const recovered =
    recoverKeptFolders(DOSSIERS_DIR, TRASH_DIR, existingIdSet, dryRun) +
    recoverKeptFolders(PROPOSALS_DIR, proposalsTrashDir, existingIdSet, dryRun);

  // 3. Drop cached_dossiers entries pointing to missing files on disk. With `fileCheckEveryMs` (the 5-minute cycle)
  // the per-file check runs at most that often, or at once when this pass found or brought back a folder (D4-3).
  const folderWork = result.orphanFoldersCount > 0 || recovered > 0;
  const fileCheckDue = !options.fileCheckEveryMs || folderWork || now - lastFileCheckAt >= options.fileCheckEveryMs;
  if (!dryRun && fileCheckDue && fs.existsSync(DOSSIERS_DIR)) {
    lastFileCheckAt = now;
    for (const row of existingRows) {
      const dossiers = safeJsonParse<CachedDossier[]>(row.cached_dossiers, []);
      if (!Array.isArray(dossiers) || dossiers.length === 0) continue;

      const tenderDir = path.resolve(DOSSIERS_DIR, row.id);
      let flagsCleared = false;
      const validDossiers = dossiers.filter(doc => {
        if (!doc || typeof doc.localPath !== 'string' || !doc.localPath.trim()) return false;
        // F-3: a document that only the other PC has (after a Pull) stays listed until its file arrives here
        const onOtherPc = keepOnOtherPcEntry(row.id, doc);
        if (onOtherPc === 'keep') return true;
        if (onOtherPc === 'cleared') flagsCleared = true;
        const filename = safeDecodeURIComponent(path.basename(doc.localPath));
        if (!filename || filename === '.' || filename === '..') return false;
        const diskPath = path.resolve(tenderDir, filename);
        if (!diskPath.startsWith(tenderDir + path.sep)) return false;
        try {
          return fs.existsSync(diskPath) && fs.statSync(diskPath).isFile();
        } catch {
          return false;
        }
      });

      if (validDossiers.length !== dossiers.length || flagsCleared) {
        result.missingFilesRemovedFromTenders += dossiers.length - validDossiers.length;
        setTenderCachedDossiersRaw(row.id, JSON.stringify(validDossiers));
      }
    }
  }

  // 4. Age out .trash/ contents older than TRASH_RETENTION_DAYS in both dossiers and proposals
  result.trashCleanedBytes += cleanExpiredTrashDir(TRASH_DIR, now, dryRun);
  result.trashCleanedBytes += cleanExpiredTrashDir(proposalsTrashDir, now, dryRun);

  return result;
}
