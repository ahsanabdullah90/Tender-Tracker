/**
 * Relative dates for tests (audit F-1 / D1-4).
 *
 * The app compares stored dates with the real clock, in JavaScript and in SQL (`julianday('now')`,
 * `datetime('now')`). A Vitest fake clock never moves SQLite, so a fixture that must stay "open"
 * or "recent" is built from today with these helpers instead of being typed as a literal.
 * Literals handed to a parser as an explicit "now" are fine and need no helper.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** ISO instant `days` from now (negative = past), at the given UTC hour, so it is stable within a day. */
export function daysFromNow(days: number, utcHour = 9): string {
  const d = new Date(Date.now() + days * DAY_MS);
  d.setUTCHours(utcHour, 0, 0, 0);
  return d.toISOString();
}

/** Pakistan (UTC+5) calendar day `days` from now as `YYYY-MM-DD`. */
export function pktDateFromNow(days: number): string {
  return new Date(Date.now() + days * DAY_MS + 5 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** The same Pakistan day as it appears on portals: `iso` (2026-12-20), `dmy` (20-12-2026), `dMonY` (20 Dec 2026). */
export function pktDateText(days: number): { iso: string; dmy: string; dMonY: string } {
  const iso = pktDateFromNow(days);
  const [y, m, d] = iso.split('-').map(Number);
  return {
    iso,
    dmy: `${String(d).padStart(2, '0')}-${String(m).padStart(2, '0')}-${y}`,
    dMonY: `${d} ${MONTHS[m - 1]} ${y}`
  };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Pakistan wall-clock `YYYY-MM-DDTHH:MM:SS` (no offset), as portal APIs such as SPPRA send it. */
export function pktLocal(days: number, hour = 11, minute = 0): string {
  return `${pktDateFromNow(days)}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00`;
}

/** A Pakistan wall-clock closing time `days` from now in the three shapes the pipeline sees. */
export function pktClosing(days: number, hourPkt = 14): { pkt: string; utc: string; formatted: string } {
  const key = pktDateFromNow(days);
  const pkt = `${key}T${String(hourPkt).padStart(2, '0')}:00:00+05:00`;
  const [y, m, d] = key.split('-').map(Number);
  const h12 = hourPkt % 12 === 0 ? 12 : hourPkt % 12;
  const formatted = `${d} ${MONTHS[m - 1]} ${y}, ${String(h12).padStart(2, '0')}:00 ${hourPkt >= 12 ? 'PM' : 'AM'} PKT`;
  return { pkt, utc: new Date(pkt).toISOString(), formatted };
}

/**
 * A CMS upload folder (`/uploads/YYYY/MM/`) from about `daysAgo` days ago, in Pakistan time, and the last day of
 * that month (the upper-bound publish date the app infers from the folder).
 */
export function uploadFolder(daysAgo = 3): { path: string; lastDay: string } {
  const [y, m] = pktDateFromNow(-daysAgo).split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const mm = String(m).padStart(2, '0');
  return { path: `${y}/${mm}`, lastDay: `${y}-${mm}-${String(lastDay).padStart(2, '0')}` };
}

/** SQLite-style UTC timestamp (`YYYY-MM-DD HH:MM:SS`) `days` from now, matching `datetime('now')`. */
export function sqliteTimeFromNow(days: number): string {
  return new Date(Date.now() + days * DAY_MS)
    .toISOString()
    .replace('T', ' ')
    .replace(/\.\d+Z$/, '');
}
