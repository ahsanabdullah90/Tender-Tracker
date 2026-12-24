import fs from 'fs';
import path from 'path';
import { BACKUPS_DIR } from '../domain/paths.js';
import { backupTime, isBundleName } from '../domain/backupPolicy.js';
import { readBackupArchive } from '../domain/backupArchive.js';
import { resolveInsideRoot } from '../domain/zipArchive.js';
import { getAppSetting, setAppSetting } from '../db/repositories/appSettingsRepo.js';
import { writeEntriesUnder } from '../db/repositories/backupRepo.js';
import { RESTORE_DRILL_KEY, countLiveTenders, inspectRestoredDatabase } from '../db/repositories/restoreDrillRepo.js';
import type { RestoreDrillResult } from '../../shared/healthReport.js';
import { getPktDateKey } from '../../shared/pktDate.js';
import { asErrorLike, reportIgnoredError } from '../../shared/errors.js';

/**
 * UP-8: once a month, restores the newest daily backup into a temporary folder inside `backups/`, checks it (the
 * bundle's hashes, the database's `integrity_check`, the tender count and the saved files the database lists), then
 * deletes the copy. It never touches the live database or folders.
 */

const STAGING_PREFIX = '.restore-drill-';
/** A failed drill is tried again after this long instead of waiting for next month. */
const RETRY_AFTER_FAILURE_MS = 24 * 3_600_000;
const MAX_DETAIL = 200;

export function readRestoreDrill(): RestoreDrillResult | null {
  const raw = getAppSetting(RESTORE_DRILL_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as RestoreDrillResult;
    return typeof parsed.at === 'string' && typeof parsed.ok === 'boolean' ? parsed : null;
  } catch (err) {
    reportIgnoredError('RestoreDrill.read', err);
    return null;
  }
}

export function isRestoreDrillDue(last: RestoreDrillResult | null, nowMs: number): boolean {
  if (!last) return true;
  if (!last.ok) return nowMs - Date.parse(last.at) >= RETRY_AFTER_FAILURE_MS;
  return getPktDateKey(last.at).slice(0, 7) !== getPktDateKey(nowMs).slice(0, 7);
}

function newestBundle(dir: string): { name: string; time: number } | null {
  if (!fs.existsSync(dir)) return null;
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter(e => e.isFile() && isBundleName(e.name))
    .map(e => ({
      name: e.name,
      time: backupTime({ name: e.name, mtimeMs: fs.statSync(path.join(dir, e.name)).mtimeMs })
    }))
    .reduce<{ name: string; time: number } | null>((best, b) => (!best || b.time > best.time ? b : best), null);
}

/** Removes a copy left behind by a drill that was interrupted. */
function removeLeftovers(dir: string): void {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory() && e.name.startsWith(STAGING_PREFIX))
      fs.rmSync(path.join(dir, e.name), { recursive: true, force: true });
  }
}

type Checked = Pick<RestoreDrillResult, 'ok' | 'detail' | 'tenders' | 'liveTenders' | 'files' | 'missingFiles'>;

function restoreAndCheck(zipPath: string, staging: string): Checked {
  const archive = readBackupArchive(zipPath); // CRC-32 and the SHA-256 manifest
  fs.mkdirSync(staging, { recursive: true });
  writeEntriesUnder(path.join(staging, 'firm-vault'), 'firm-vault/', archive.vaultFiles);
  writeEntriesUnder(path.join(staging, 'proposals'), 'proposals/', archive.proposalFiles);
  writeEntriesUnder(path.join(staging, 'dossiers'), 'dossiers/', archive.dossierFiles);
  const dbPath = path.join(staging, 'restore.db');
  fs.writeFileSync(dbPath, archive.database.data);

  const facts = inspectRestoredDatabase(dbPath);
  const liveTenders = countLiveTenders();
  const listed = facts.files.filter(f => /^(firm-vault|proposals)\//.test(f));
  const missingFiles = listed.filter(f => {
    const restored = resolveInsideRoot(staging, f);
    return !restored || !fs.existsSync(restored);
  }).length;
  const counts = { tenders: facts.tenders, liveTenders, files: listed.length - missingFiles, missingFiles };
  if (facts.integrity !== 'ok') return { ok: false, detail: facts.integrity.slice(0, MAX_DETAIL), ...counts };
  if (facts.tenders === 0 && liveTenders > 0) return { ok: false, detail: 'The copy holds no tenders.', ...counts };
  return { ok: true, detail: null, ...counts };
}

/** Runs the drill now and saves the result. Returns null, saving nothing, when there is no backup to try yet. */
export function runRestoreDrill(opts: { nowMs?: number; backupsDir?: string } = {}): RestoreDrillResult | null {
  const nowMs = opts.nowMs ?? Date.now();
  const dir = opts.backupsDir ?? BACKUPS_DIR;
  const newest = newestBundle(dir);
  if (!newest) return null;
  removeLeftovers(dir);
  const staging = path.join(dir, `${STAGING_PREFIX}${process.pid}-${Date.now()}`);
  let checked: Checked;
  const startedAt = performance.now();
  try {
    checked = restoreAndCheck(path.join(dir, newest.name), staging);
  } catch (err) {
    const detail = asErrorLike(err).message.slice(0, MAX_DETAIL);
    checked = { ok: false, detail, tenders: 0, liveTenders: 0, files: 0, missingFiles: 0 };
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
  const result: RestoreDrillResult = {
    at: new Date(nowMs).toISOString(),
    backup: newest.name,
    backupAt: new Date(newest.time).toISOString(),
    ...checked
  };
  const tookMs = Math.round(performance.now() - startedAt); // the app is busy for this long
  if (result.ok) console.log(`[Tender Tracker DB] Restore drill passed on ${result.backup} in ${tookMs} ms.`);
  else console.error(`[Tender Tracker DB] Restore drill failed on ${result.backup}: ${result.detail}`);
  setAppSetting(RESTORE_DRILL_KEY, JSON.stringify(result));
  return result;
}

/** The scheduler's entry: runs the drill when this month has none yet, or the last one failed a day ago. */
export function runRestoreDrillIfDue(nowMs: number = Date.now()): RestoreDrillResult | null {
  return isRestoreDrillDue(readRestoreDrill(), nowMs) ? runRestoreDrill({ nowMs }) : null;
}
