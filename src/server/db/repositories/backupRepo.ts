import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import {
  createFullBackupBundle,
  resolveInsideRoot,
  verifyBackupBundle,
  type VerifiedBackupBundle,
  type ZipEntry
} from '../../domain/zipArchive.js';
import { db, BACKUPS_DIR, DB_PATH, FIRM_VAULT_DIR, PROPOSALS_DIR } from '../connection.js';
import { asErrorLike, reportIgnoredError } from '../../../shared/errors.js';

/** Database backups: online backup, verified bundle listing and one-click restore from *_bundle.zip. */

function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    /* missing path counts as no file */
    return false;
  }
}

/**
 * Writes one backup as a single verified `*_bundle.zip`. The database is first copied to a private temp
 * folder, bundled, the bundle re-read and verified, then the temp copy is removed. If bundling or
 * verification fails, the plain `.db` is kept under its normal name so a backup is never lost.
 */
async function writeBundledBackup(
  dbName: string,
  bundleName: string
): Promise<{ bundlePath: string | null; dbPath: string }> {
  const dbPath = path.resolve(BACKUPS_DIR, dbName);
  const bundlePath = path.resolve(BACKUPS_DIR, bundleName);
  const tmpDir = path.resolve(BACKUPS_DIR, `.tmp-backup-${process.pid}-${Date.now()}`);
  fs.mkdirSync(tmpDir, { recursive: true });
  const tmpDb = path.resolve(tmpDir, dbName);
  try {
    await db.backup(tmpDb);
    try {
      createFullBackupBundle({
        dbBackupPath: tmpDb,
        firmVaultDir: FIRM_VAULT_DIR,
        proposalsDir: PROPOSALS_DIR,
        destZipPath: bundlePath
      });
      verifyBackupBundle(bundlePath);
      return { bundlePath, dbPath };
    } catch (bundleErrCaught) {
      const bundleErr = asErrorLike(bundleErrCaught);
      console.warn(
        `[Tender Tracker DB] Backup bundle failed, keeping database-only copy ${dbName}:`,
        bundleErr?.message || String(bundleErr)
      );
      if (isFile(bundlePath)) fs.rmSync(bundlePath, { force: true });
      fs.copyFileSync(tmpDb, dbPath);
      return { bundlePath: null, dbPath };
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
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
    const result = await writeBundledBackup(dbName, bundleName);
    console.log(`[Tender Tracker DB] Daily backup generated: ${result.bundlePath ?? result.dbPath}`);

    // Prune backups older than 15 days
    const files = fs.readdirSync(BACKUPS_DIR);
    const now = Date.now();
    for (const f of files) {
      if (!/\.(?:db|sqlite|zip)$/i.test(f)) continue;
      const filePath = path.resolve(BACKUPS_DIR, f);
      const stat = fs.statSync(filePath);
      if (stat.isFile() && now - stat.mtimeMs > 15 * 24 * 60 * 60 * 1000) {
        fs.unlinkSync(filePath);
      }
    }
    return result.bundlePath
      ? { success: true, bundlePath: result.bundlePath }
      : { success: true, path: result.dbPath };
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
}

export function listBackups(): BackupInfo[] {
  return fs
    .readdirSync(BACKUPS_DIR)
    .filter(f => !f.startsWith('.') && (f.endsWith('.db') || f.endsWith('.zip')))
    .map(name => {
      const stat = fs.statSync(path.resolve(BACKUPS_DIR, name));
      return { name, created_at: stat.mtime.toISOString(), size_bytes: stat.size };
    })
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

/** On-demand backup. Unlike the daily one, it never skips. Returns the bundle entry (or the `.db` if bundling failed). */
export async function backupNow(): Promise<BackupInfo | null> {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
  try {
    const bundleName = `tender_tracker_${stamp}_manual_bundle.zip`;
    const result = await writeBundledBackup(`tender_tracker_${stamp}_manual.db`, bundleName);
    const name = result.bundlePath ? bundleName : path.basename(result.dbPath);
    const entry = listBackups().find(b => b.name === name) ?? null;
    if (!entry) return null;
    return result.bundlePath ? { ...entry, bundle_name: bundleName } : entry;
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

function writeEntriesUnder(root: string, prefix: string, entries: ZipEntry[]): void {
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
 * One-click restore from a verified `*_bundle.zip` (Upgrade 4.1).
 *
 * 1. Verifies CRC-32, the SHA-256 manifest and Zip-Slip safety before touching live data.
 * 2. Stages every file in a temp folder under `data/backups/` and runs `PRAGMA integrity_check`.
 * 3. Takes a `pre_restore` safety `.db` + `_bundle.zip` of the current state.
 * 4. Swaps `firm-vault/` and `proposals/` by directory rename and copies the database over the live
 *    connection with the SQLite backup API, then runs `postRestore` (schema migrations).
 * 5. On any failure after step 3 the directories are swapped back and the safety database re-applied.
 */
export async function restoreBackupBundle(
  bundleName: string,
  opts: { postRestore?: () => void; bundlePath?: string } = {}
): Promise<RestoreBackupResult> {
  if (restoreInProgress) throw new BackupRestoreError('Another restore is already running');
  restoreInProgress = true;
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
  const stagingRoot = path.resolve(BACKUPS_DIR, `.restore-staging-${stamp}-${process.pid}`);
  try {
    const zipPath = opts.bundlePath ?? path.resolve(BACKUPS_DIR, bundleName);
    let verified: VerifiedBackupBundle;
    try {
      verified = verifyBackupBundle(zipPath);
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
    } catch (errCaught) {
      if (errCaught instanceof BackupRestoreError) throw errCaught;
      throw new BackupRestoreError('Bundle database could not be opened');
    } finally {
      probe.close();
    }

    // 3. Safety snapshot of the current state
    const safetyName = `tender_tracker_${stamp}_pre_restore.db`;
    const safetyPath = path.resolve(BACKUPS_DIR, safetyName);
    const safetyBundleName = `tender_tracker_${stamp}_pre_restore_bundle.zip`;
    await db.backup(safetyPath);
    let safetyBundle: string | null = safetyBundleName;
    try {
      createFullBackupBundle({
        dbBackupPath: safetyPath,
        firmVaultDir: FIRM_VAULT_DIR,
        proposalsDir: PROPOSALS_DIR,
        destZipPath: path.resolve(BACKUPS_DIR, safetyBundleName)
      });
    } catch (errCaught) {
      safetyBundle = null;
      reportIgnoredError('BackupRestore', errCaught);
    }

    // 4. Swap
    const parkedVault = path.resolve(stagingRoot, 'previous-firm-vault');
    const parkedProposals = path.resolve(stagingRoot, 'previous-proposals');
    let vaultSwapped = false;
    let proposalsSwapped = false;
    let dbTouched = false;
    try {
      swapDirectory(FIRM_VAULT_DIR, stagedVault, parkedVault);
      vaultSwapped = true;
      swapDirectory(PROPOSALS_DIR, stagedProposals, parkedProposals);
      proposalsSwapped = true;
      dbTouched = true;
      await overwriteLiveDatabase(stagedDb);
      opts.postRestore?.();
    } catch (errCaught) {
      // 5. Roll back
      try {
        if (dbTouched) await overwriteLiveDatabase(safetyPath);
        if (proposalsSwapped) unswapDirectory(PROPOSALS_DIR, parkedProposals);
        if (vaultSwapped) unswapDirectory(FIRM_VAULT_DIR, parkedVault);
      } catch (rollbackErr) {
        reportIgnoredError('BackupRestore', rollbackErr);
      }
      throw errCaught;
    }

    console.log(`[Tender Tracker DB] Restored from ${path.basename(zipPath)} (safety copy: ${safetyName})`);
    return {
      restoredFrom: path.basename(zipPath),
      safetyBackup: safetyName,
      safetyBundle,
      vaultFiles: verified.vaultFiles.length,
      proposalFiles: verified.proposalFiles.length,
      manifestCreatedAt: verified.manifest.createdAt ?? null
    };
  } finally {
    restoreInProgress = false;
    try {
      fs.rmSync(stagingRoot, { recursive: true, force: true });
    } catch (errCaught) {
      reportIgnoredError('BackupRestore', errCaught);
    }
  }
}
