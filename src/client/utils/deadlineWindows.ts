/**
 * The app's one set of "closing soon" windows. Every chip, filter, figure and bubble uses these:
 * `urgent` = within 24 hours (red), `soon` = within 72 hours (amber), `week` = within 7 days.
 * The server's `closingSoon` KPI uses the same 72-hour window.
 */
export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

export const URGENT_WINDOW_MS = 24 * HOUR_MS;
export const SOON_WINDOW_MS = 72 * HOUR_MS;
export const WEEK_WINDOW_MS = 7 * DAY_MS;

/** Labels that match the windows above, so screens word them the same way. */
export const SOON_LABEL = 'within 3 days';
export const WEEK_LABEL = 'within 7 days';

/** True when `closingDate` is still ahead of `now` and no more than `windowMs` away. */
export function closesWithin(closingDate: string | null | undefined, windowMs: number, now: number): boolean {
  if (!closingDate) return false;
  const ms = new Date(closingDate).getTime();
  return Number.isFinite(ms) && ms > now && ms <= now + windowMs;
}
