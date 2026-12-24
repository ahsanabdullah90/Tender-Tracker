import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { resolveInsideRoot, type ZipEntry } from '../../domain/zipArchive.js';
import { readBackupArchive, type LoadedBackupArchive } from '../../domain/backupArchive.js';
import {
  backupTime,
  classifyRotation,
  isBundleName,
  isRotatingBackupName,
  type BackupKind
} from '../../domain/backupPolicy.js';
import { db, BACKUPS_DIR, DB_PATH, DOSSIERS_DIR, FIRM_VAULT_DIR, PROPOSALS_DIR } from '../connection.js';
import { ensureSearchIndex } from '../searchIndex.js';
import { SAFETY_DIR, createSafetyBackup, pruneSafetyFolder, writeCompactBundle } from './backupCompactRepo.js';
import { captureLocalMachineState, restoreLocalMachineState } from './machineSecretsRepo.js';
import { setAppSetting } from './appSettingsRepo.js';
import { QUICK_CHECK_KEY } from './dbCheckRepo.js';
import { asErrorLike, reportIgnoredError } from '../../../shared/errors.js';

/** Database backups: compact verified bundles, rotation, the `safety/` folder, listing and one-click restore. */

function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    /* missing path counts as no file */
    return false;
  }
}

function topLevelFiles(): { name: string; mtimeMs: number; size: number }[] {
  return fs
    .readdirSync(BACKUPS_DIR, { withFileTypes: true })
    .filter(e => e.isFile() && !e.name.startsWith('.'))
    .map(e => {
      const stat = fs.statSync(path.resolve(BACKUPS_DIR, e.name));
      return { name: e.name, mtimeMs: stat.mtimeMs, size: stat.size };
    });
}

/**
 * Applies the rotation to top-level `tender_tracker_*` backups (bundles and legacy `.db`): keeps the last 7 days,
 * the newest of each of the last 4 ISO weeks and of the last 6 months. Also removes leftover `-wal`/`-shm` files
 * whose `.db` is gone. Never touches `safety/` or any file not named `tender_tracker_*`.
 */
export function rotateBackups(now: number = Date.now()): string[] {
  const files = topLevelFiles();
  const rotating = files
    .filter(f => isRotatingBackupName(f.name))
    .map(f => ({ name: f.name, time: backupTime({ name: f.name, mtimeMs: f.mtimeMs }) }));
  const removed: string[] = [];
  const drop = (name: string) => {
    if (!fs.existsSync(path.resolve(BACKUPS_DIR, name))) return;
    try {
      fs.rmSync(path.resolve(BACKUPS_DIR, name), { force: true });
      removed.push(name);
    } catch (err) {
      reportIgnoredError('BackupRotation', err);
    }
  };
  for (const [name, label] of classifyRotation(rotating, now)) {
    if (label !== 'expired') continue;
    drop(name);
    if (/\.db$/i.test(name)) {
      drop(`${name}-wal`);
      drop(`${name}-shm`);
    }
  }
  const present = new Set(fs.readdirSync(BACKUPS_DIR));
  for (const f of files) {
    const m = /^(tender_tracker_.*\.db)-(?:wal|shm)$/i.exec(f.name);
    if (m && !present.has(m[1]) && !removed.includes(f.name)) drop(f.name);
  }
  return removed;
}

export async function backupDatabase(): Promise<{
  success: boolean;
  path?: string;
  bundlePath?: string;
  skipped?: boolean;
}> {
  const timestamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 8);
  const dbName = `tender_tracker_${timestamp}.db`;
  const bundleName = `tender_tracker_${timestamp}_bundle.zip`;
  const legacyPath = path.resolve(BACKUPS_DIR, dbName);
  const existingBundle = path.resolve(BACKUPS_DIR, bundleName);

  // Skip if today's backup already exists (bundle, or a legacy loose .db)
  if (isFile(existingBundle)) return { success: true, bundlePath: existingBundle, skipped: true };
  if (isFile(legacyPath)) return { success: true, path: legacyPath, skipped: true };

  try {
    writeCompactBundle(db, existingBundle);
    console.log(`[Tender Tracker DB] Daily backup generated: ${existingBundle}`);
    try {
      rotateBackups();
      pruneSafetyFolder();
    } catch (err) {
      reportIgnoredError('BackupRotation', err);
    }
    return { success: true, bundlePath: existingBundle };
  } catch (err) {
    console.error('Database backup failed:', err);
    return { success: false };
  }
}

export interface BackupInfo {
  name: string;
  created_at: string;
  size_bytes: number;
  bundle_name?: string;
  /** Daily, Weekly or Monthly (by what keeps it), Safety (`safety/` folder) or Older (loose `.db` or foreign name). */
  kind: BackupKind;
}

