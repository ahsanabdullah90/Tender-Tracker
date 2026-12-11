/**
 * Whether an EPADS (SPPRA, KPPRA) DMS file belongs to the tender it is attached to (docs/05). Every
 * DMS file GUID ends with its upload time as `yyMMddHHmmssSSS` (Pakistan time), for example
 * `...0b4f08be5dfe261127125402599` was uploaded on 27 Nov 2026. A tender's own files are uploaded
 * shortly before it is published (corrigenda after), so a file uploaded months before the tender
 * was published is another tender's, like the shared 2024 template file the listing pointed at.
 */

/** A tender's own bidding documents are uploaded at most this long before it is published. */
export const EPADS_FILE_MAX_DAYS_BEFORE_PUBLISH = 120;

const PKT_OFFSET_MS = 5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The upload time stamped at the end of an EPADS DMS file GUID, or null when it has none. */
export function epadsGuidUploadedAt(guid: string | null | undefined): Date | null {
  const match = (guid || '').trim().match(/(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{3})$/);
  if (!match) return null;
  const [yy, month, day, hour, minute, second, ms] = match.slice(1).map(Number);
  if (hour > 23 || minute > 59 || second > 59) return null;
  const wallClock = new Date(Date.UTC(2000 + yy, month - 1, day, hour, minute, second, ms));
  // Reject impossible dates such as month 13 or 31 February (Date would roll them over).
  if (wallClock.getUTCMonth() !== month - 1 || wallClock.getUTCDate() !== day) return null;
  return new Date(wallClock.getTime() - PKT_OFFSET_MS);
}

/**
 * True when the file was uploaded more than `maxDays` before the tender was published, so it is not
 * this tender's file. Unknown upload or publish dates never count as foreign.
 */
export function isForeignEpadsFile(
  guid: string | null | undefined,
  publishDate: string | null | undefined,
  maxDays: number = EPADS_FILE_MAX_DAYS_BEFORE_PUBLISH
): boolean {
  const uploaded = epadsGuidUploadedAt(guid);
  const published = publishDate ? Date.parse(publishDate) : NaN;
  if (!uploaded || !Number.isFinite(published)) return false;
  return published - uploaded.getTime() > maxDays * DAY_MS;
}
