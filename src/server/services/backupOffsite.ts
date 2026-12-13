/**
 * Weekly off-PC copy of the newest backup bundle to OneDrive (`<OneDrive>\DNK Work\Tender Tracker Backups\`), keeping
 * the newest 4 there. Skips quietly when OneDrive is not available; the last outcome is kept in `app_settings`
 * (`backup_offsite_status`) and shown in Settings > Data > Backups.
 */
import fs from 'fs';
import path from 'path';
import { BACKUPS_DIR } from '../domain/paths.js';
import { backupTime, isBundleName, isRotatingBackupName, selectOffsiteToDelete } from '../domain/backupPolicy.js';
import { getAppSetting, setAppSetting } from '../db/repositories/appSettingsRepo.js';
import { asErrorLike } from '../../shared/errors.js';
import { isDirectory } from './bidFolderFs.js';
import { oneDriveRoot } from './bidFolderSettings.js';

const OFFSITE_STATUS_KEY = 'backup_offsite_status';
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface OffsiteStatus {
  lastCopyAt: string | null;
  lastCopyFile: string | null;
  lastAttemptAt: string | null;
  outcome: 'copied' | 'skipped' | 'failed' | null;
  reason: string | null;
}

const EMPTY_STATUS: OffsiteStatus = {
  lastCopyAt: null,
  lastCopyFile: null,
  lastAttemptAt: null,
  outcome: null,
  reason: null
};

export function getOffsiteStatus(): OffsiteStatus {
  try {
    const parsed = JSON.parse(getAppSetting(OFFSITE_STATUS_KEY) || 'null') as Partial<OffsiteStatus> | null;
    return parsed && typeof parsed === 'object' ? { ...EMPTY_STATUS, ...parsed } : { ...EMPTY_STATUS };
  } catch {
    /* unreadable status: start over */
    return { ...EMPTY_STATUS };
  }
}

/** The OneDrive backup folder, or why it is not available. */
export function resolveOffsiteDir(): { dir: string } | { reason: string } {
  const root = oneDriveRoot();
  if (!root || !isDirectory(root)) return { reason: 'OneDrive is not available on this PC.' };
  const work = path.join(root, 'DNK Work');
  if (!isDirectory(work)) return { reason: 'The OneDrive folder "DNK Work" was not found.' };
  return { dir: path.join(work, 'Tender Tracker Backups') };
}

function record(next: Partial<OffsiteStatus>, now: number): void {
  const prev = getOffsiteStatus();
  const merged: OffsiteStatus = { ...prev, ...next, lastAttemptAt: new Date(now).toISOString() };
  const unchanged =
    next.outcome !== 'copied' &&
    prev.outcome === next.outcome &&
    prev.reason === next.reason &&
    prev.lastAttemptAt !== null &&
    now - Date.parse(prev.lastAttemptAt) < DAY_MS;
  if (!unchanged) setAppSetting(OFFSITE_STATUS_KEY, JSON.stringify(merged));
}

/** Newest `tender_tracker_*_bundle.zip` in the backups folder. */
function newestBundle(backupsDir: string): string | null {
  let best: { name: string; time: number } | null = null;
  for (const e of fs.readdirSync(backupsDir, { withFileTypes: true })) {
    if (!e.isFile() || !isRotatingBackupName(e.name) || !isBundleName(e.name)) continue;
    const mtimeMs = fs.statSync(path.resolve(backupsDir, e.name)).mtimeMs;
    const time = backupTime({ name: e.name, mtimeMs });
    if (!best || time > best.time) best = { name: e.name, time };
  }
  return best?.name ?? null;
}

export type OffsiteResult = 'copied' | 'not-due' | 'skipped' | 'failed';

/** Copies the newest bundle to OneDrive when the last copy is a week old (or there was none). */
export function runOffsiteCopy(opts: { now?: number; backupsDir?: string } = {}): OffsiteResult {
  const now = opts.now ?? Date.now();
  const backupsDir = opts.backupsDir ?? BACKUPS_DIR;
  const last = getOffsiteStatus().lastCopyAt;
  if (last && now - Date.parse(last) < WEEK_MS) return 'not-due';

  const target = resolveOffsiteDir();
  if ('reason' in target) {
    record({ outcome: 'skipped', reason: target.reason }, now);
    return 'skipped';
  }
  try {
    const name = newestBundle(backupsDir);
    if (!name) {
      record({ outcome: 'skipped', reason: 'No backup bundle exists yet.' }, now);
      return 'skipped';
    }
    fs.mkdirSync(target.dir, { recursive: true });
    const finalPath = path.resolve(target.dir, name);
    const partPath = `${finalPath}.part`;
    fs.copyFileSync(path.resolve(backupsDir, name), partPath);
    fs.renameSync(partPath, finalPath);

    const copies = fs
      .readdirSync(target.dir, { withFileTypes: true })
      .filter(e => e.isFile() && isRotatingBackupName(e.name) && isBundleName(e.name))
      .map(e => ({
        name: e.name,
        time: backupTime({ name: e.name, mtimeMs: fs.statSync(path.resolve(target.dir, e.name)).mtimeMs })
      }));
    for (const old of selectOffsiteToDelete(copies)) fs.rmSync(path.resolve(target.dir, old), { force: true });

    record({ outcome: 'copied', reason: null, lastCopyAt: new Date(now).toISOString(), lastCopyFile: name }, now);
    return 'copied';
  } catch (err) {
    record({ outcome: 'failed', reason: asErrorLike(err)?.message || 'The copy to OneDrive failed.' }, now);
    return 'failed';
  }
}