export function listBackups(now: number = Date.now()): BackupInfo[] {
  const files = topLevelFiles().filter(f => /\.(?:db|zip)$/i.test(f.name));
  const labels = classifyRotation(
    files
      .filter(f => isRotatingBackupName(f.name) && isBundleName(f.name))
      .map(f => ({ name: f.name, time: backupTime({ name: f.name, mtimeMs: f.mtimeMs }) })),
    now
  );
  const top = files.map<BackupInfo>(f => {
    const label = labels.get(f.name);
    const kind: BackupKind = label && label !== 'expired' ? label : 'older';
    return { name: f.name, created_at: new Date(f.mtimeMs).toISOString(), size_bytes: f.size, kind };
  });
  const safety = listSafetyFiles().map<BackupInfo>(f => ({
    name: f.name,
    created_at: new Date(f.mtimeMs).toISOString(),
    size_bytes: f.size,
    kind: 'safety'
  }));
  return [...top, ...safety].sort((a, b) => b.created_at.localeCompare(a.created_at));
}

/** ISO time of the newest daily (non-safety) backup, or `null` when there is none. */
export function getLatestDailyBackupTimestamp(nowMs: number = Date.now()): string | null {
  try {
    const latest = listBackups(nowMs).find(b => b.kind !== 'safety' && isRotatingBackupName(b.name));
    return latest ? latest.created_at : null;
  } catch (err) {
    reportIgnoredError('BackupRepo', err);
    return null;
  }
}

function listSafetyFiles(): { name: string; mtimeMs: number; size: number }[] {
  if (!fs.existsSync(SAFETY_DIR)) return [];
  return fs
    .readdirSync(SAFETY_DIR, { withFileTypes: true })
    .filter(e => e.isFile() && !e.name.startsWith('.') && /\.zip$/i.test(e.name))
    .map(e => {
      const stat = fs.statSync(path.resolve(SAFETY_DIR, e.name));
      return { name: e.name, mtimeMs: stat.mtimeMs, size: stat.size };
    });
}

/** Shrinks the live database file (the monthly tidy-up). Briefly blocks other database work. */
export function vacuumLiveDatabase(): void {
  db.pragma('wal_checkpoint(TRUNCATE)');
  db.exec('VACUUM');
  db.pragma('wal_checkpoint(TRUNCATE)');
}

/** Deletes one safety copy by exact file name (no path parts). Returns false when it does not exist. */
export function deleteSafetyBackup(name: string): boolean {
  const target = resolveInsideRoot(SAFETY_DIR, name);
  if (!target || path.dirname(target) !== SAFETY_DIR || !/\.zip$/i.test(name) || !isFile(target)) return false;
  fs.rmSync(target, { force: true });
  return true;
}

/** On-demand backup. Unlike the daily one, it never skips. Returns the new bundle's entry, or null when it failed. */
export async function backupNow(): Promise<BackupInfo | null> {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
  try {
    const bundleName = `tender_tracker_${stamp}_manual_bundle.zip`;
    writeCompactBundle(db, path.resolve(BACKUPS_DIR, bundleName));
    const entry = listBackups().find(b => b.name === bundleName && b.kind !== 'safety') ?? null;
    return entry ? { ...entry, bundle_name: bundleName } : null;
  } catch (err) {
    console.error('Manual backup failed:', err);
    return null;
  }
}

export interface RestoreBackupResult {
  restoredFrom: string;
  safetyBackup: string;
  safetyBundle: string | null;
  vaultFiles: number;
  proposalFiles: number;
  /** Own uploaded tender files found in the bundle (D2-4); files already on this PC are left as they are. */
  dossierFiles: number;
  manifestCreatedAt: string | null;
}

/** Raised for operator-correctable restore failures (corrupt/tampered bundle) → HTTP 400. */
export class BackupRestoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackupRestoreError';
  }
}

let restoreInProgress = false;

/** True while a restore or OneDrive Pull is swapping data; the scheduler and auto-push wait (D2-5). */
export function isRestoreInProgress(): boolean {
  return restoreInProgress;
}

/**
 * Written before a restore swaps the live folders and removed when it ends, so a crash in between (D2-6) leaves proof
 * for the next start-up: `recoverInterruptedRestore` puts the previous Firm Vault, proposals and database back.
 */
const RESTORE_MARKER = path.resolve(BACKUPS_DIR, '.restore-in-progress.json');

/** Copies own uploaded files from a bundle into `data/dossiers/`, never replacing a file that is already there. */
function restoreOwnUploads(entries: ZipEntry[]): void {
  for (const entry of entries) {
    const target = resolveInsideRoot(DOSSIERS_DIR, entry.path.slice('dossiers/'.length));
    if (!target) throw new BackupRestoreError(`Unsafe entry path rejected: ${entry.path}`);
    if (fs.existsSync(target)) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, entry.data);
  }
}

