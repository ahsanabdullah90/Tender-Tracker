import fs from 'fs';
import path from 'path';
import { DOSSIERS_DIR, safeJsonParse } from '../db/connection.js';
import { safeDecodeURIComponent } from '../../shared/documentUtils.js';
import { getAllTendersWithDossiers, setTenderCachedDossiersRaw } from '../db/repositories/tendersRepo.js';
import type { CachedDossier } from '../../shared/types.js';
import { reportIgnoredError } from '../../shared/errors.js';

/**
 * Tender documents do not travel in a OneDrive snapshot (F-3), so after a Pull the document lists name files that are
 * only on the other PC. The 5-minute clean-up would drop those entries (and a later Push would spread the empty lists).
 * `markDocumentsOnOtherPc` flags such entries `onOtherPc` instead; the clean-up keeps flagged entries and clears the
 * flag once the file is on this PC.
 */

function fileOnThisPc(tenderId: string, doc: CachedDossier): boolean {
  if (!doc || typeof doc.localPath !== 'string' || !doc.localPath.trim()) return false;
  const filename = safeDecodeURIComponent(path.basename(doc.localPath));
  if (!filename || filename === '.' || filename === '..') return false;
  const tenderDir = path.resolve(DOSSIERS_DIR, tenderId);
  const diskPath = path.resolve(tenderDir, filename);
  if (!diskPath.startsWith(tenderDir + path.sep)) return false;
  try {
    return fs.statSync(diskPath).isFile();
  } catch {
    /* missing file */
    return false;
  }
}

/** Flags every listed document whose file is not on this PC and clears the flag where it is. Returns entries changed. */
export function markDocumentsOnOtherPc(): number {
  let changed = 0;
  for (const row of getAllTendersWithDossiers()) {
    const docs = safeJsonParse<CachedDossier[]>(row.cached_dossiers, []);
    if (!Array.isArray(docs) || docs.length === 0) continue;
    let rowChanged = 0;
    for (const doc of docs) {
      if (!doc || typeof doc !== 'object') continue;
      const present = fileOnThisPc(row.id, doc);
      if (!present && !doc.onOtherPc && typeof doc.localPath === 'string' && doc.localPath.trim()) {
        doc.onOtherPc = true;
        rowChanged++;
      } else if (present && doc.onOtherPc) {
        delete doc.onOtherPc;
        rowChanged++;
      }
    }
    if (rowChanged === 0) continue;
    try {
      setTenderCachedDossiersRaw(row.id, JSON.stringify(docs));
      changed += rowChanged;
    } catch (err) {
      reportIgnoredError('DossierOtherPc', err);
    }
  }
  return changed;
}

/** Clean-up helper: true when a flagged entry should stay; clears the flag (returns 'cleared') when its file is here. */
export function keepOnOtherPcEntry(tenderId: string, doc: CachedDossier): 'keep' | 'cleared' | null {
  if (!doc.onOtherPc) return null;
  if (fileOnThisPc(tenderId, doc)) {
    delete doc.onOtherPc;
    return 'cleared';
  }
  return 'keep';
}
