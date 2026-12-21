/**
 * Strict date string parsing for Pakistani tenders:
 * Checks DD/MM/YYYY and DD-MM-YYYY first with explicit PKT (+05:00) timezone,
 * preventing US-style day/month swaps on days 1-12.
 */
function isValidCalendarDay(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const maxDays = new Date(year, month, 0).getDate();
  return day <= maxDays;
}

/** True when `iso` carries the synthetic 14:00:00 PKT (09:00:00 UTC) date-only default time. */
export function isDefaultPktDeadlineTime(iso: string | null | undefined): boolean {
  if (!iso) return true;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return true;
  return d.getUTCHours() === 9 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0;
}

export const MONTH_NAMES: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12
};

export function resolvePktDateTime(
  year: number,
  month: number,
  day: number,
  hourRaw?: string,
  minuteRaw?: string,
  secondRaw?: string,
  meridiem?: string
): string | null {
  let hour = hourRaw ? parseInt(hourRaw, 10) : 14;
  const minute = minuteRaw ? parseInt(minuteRaw, 10) : 0;
  const second = secondRaw ? parseInt(secondRaw, 10) : 0;

  if (meridiem) {
    const upper = meridiem.toUpperCase();
    if (hour < 1 || hour > 12) return null;
    if (upper === 'AM') {
      if (hour === 12) hour = 0;
    } else if (upper === 'PM') {
      if (hour !== 12) hour += 12;
    }
  }

  if (
    !isValidCalendarDay(year, month, day) ||
    !isPlausibleTenderYear(year) ||
    hour < 0 ||
    hour >= 24 ||
    minute < 0 ||
    minute >= 60 ||
    second < 0 ||
    second >= 60
  ) {
    return null;
  }

  const hStr = String(hour).padStart(2, '0');
  const mStr = String(minute).padStart(2, '0');
  const sStr = String(second).padStart(2, '0');
  const d = new Date(
    Date.parse(
      `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T${hStr}:${mStr}:${sStr}+05:00`
    )
  );
  return !isNaN(d.getTime()) ? d.toISOString() : null;
}

const NY_TIME_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23'
});

function readTimeZoneWallClockMs(utcMs: number): number {
  const parts = NY_TIME_FORMATTER.formatToParts(new Date(utcMs));
  const map: Record<string, number> = {};
  for (const p of parts) {
    if (p.type !== 'literal') {
      map[p.type] = parseInt(p.value, 10);
    }
  }
  return Date.UTC(map.year, (map.month || 1) - 1, map.day, map.hour || 0, map.minute || 0, map.second || 0);
}

export function resolveAmericaNewYorkDateTime(
  year: number,
  month: number,
  day: number,
  hourRaw?: string,
  minuteRaw?: string,
  secondRaw?: string,
  meridiem?: string
): string | null {
  let hour = hourRaw ? parseInt(hourRaw, 10) : 17;
  const minute = minuteRaw ? parseInt(minuteRaw, 10) : 0;
  const second = secondRaw ? parseInt(secondRaw, 10) : 0;

  if (meridiem) {
    const upper = meridiem.toUpperCase();
    if (hour < 1 || hour > 12) return null;
    if (upper === 'AM') {
      if (hour === 12) hour = 0;
    } else if (upper === 'PM') {
      if (hour !== 12) hour += 12;
    }
  }

  if (
    !isValidCalendarDay(year, month, day) ||
    !isPlausibleTenderYear(year) ||
    hour < 0 ||
    hour >= 24 ||
    minute < 0 ||
    minute >= 60 ||
    second < 0 ||
    second >= 60
  ) {
    return null;
  }

  const targetWallMs = Date.UTC(year, month - 1, day, hour, minute, second);
  let utcMs = targetWallMs - (readTimeZoneWallClockMs(targetWallMs) - targetWallMs);
  const drift = targetWallMs - readTimeZoneWallClockMs(utcMs);
  if (drift !== 0) {
    utcMs += drift;
  }
  const d = new Date(utcMs);
  return !isNaN(d.getTime()) ? d.toISOString() : null;
}

