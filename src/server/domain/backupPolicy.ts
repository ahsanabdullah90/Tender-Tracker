/**
 * Backup retention rules and file-name checks (pure, no disk access). Used by `backupRepo.ts` and the
 * `backup:safety` script. All dates are UTC, the same clock the backup file names are stamped with.
 *
 * - Top-level `tender_tracker_*` backups: keep every backup of the last 7 days, the newest backup of each of
 *   the last 4 ISO weeks and the newest backup of each of the last 6 months; everything else is expired.
 * - `safety/` copies: removed after 90 days, and the oldest go first when more than 10 remain.
 */

export const SAFETY_DIRNAME = 'safety';
export const DAILY_KEEP_DAYS = 7;
export const WEEKLY_KEEP_WEEKS = 4;
export const MONTHLY_KEEP_MONTHS = 6;
export const SAFETY_MAX_AGE_DAYS = 90;
export const SAFETY_MAX_COUNT = 10;
export const OFFSITE_KEEP_COUNT = 4;

const DAY_MS = 24 * 60 * 60 * 1000;

export type BackupKind = 'daily' | 'weekly' | 'monthly' | 'safety' | 'older';

export interface BackupTimeInput {
  name: string;
  /** File modification time, used when the name carries no usable time. */
  mtimeMs: number;
}

export interface TimedBackup {
  name: string;
  time: number;
}

/** A top-level rotating backup: `tender_tracker_<stamp>` as a `.db` or a `*_bundle.zip`. */
export function isRotatingBackupName(name: string): boolean {
  return /^tender_tracker_[^\\/]*\.(?:db|zip)$/i.test(name);
}

export function isBundleName(name: string): boolean {
  return /^tender_tracker_[^\\/]*_bundle\.zip$/i.test(name);
}

/**
 * When a backup was made: the date (and time, if present) in its name, else the file's modification time.
 * Daily names carry a date only, so the modification time is used when it falls on the same UTC day.
 */
export function backupTime({ name, mtimeMs }: BackupTimeInput): number {
  const m = /^tender_tracker_(\d{4})(\d{2})(\d{2})(?:_(\d{2})(\d{2})(\d{2}))?/.exec(name);
  if (!m) return mtimeMs;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (m[4] !== undefined) return Date.UTC(y, mo - 1, d, Number(m[4]), Number(m[5]), Number(m[6]));
  const dayStart = Date.UTC(y, mo - 1, d);
  if (mtimeMs >= dayStart && mtimeMs < dayStart + DAY_MS) return mtimeMs;
  return dayStart + DAY_MS / 2;
}

/** `YYYY-Www` for the ISO week containing `ms`. */
export function isoWeekKey(ms: number): string {
  const d = new Date(ms);
  const day = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const weekday = day.getUTCDay() || 7;
  day.setUTCDate(day.getUTCDate() + 4 - weekday);
  const yearStart = Date.UTC(day.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((day.getTime() - yearStart) / DAY_MS + 1) / 7);
  return `${day.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

export function monthKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export type RotationLabel = 'daily' | 'weekly' | 'monthly' | 'expired';

/**
 * Decides what each top-level backup is for. A backup inside the last 7 days is `daily`; otherwise the newest
 * backup of each of the last 4 ISO weeks is `weekly`, and the newest of each of the last 6 months `monthly`.
 * Anything else is `expired` and may be deleted.
 */
export function classifyRotation(items: TimedBackup[], now: number): Map<string, RotationLabel> {
  const labels = new Map<string, RotationLabel>();
  const newestFirst = [...items].sort((a, b) => b.time - a.time || a.name.localeCompare(b.name));

  const weekKeys = new Set<string>();
  for (let i = 0; i < WEEKLY_KEEP_WEEKS; i++) weekKeys.add(isoWeekKey(now - i * 7 * DAY_MS));
  const monthKeys = new Set<string>();
  const nowDate = new Date(now);
  for (let i = 0; i < MONTHLY_KEEP_MONTHS; i++) {
    monthKeys.add(monthKey(Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth() - i, 15)));
  }

  const seenWeeks = new Set<string>();
  const seenMonths = new Set<string>();
  for (const it of newestFirst) {
    const wk = isoWeekKey(it.time);
    const mk = monthKey(it.time);
    let label: RotationLabel = 'expired';
    if (now - it.time < DAILY_KEEP_DAYS * DAY_MS) {
      label = 'daily';
      seenWeeks.add(wk);
      seenMonths.add(mk);
    } else if (weekKeys.has(wk) && !seenWeeks.has(wk)) {
      label = 'weekly';
      seenWeeks.add(wk);
      seenMonths.add(mk);
    } else if (monthKeys.has(mk) && !seenMonths.has(mk)) {
      label = 'monthly';
      seenMonths.add(mk);
    }
    labels.set(it.name, label);
  }
  return labels;
}

/** Names to delete from `safety/`: older than 90 days, then the oldest beyond the newest 10. */
export function selectSafetyToDelete(items: TimedBackup[], now: number): string[] {
  const doomed = new Set<string>();
  const alive: TimedBackup[] = [];
  for (const it of items) {
    if (now - it.time > SAFETY_MAX_AGE_DAYS * DAY_MS) doomed.add(it.name);
    else alive.push(it);
  }
  alive.sort((a, b) => b.time - a.time || b.name.localeCompare(a.name));
  for (const it of alive.slice(SAFETY_MAX_COUNT)) doomed.add(it.name);
  return [...doomed];
}

/** Off-PC copies to delete: everything beyond the newest `OFFSITE_KEEP_COUNT`. */
export function selectOffsiteToDelete(items: TimedBackup[]): string[] {
  return [...items]
    .sort((a, b) => b.time - a.time || b.name.localeCompare(a.name))
    .slice(OFFSITE_KEEP_COUNT)
    .map(i => i.name);
}

/** A plain file name inside a backup folder: no separators, `..`, drive letters or control characters. */
export function isPlainBackupFileName(name: unknown, extensions: RegExp = /\.(?:db|zip)$/i): name is string {
  if (typeof name !== 'string' || name.length === 0 || name.length > 160) return false;
  if (name.startsWith('.') || name.includes('..') || /[\\/:*?"<>|]/.test(name)) return false;
  if ([...name].some(ch => ch.charCodeAt(0) < 32)) return false;
  return extensions.test(name);
}

/** Filename for a safety copy: a short lowercase label plus the UTC time, e.g. `before-fix-20261213_101530.zip`. */
export function safetyFileName(label: string, now: Date = new Date()): string {
  const clean =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'safety';
  const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
  return `${clean}-${stamp}.zip`;
}