/** Writes the bundle entries under `prefix` into `root`, refusing any path that would leave it. */
export function writeEntriesUnder(root: string, prefix: string, entries: ZipEntry[]): void {
  fs.mkdirSync(root, { recursive: true });
  for (const entry of entries) {
    const rel = entry.path.slice(prefix.length);
    const target = resolveInsideRoot(root, rel);
    if (!target) throw new BackupRestoreError(`Unsafe entry path rejected: ${entry.path}`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, entry.data);
  }
}

/** Copies `srcDbPath` over the live database through the SQLite online-backup API (WAL-safe). */
async function overwriteLiveDatabase(srcDbPath: string): Promise<void> {
  const src = new Database(srcDbPath, { readonly: true, fileMustExist: true });
  try {
    await src.backup(DB_PATH);
  } finally {
    src.close();
  }
}

function swapDirectory(liveDir: string, stagedDir: string, parkedDir: string): void {
  if (fs.existsSync(liveDir)) fs.renameSync(liveDir, parkedDir);
  fs.renameSync(stagedDir, liveDir);
}

function unswapDirectory(liveDir: string, parkedDir: string): void {
  if (fs.existsSync(parkedDir)) {
    fs.rmSync(liveDir, { recursive: true, force: true });
    fs.renameSync(parkedDir, liveDir);
  }
}

/**
 * Start-up check (D2-6): when the app was closed or crashed in the middle of a restore, puts the state from before that
 * restore back (database from the rollback copy, previous Firm Vault and proposals folders) and clears the leftovers.
 * Returns true when it had to recover. Safe to run repeatedly; does nothing without the marker.
 */
export async function recoverInterruptedRestore(): Promise<boolean> {
  if (!isFile(RESTORE_MARKER)) return false;
  try {
    let stagingRoot: string | null = null;
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(RESTORE_MARKER, 'utf8'));
      const candidate = (parsed as { stagingRoot?: unknown } | null)?.stagingRoot;
      if (typeof candidate === 'string') stagingRoot = path.resolve(candidate);
    } catch (err) {
      reportIgnoredError('BackupRestore', err);
    }
    if (
      stagingRoot &&
      path.dirname(stagingRoot) === BACKUPS_DIR &&
      path.basename(stagingRoot).startsWith('.restore-staging-') &&
      fs.existsSync(stagingRoot)
    ) {
      const rollbackDb = path.resolve(stagingRoot, 'rollback.db');
      if (isFile(rollbackDb)) {
        await overwriteLiveDatabase(rollbackDb);
        ensureSearchIndex(db);
      }
      unswapDirectory(PROPOSALS_DIR, path.resolve(stagingRoot, 'previous-proposals'));
      unswapDirectory(FIRM_VAULT_DIR, path.resolve(stagingRoot, 'previous-firm-vault'));
      fs.rmSync(stagingRoot, { recursive: true, force: true });
    }
    fs.rmSync(RESTORE_MARKER, { force: true });
    console.warn('[Tender Tracker DB] An unfinished restore was rolled back at start-up.');
    return true;
  } catch (err) {
    reportIgnoredError('BackupRestore', err);
    return false;
  }
}

/**
 * One-click restore from a verified `*_bundle.zip` (Upgrade 4.1).
 *
 * 1. Verifies CRC-32, the SHA-256 manifest and Zip-Slip safety before touching live data.
 * 2. Stages every file in a temp folder under `data/backups/` and runs `PRAGMA integrity_check`.
 * 3. Takes a `pre-restore` safety copy of the current state in `safety/`.
 * 4. Swaps `firm-vault/` and `proposals/` by directory rename and copies the database over the live
 *    connection with the SQLite backup API, then runs `postRestore` (schema migrations).
 * 5. On any failure after step 3 the directories are swapped back and the safety database re-applied.
 */