/**
 * Display text for a deadline. A deadline without a stated time (the synthetic 14:00 PKT default, or a bare
 * `YYYY-MM-DD`) prints "(time not stated)" instead of an invented "02:00 PM PKT" (D1-3, D7-5, D7-6).
 */
export function formatClosingDate(isoDate: string | null, options?: { explicitTime?: boolean }): string {
  if (!isoDate) return 'Not Available';
  try {
    const bareDate = /^\d{4}-\d{2}-\d{2}$/.test(isoDate.trim());
    const d = new Date(bareDate ? `${isoDate.trim()}T14:00:00+05:00` : isoDate);
    if (isNaN(d.getTime())) return 'Not Available';
    const day = d.toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      timeZone: 'Asia/Karachi'
    });
    if (bareDate || (!options?.explicitTime && isDefaultPktDeadlineTime(isoDate))) return `${day} (time not stated)`;
    return (
      day +
      ', ' +
      d.toLocaleTimeString('en-US', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
        timeZone: 'Asia/Karachi'
      }) +
      ' PKT'
    );
  } catch {
    return 'Not Available';
  }
}

/** Years a tender deadline or notice date can plausibly carry: 2010 to five years ahead. */
export function isPlausibleTenderYear(year: number, now: Date = new Date()): boolean {
  return year >= 2010 && year <= now.getUTCFullYear() + 5;
}

/**
 * Upper-bound publish date from a CMS upload path (docs/13 §2.4): `/wp-content/uploads/2025/10/x.pdf`
 * → `2025-10-31`. Year-only paths and Download-Manager links (`?wpdmdl=`) give no date. Used only
 * as a publish-date fallback, never as a deadline.
 */
