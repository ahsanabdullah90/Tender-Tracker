import fs from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import { openProfileAwareDatabase } from '../profileContext.js';
import { createFullBackupBundle, verifyBackupBundle, type ZipEntryInput } from '../../domain/zipArchive.js';
import { BACKUPS_DIR, DOSSIERS_DIR, FIRM_VAULT_DIR, PROPOSALS_DIR } from '../../domain/paths.js';
import { safeDecodeURIComponent } from '../../../shared/documentUtils.js';
import { SAFETY_DIRNAME, safetyFileName, selectSafetyToDelete } from '../../domain/backupPolicy.js';
import { dropSearchIndex } from '../searchIndex.js';
import { reportIgnoredError } from '../../../shared/errors.js';

/**
 * Compact backups: a `VACUUM INTO` copy of the live database with the search index left out (it is rebuilt on
 * restore), bundled with the Firm Vault and proposals. Takes the source connection as an argument and does not
 * import the app's own connection, so `scripts/backup-safety.ts` can run it read-only while the app is running.
 */

export const SAFETY_DIR = path.resolve(BACKUPS_DIR, SAFETY_DIRNAME);

function countTenders(database: Database.Database): number {
  return (database.prepare('SELECT COUNT(*) AS c FROM tenders').get() as { c: number }).c;
}

/** Own uploads are small; these ceilings keep one oversized file from bloating every daily and sync bundle. */
const OWN_UPLOAD_MAX_FILE_BYTES = 50 * 1024 * 1024;
const OWN_UPLOAD_MAX_TOTAL_BYTES = 300 * 1024 * 1024;
/** One plain path segment: no separators, drive colon, NUL or leading dot (the zip reader rejects those anyway). */
const SAFE_SEGMENT = /^[^\\/:\0.][^\\/:\0]*$/;

/**
 * Files the operator put into the app themselves (D2-4): uploads on a tender's Documents tab, ticked "Client's
 * document" or not, and everything on manual-entry tenders. Portal downloads are left out because they can be fetched
 * again. Read from the copy's `cached_dossiers`, as `dossiers/<tenderId>/<file>` entries; missing, oversized or
 * oddly named files are skipped.
 */
function collectOwnUploadEntries(database: Database.Database, dossiersDir: string = DOSSIERS_DIR): ZipEntryInput[] {
  const rows = database
    .prepare(
      `SELECT id, portal_id, cached_dossiers FROM tenders
       WHERE cached_dossiers LIKE '%manual_upload%' OR cached_dossiers LIKE '%"clientDocument":false%' OR portal_id = 'manual'`
    )
    .all() as { id: string; portal_id: string | null; cached_dossiers: string | null }[];
  const out: ZipEntryInput[] = [];
  let total = 0;
  for (const row of rows) {
    if (!SAFE_SEGMENT.test(row.id)) continue;
    let docs: { localPath?: unknown; source?: unknown; clientDocument?: unknown }[] = [];
    try {
      const parsed: unknown = JSON.parse(row.cached_dossiers || '[]');
      if (Array.isArray(parsed)) docs = parsed;
    } catch (err) {
      reportIgnoredError('BackupOwnUploads', err);
    }
    const seen = new Set<string>();
    for (const doc of docs) {
      if (!doc || typeof doc.localPath !== 'string') continue;
      const own = row.portal_id === 'manual' || doc.source === 'manual_upload' || doc.clientDocument === false;
      const name = safeDecodeURIComponent(path.basename(doc.localPath));
      if (!own || !name || !SAFE_SEGMENT.test(name) || seen.has(name)) continue;
      seen.add(name);
      const file = path.resolve(dossiersDir, row.id, name);
      try {
        const size = fs.statSync(file).size;
        if (size > OWN_UPLOAD_MAX_FILE_BYTES || total + size > OWN_UPLOAD_MAX_TOTAL_BYTES) continue;
        out.push({ archivePath: `dossiers/${row.id}/${name}`, data: fs.readFileSync(file) });
        total += size;
      } catch {
        /* file not on this PC: nothing to back up */
      }
    }
  }
  return out;
}