export async function restoreBackupBundle(
  bundleName: string,
  opts: {
    postRestore?: () => void;
    bundlePath?: string;
    safetyLabel?: string;
    preserveLocalSecrets?: boolean;
    requireNonEmptyTenders?: boolean;
  } = {}
): Promise<RestoreBackupResult> {
  if (restoreInProgress) throw new BackupRestoreError('Another restore is already running');
  restoreInProgress = true;
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
  const stagingRoot = path.resolve(BACKUPS_DIR, `.restore-staging-${stamp}-${process.pid}`);
  let keepForRecovery = false;
  try {
    const zipPath = opts.bundlePath ?? path.resolve(BACKUPS_DIR, bundleName);
    let verified: LoadedBackupArchive;
    try {
      verified = readBackupArchive(zipPath);
    } catch (errCaught) {
      throw new BackupRestoreError(asErrorLike(errCaught)?.message || 'Backup bundle failed verification');
    }

    // 2. Stage
    fs.mkdirSync(stagingRoot, { recursive: true });
    const stagedDb = path.resolve(stagingRoot, 'restore.db');
    fs.writeFileSync(stagedDb, verified.database.data);
    const stagedVault = path.resolve(stagingRoot, 'firm-vault');
    const stagedProposals = path.resolve(stagingRoot, 'proposals');
    writeEntriesUnder(stagedVault, 'firm-vault/', verified.vaultFiles);
    writeEntriesUnder(stagedProposals, 'proposals/', verified.proposalFiles);

    const probe = new Database(stagedDb, { readonly: true, fileMustExist: true });
    try {
      const check = probe.pragma('integrity_check', { simple: true });
      if (check !== 'ok') throw new BackupRestoreError('Bundle database failed SQLite integrity_check');
      const hasTenders = probe.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tenders'").get();
      if (!hasTenders) throw new BackupRestoreError('Bundle database is not a Tender Tracker database');
      if (opts.requireNonEmptyTenders) {
        const countRow = probe.prepare('SELECT COUNT(*) AS c FROM tenders').get() as { c: number } | undefined;
        if (!countRow || countRow.c <= 0) {
          throw new BackupRestoreError('Bundle database has 0 tenders; refusing to restore an empty database.');
        }
      }
    } catch (errCaught) {
      if (errCaught instanceof BackupRestoreError) throw errCaught;
      throw new BackupRestoreError('Bundle database could not be opened');
    } finally {
      probe.close();
    }

    // 3. Safety snapshot of the current state: a compact copy in safety/, plus a full copy for rolling back
    const localSecrets = opts.preserveLocalSecrets ? captureLocalMachineState(db) : null;
    const rollbackDb = path.resolve(stagingRoot, 'rollback.db');
    await db.backup(rollbackDb);
    const safety = createSafetyBackup(opts.safetyLabel || 'pre-restore', db);

    // 4. Swap
    const parkedVault = path.resolve(stagingRoot, 'previous-firm-vault');
    const parkedProposals = path.resolve(stagingRoot, 'previous-proposals');
    let vaultSwapped = false;
    let proposalsSwapped = false;
    let dbTouched = false;
    fs.writeFileSync(RESTORE_MARKER, JSON.stringify({ stagingRoot, startedAt: new Date().toISOString() }));
    try {
      // A hand-made safety zip holds the database only: Firm Vault and proposals stay as they are.
      if (!verified.legacy) {
        swapDirectory(FIRM_VAULT_DIR, stagedVault, parkedVault);
        vaultSwapped = true;
        swapDirectory(PROPOSALS_DIR, stagedProposals, parkedProposals);
        proposalsSwapped = true;
      }
      dbTouched = true;
      await overwriteLiveDatabase(stagedDb);
      ensureSearchIndex(db); // backups leave the search index out
      opts.postRestore?.();
      if (localSecrets) restoreLocalMachineState(localSecrets, db);
      setAppSetting(QUICK_CHECK_KEY, null); // H-2: this file has not been checked on this PC yet
      restoreOwnUploads(verified.dossierFiles);
    } catch (errCaught) {
      // 5. Roll back
      try {
        if (dbTouched) await overwriteLiveDatabase(rollbackDb);
        if (proposalsSwapped) unswapDirectory(PROPOSALS_DIR, parkedProposals);
        if (vaultSwapped) unswapDirectory(FIRM_VAULT_DIR, parkedVault);
      } catch (rollbackErr) {
        // Keep the staging folder and the marker: the next start-up tries the rollback again.
        keepForRecovery = true;
        reportIgnoredError('BackupRestore', rollbackErr);
      }
      throw errCaught;
    }

    console.log(`[Tender Tracker DB] Restored from ${path.basename(zipPath)} (safety copy: ${safety.name})`);
    return {
      restoredFrom: path.basename(zipPath),
      safetyBackup: safety.name,
      safetyBundle: safety.name,
      vaultFiles: verified.vaultFiles.length,
      proposalFiles: verified.proposalFiles.length,
      dossierFiles: verified.dossierFiles.length,
      manifestCreatedAt: verified.manifest.createdAt ?? null
    };
  } finally {
    restoreInProgress = false;
    try {
      if (!keepForRecovery) {
        fs.rmSync(RESTORE_MARKER, { force: true });
        fs.rmSync(stagingRoot, { recursive: true, force: true });
      }
    } catch (errCaught) {
      reportIgnoredError('BackupRestore', errCaught);
    }
  }
}