export function inferPublishDateFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const m = url.match(/\/uploads\/(20\d{2})\/(0[1-9]|1[0-2])\//);
  if (!m) return null;
  const year = parseInt(m[1], 10);
  const month = parseInt(m[2], 10);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${m[1]}-${m[2]}-${String(lastDay).padStart(2, '0')}`;
}

// The meridiem also accepts the dotted forms notices use ("2:30 P.M.", "11 a.m"); parseDateWithPrecision
// turns them into AM/PM before reading the time (D1-1).
const TIME_SUFFIX_PATTERN = `(?:(?:\\s+|[\\sT]+)(?:\\d{1,2}:\\d{2}(?::\\d{2})?(?:\\s*(?:[ap]\\.?\\s?m(?![a-z])\\.?|(?:hrs?|hours?)\\b))?|\\d{3,4}\\s*(?:hrs?|hours?)\\b))?`;
// Corrigenda sometimes strike through the old day and type the new day beside it, which extracts
// from PDF text layers as two adjacent day numbers (e.g. "November 10 17, 2026" or "10 17 Nov 2026").
const DAY_WITH_ORDINAL = `\\d{1,2}(?:\\s*(?:st|nd|rd|th))?`;
const AMENDED_PRIOR_DAY = `(?:(?:0?[1-9]|[12]\\d|3[01])(?:\\s*(?:st|nd|rd|th))?\\s+)?`;
export const DATE_CANDIDATE_PATTERN = `(?:\\d{4}[-/]\\d{1,2}[-/]\\d{1,2}${TIME_SUFFIX_PATTERN}|\\d{1,2}[-/.]\\d{1,2}[-/.]\\d{2,4}${TIME_SUFFIX_PATTERN}|${AMENDED_PRIOR_DAY}${DAY_WITH_ORDINAL}[-/.\\s]+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\\.?,?[-/.\\s]+\\d{4}${TIME_SUFFIX_PATTERN}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\\.?[-/.\\s]+${AMENDED_PRIOR_DAY}${DAY_WITH_ORDINAL}(?:\\s*,|\\s*,\\s*|[-/.\\s]+)\\d{4}${TIME_SUFFIX_PATTERN})`;

export interface ParsedDatePrecision {
  iso: string;
  hasExplicitTime: boolean;
}

const WEEKDAY_WORDS =
  /\(?\b(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b\.?\)?,?/gi;

/**
 * Brings the ways notices write a time next to a date to one shape ("20-12-2026 14:30" or "... 02:30 PM"):
 * dotted meridiems ("P.M."), "at/by/till" and brackets around the time, "11.00 AM", weekday words,
 * and a time written before the date ("11:00 AM 20-12-2026") (D1-1, D1-2).
 */
function normalizeDateTimeText(str: string): string {
  const cleaned = str
    .replace(/^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b,?\s*/i, '')
    .replace(/(?<=\d)\s*([ap])\.?\s?m(?![a-z])\.?/gi, (_m, ap: string) => ` ${ap.toUpperCase()}M`)
    .replace(/\(\s*(\d{1,2}[:.]\d{2}(?::\d{2})?(?:\s*[AP]M)?)\s*\)/gi, ' $1 ')
    .replace(/(?<![\d.])(\d{1,2})\.(\d{2})(?!\d)(?=\s*(?:[AP]M|hrs?|hours?)\b)/gi, '$1:$2')
    .replace(WEEKDAY_WORDS, ' ')
    .replace(/\s+(?:at|by|@|till|until|before|upto|up\s+to)\s+(?=\d{1,2}:\d{2}|\d{3,4}\s*h)/gi, ' ')
    .replace(/(\d{1,2})\s*(?:st|nd|rd|th)\b/gi, '$1')
    .replace(/\b(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(?:hrs?|hours?)\b/gi, '$1:$2')
    .replace(/\b([01]?\d|2[0-3])([0-5]\d)\s*(?:hrs?|hours?)\b/gi, '$1:$2')
    .replace(/,/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // A time written first ("11:00 AM on 20-12-2026") moves behind the date.
  const timeFirst = cleaned.match(/^(\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AP]M)?)\s+(?:on\s+|of\s+)?(\S.*)$/i);
  return timeFirst && !/^\d{1,2}:\d{2}/.test(timeFirst[2]) ? `${timeFirst[2]} ${timeFirst[1]}` : cleaned;
}

export function parseDateWithPrecision(raw: string): ParsedDatePrecision | null {
  if (!raw || !raw.trim()) return null;
  const str = raw.trim();

  if (/^(not available|n\/a|none|null|undefined|-+)$/i.test(str)) return null;

  const cleanStr = normalizeDateTimeText(str);

  // Keep the replacement (second) day when a struck-through day precedes it in a named-month date.
  const normalizedStr = cleanStr
    .replace(/^(0?[1-9]|[12]\d|3[01])\s+(0?[1-9]|[12]\d|3[01])\s+([A-Za-z]{3,9}\b)/, '$2 $3')
    .replace(/^([A-Za-z]{3,9}\.?)\s+(0?[1-9]|[12]\d|3[01])\s+(0?[1-9]|[12]\d|3[01])\s+(\d{4}\b)/, '$1 $3 $4');

  try {
    const dmyMatch = normalizedStr.match(
      /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})(?:[\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i
    );
    if (dmyMatch) {
      const day = parseInt(dmyMatch[1], 10);
      const month = parseInt(dmyMatch[2], 10);
      let year = parseInt(dmyMatch[3], 10);
      if (year < 100) year += 2000;
      const iso = resolvePktDateTime(year, month, day, dmyMatch[4], dmyMatch[5], dmyMatch[6], dmyMatch[7]);
      return iso ? { iso, hasExplicitTime: Boolean(dmyMatch[4]) } : null;
    }

    const namedMonthMatch = normalizedStr.match(
      /^(\d{1,2})\s*[-/.\s]\s*([A-Za-z]{3,9})\.?\s*[-/.\s]\s*(\d{2,4})(?:[\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i
    );
    if (namedMonthMatch) {
      const day = parseInt(namedMonthMatch[1], 10);
      const month = MONTH_NAMES[namedMonthMatch[2].toLowerCase()];
      let year = parseInt(namedMonthMatch[3], 10);
      if (year < 100) year += 2000;
      if (!month) return null;
      const iso = resolvePktDateTime(
        year,
        month,
        day,
        namedMonthMatch[4],
        namedMonthMatch[5],
        namedMonthMatch[6],
        namedMonthMatch[7]
      );
      return iso ? { iso, hasExplicitTime: Boolean(namedMonthMatch[4]) } : null;
    }

    const monthFirstMatch = normalizedStr.match(
      /^([A-Za-z]{3,9})\.?\s*[-/.\s]\s*(\d{1,2})\s*[-/.\s]\s*(\d{2,4})(?:[\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i
    );
    if (monthFirstMatch) {
      const month = MONTH_NAMES[monthFirstMatch[1].toLowerCase()];
      const day = parseInt(monthFirstMatch[2], 10);
      let year = parseInt(monthFirstMatch[3], 10);
      if (year < 100) year += 2000;
      if (!month) return null;
      const iso = resolvePktDateTime(
        year,
        month,
        day,
        monthFirstMatch[4],
        monthFirstMatch[5],
        monthFirstMatch[6],
        monthFirstMatch[7]
      );
      return iso ? { iso, hasExplicitTime: Boolean(monthFirstMatch[4]) } : null;
    }

    const explicitIsoMatch = str.match(
      /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i
    );
    if (explicitIsoMatch) {
      const y = parseInt(explicitIsoMatch[1], 10);
      const m = parseInt(explicitIsoMatch[2], 10);
      const dayNum = parseInt(explicitIsoMatch[3], 10);
      if (!isValidCalendarDay(y, m, dayNum)) return null;
      const d = new Date(str);
      if (isNaN(d.getTime()) || !isPlausibleTenderYear(d.getUTCFullYear())) return null;
      return { iso: d.toISOString(), hasExplicitTime: true };
    }

    const isoMatch = normalizedStr.match(
      /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i
    );
    if (isoMatch) {
      const year = parseInt(isoMatch[1], 10);
      const month = parseInt(isoMatch[2], 10);
      const day = parseInt(isoMatch[3], 10);
      const iso = resolvePktDateTime(year, month, day, isoMatch[4], isoMatch[5], isoMatch[6], isoMatch[7]);
      return iso ? { iso, hasExplicitTime: Boolean(isoMatch[4]) } : null;
    }

    if (/^\d{4}$/.test(normalizedStr)) return null;
    const yearMatch = str.match(/(?<!\d)(20\d{2})(?!\d)/);
    if (yearMatch && /[a-z]{3}/i.test(cleanStr)) {
      const fallback = new Date(str);
      if (
        !isNaN(fallback.getTime()) &&
        isPlausibleTenderYear(fallback.getUTCFullYear()) &&
        fallback.getUTCFullYear() === parseInt(yearMatch[1], 10)
      ) {
        const hasTime = /\d{1,2}:\d{2}/.test(str);
        if (/(?:\bZ\b|\bGMT\b|\bUTC\b|[+-]\d{2}:?\d{2}\b)/i.test(str)) {
          return { iso: fallback.toISOString(), hasExplicitTime: hasTime };
        }
        const iso = resolvePktDateTime(
          fallback.getFullYear(),
          fallback.getMonth() + 1,
          fallback.getDate(),
          String(fallback.getHours()),
          String(fallback.getMinutes()),
          String(fallback.getSeconds())
        );
        return iso ? { iso, hasExplicitTime: hasTime } : null;
      }
    }
  } catch {
    /* unparseable date falls through to the next strategy */
  }

  return null;
}
