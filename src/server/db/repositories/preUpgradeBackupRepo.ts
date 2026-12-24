import fs from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import { BACKUPS_DIR } from '../../domain/paths.js';
import { reportIgnoredError } from '../../../shared/errors.js';
import { setBeforeMigrationsHook, type PendingMigrationsInfo } from '../migrations.js';
import { db } from '../connection.js';
import { writeCompactBundle } from './backupCompactRepo.js';

/**
 * UP-1: a verified copy of the database before an upgrade changes its shape. When the app starts and migrations are
 * pending, `data/backups/pre-upgrade-v<N>/pre-upgrade-v<N>.zip` is written first (N is the schema version being left),
 * with the same method as `npm run backup:safety` (`VACUUM INTO`, integrity check, tender count match, bundle check).
 * If the copy fails the error stops the start-up before any migration runs, so a bad upgrade can always be undone.
 */

/** Exit code the launcher recognises as "refused to start: the safety copy could not be made". */
export const PRE_UPGRADE_EXIT_CODE = 78;

/** How many pre-upgrade folders are kept (the newest). */
export const PRE_UPGRADE_KEEP = 3;

const FOLDER_PATTERN = /^pre-upgrade-v\d+$/;

export class PreUpgradeBackupError extends Error {
  readonly code = 'PRE_UPGRADE_BACKUP_FAILED';
  constructor(
    readonly fromVersion: number,
    cause: unknown
  ) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(
      `Tender Tracker could not make the safety copy of the database before upgrading it (from version ${fromVersion}): ${reason}. ` +
        'Nothing was changed. Free some disk space or check that the data folder can be written to, then start the app again.'
    );
  }
}

export interface PreUpgradeResult {
  zipPath: string;
  sizeBytes: number;
  tenders: number;
}

/** Keeps only the newest `keep` pre-upgrade folders. Touches nothing else in the backups folder. */
export function prunePreUpgradeFolders(backupsDir: string = BACKUPS_DIR, keep: number = PRE_UPGRADE_KEEP): string[] {
  if (!fs.existsSync(backupsDir)) return [];
  const folders = fs
    .readdirSync(backupsDir, { withFileTypes: true })
    .filter(e => e.isDirectory() && FOLDER_PATTERN.test(e.name))
    .map(e => ({ name: e.name, time: fs.statSync(path.resolve(backupsDir, e.name)).mtimeMs }))
    .sort((a, b) => b.time - a.time);
  const doomed = folders.slice(keep).map(f => f.name);
  for (const name of doomed) {
    try {
      fs.rmSync(path.resolve(backupsDir, name), { recursive: true, force: true });
    } catch (err) {
      reportIgnoredError('PreUpgradeBackup', err);
    }
  }
  return doomed;
}

/**
 * Writes the verified copy for the version being left. A database with no `tenders` table has nothing to protect
 * (first start on an empty data folder), so no copy is made. Throws `PreUpgradeBackupError` when the copy fails.
 */
export function createPreUpgradeCopy(
  database: Database.Database,
  info: Pick<PendingMigrationsInfo, 'fromVersion'>,
  backupsDir: string = BACKUPS_DIR
): PreUpgradeResult | null {
  const hasTenders = database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tenders'").get();
  if (!hasTenders) return null;
  const name = `pre-upgrade-v${info.fromVersion}`;
  const zipPath = path.resolve(backupsDir, name, `${name}.zip`);
  try {
    const written = writeCompactBundle(database, zipPath);
    prunePreUpgradeFolders(backupsDir);
    console.log(`[DB] Pre-upgrade copy saved: ${zipPath} (${(written.sizeBytes / 1024 / 1024).toFixed(1)} MB)`);
    return { zipPath, sizeBytes: written.sizeBytes, tenders: written.tenders };
  } catch (err) {
    throw new PreUpgradeBackupError(info.fromVersion, err);
  }
}

/** Turns the safety copy on for the live database: call once at start-up, before `initDatabase()`. */
export function enablePreUpgradeBackup(): void {
  setBeforeMigrationsHook((database, info) => {
    if (database === db) createPreUpgradeCopy(database, info);
  });
}
