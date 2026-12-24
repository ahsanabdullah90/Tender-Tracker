/**
 * Slow backup housekeeping run from the scheduler's 30-minute tick: the weekly OneDrive copy of the newest backup,
 * once a day a quick_check of the live database (Health page), once a month a restore drill on the newest backup
 * (UP-8), and once a month, at a quiet hour, a VACUUM of the database.
 */
import { vacuumLiveDatabase } from '../db/index.js';
import { getAppSetting, setAppSetting } from '../db/repositories/appSettingsRepo.js';
import { runOffsiteCopy } from '../services/backupOffsite.js';
import { runDailyQuickCheck } from '../services/healthReport.js';
import { runRestoreDrillIfDue } from '../services/restoreDrill.js';
import { reportIgnoredError } from '../../shared/errors.js';

const VACUUM_LAST_KEY = 'backup_vacuum_last_at';
/** Local hours (from, up to but not including) in which the monthly VACUUM may start. */
const QUIET_HOURS = { from: 3, until: 5 };

const localMonth = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}`;

export type VacuumOutcome = 'ran' | 'not-due' | 'not-quiet-hour' | 'busy';

/** Runs the VACUUM when this calendar month has none yet, it is the quiet hour and no scan or ingest is running. */
export function maybeVacuumLiveDatabase(opts: {
  now?: Date;
  isBusy: () => boolean;
  vacuum?: () => void;
}): VacuumOutcome {
  const now = opts.now ?? new Date();
  const last = getAppSetting(VACUUM_LAST_KEY);
  if (last && Number.isFinite(Date.parse(last)) && localMonth(new Date(last)) === localMonth(now)) return 'not-due';
  if (now.getHours() < QUIET_HOURS.from || now.getHours() >= QUIET_HOURS.until) return 'not-quiet-hour';
  if (opts.isBusy()) return 'busy';
  (opts.vacuum ?? vacuumLiveDatabase)();
  setAppSetting(VACUUM_LAST_KEY, now.toISOString());
  return 'ran';
}

export function getLastVacuumAt(): string | null {
  return getAppSetting(VACUUM_LAST_KEY);
}

export function runBackupMaintenance(opts: { isBusy: () => boolean }): void {
  try {
    runOffsiteCopy();
  } catch (err) {
    reportIgnoredError('BackupOffsite', err);
  }
  try {
    if (!opts.isBusy()) runDailyQuickCheck();
  } catch (err) {
    reportIgnoredError('DailyQuickCheck', err);
  }
  try {
    if (!opts.isBusy()) runRestoreDrillIfDue(); // UP-8: monthly
  } catch (err) {
    reportIgnoredError('RestoreDrill', err);
  }
  try {
    const outcome = maybeVacuumLiveDatabase(opts);
    if (outcome === 'ran') console.log('[Tender Tracker DB] Monthly VACUUM finished.');
  } catch (err) {
    reportIgnoredError('BackupVacuum', err);
  }
}