/**
 * Writes one verified compact bundle at `destZip`. The copy is made in a private temp folder next to it, checked
 * (integrity_check ok, tender count matches the live count) and removed afterwards. Throws, leaving no partial
 * bundle, when any step fails.
 */
export function writeCompactBundle(
  source: Database.Database,
  destZip: string,
  dirs: { firmVaultDir?: string; proposalsDir?: string; dossiersDir?: string } = {}
): { sizeBytes: number; tenders: number } {
  const destDir = path.dirname(destZip);
  fs.mkdirSync(destDir, { recursive: true });
  const tmpDir = path.resolve(destDir, `.tmp-backup-${process.pid}-${Date.now()}`);
  fs.mkdirSync(tmpDir, { recursive: true });
  const dbName = `${path.basename(destZip).replace(/(?:_bundle)?\.zip$/i, '')}.db`;
  const tmpDb = path.resolve(tmpDir, dbName);
  try {
    const before = countTenders(source);
    source.prepare('VACUUM INTO ?').run(tmpDb);
    const after = countTenders(source);

    const copy = openProfileAwareDatabase(tmpDb);
    let copyTenders: number;
    try {
      copyTenders = countTenders(copy);
      dropSearchIndex(copy);
      copy.pragma('journal_mode = DELETE');
      copy.exec('VACUUM');
      if (copy.pragma('integrity_check', { simple: true }) !== 'ok')
        throw new Error('Backup copy failed integrity_check');
      if (countTenders(copy) !== copyTenders) throw new Error('Backup copy lost tenders while compacting');
    } finally {
      copy.close();
    }
    // Writes may land while the copy is taken, so the copy must match the live count before or after it.
    if (copyTenders < Math.min(before, after) || copyTenders > Math.max(before, after)) {
      throw new Error(`Backup copy has ${copyTenders} tenders but the database has ${before}`);
    }

    let dossierEntries: ZipEntryInput[] = [];
    const reader = openProfileAwareDatabase(tmpDb, { readonly: true, fileMustExist: true });
    try {
      dossierEntries = collectOwnUploadEntries(reader, dirs.dossiersDir ?? DOSSIERS_DIR);
    } finally {
      reader.close();
    }

    const bundle = createFullBackupBundle({
      dbBackupPath: tmpDb,
      firmVaultDir: dirs.firmVaultDir ?? FIRM_VAULT_DIR,
      proposalsDir: dirs.proposalsDir ?? PROPOSALS_DIR,
      dossierEntries,
      destZipPath: destZip
    });
    verifyBackupBundle(destZip);
    return { sizeBytes: bundle.sizeBytes, tenders: copyTenders };
  } catch (err) {
    fs.rmSync(destZip, { force: true });
    throw err;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/** Removes safety copies older than 30 days, then the oldest beyond 5. Touches only `safety/`. */
export function pruneSafetyFolder(now: number = Date.now(), dir: string = SAFETY_DIR): string[] {
  if (!fs.existsSync(dir)) return [];
  const items = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter(e => e.isFile() && /\.zip$/i.test(e.name) && !e.name.startsWith('.'))
    .map(e => ({ name: e.name, time: fs.statSync(path.resolve(dir, e.name)).mtimeMs }));
  const doomed = selectSafetyToDelete(items, now);
  for (const name of doomed) {
    try {
      fs.rmSync(path.resolve(dir, name), { force: true });
    } catch (err) {
      reportIgnoredError('BackupSafety', err);
    }
  }
  return doomed;
}

/** Takes a labelled safety copy in `data/backups/safety/` and applies the safety retention. */
export function createSafetyBackup(
  label: string,
  source: Database.Database,
  opts: { now?: Date; dir?: string } = {}
): { name: string; path: string; sizeBytes: number } {
  const dir = opts.dir ?? SAFETY_DIR;
  const now = opts.now ?? new Date();
  let name = safetyFileName(label, now);
  for (let n = 2; fs.existsSync(path.resolve(dir, name)); n++) {
    name = safetyFileName(label, now).replace(/\.zip$/, `-${n}.zip`);
  }
  const dest = path.resolve(dir, name);
  const { sizeBytes } = writeCompactBundle(source, dest);
  pruneSafetyFolder(now.getTime(), dir);
  return { name, path: dest, sizeBytes };
}
