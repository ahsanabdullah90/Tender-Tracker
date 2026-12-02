/**
 * Strict date string parsing for Pakistani tenders:
 * Checks DD/MM/YYYY and DD-MM-YYYY first with explicit PKT (+05:00) timezone,
 * preventing US-style day/month swaps on days 1-12.
 */
export function isValidCalendarDay(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const maxDays = new Date(year, month, 0).getDate();
  return day <= maxDays;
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

export function formatClosingDate(isoDate: string | null): string {
  if (!isoDate) return 'Not Available';
  try {
    const d = new Date(isoDate);
    if (isNaN(d.getTime())) return 'Not Available';
    return (
      d.toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        timeZone: 'Asia/Karachi'
      }) +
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

const TIME_SUFFIX_PATTERN = `(?:(?:\\s+|[\\sT]+)(?:\\d{1,2}:\\d{2}(?::\\d{2})?(?:\\s*(?:AM|PM|hrs?|hours?)\\b)?|\\d{3,4}\\s*(?:hrs?|hours?)\\b))?`;
export const DATE_CANDIDATE_PATTERN = `(?:\\d{4}[-/]\\d{1,2}[-/]\\d{1,2}${TIME_SUFFIX_PATTERN}|\\d{1,2}[-/.]\\d{1,2}[-/.]\\d{2,4}${TIME_SUFFIX_PATTERN}|\\d{1,2}(?:\\s*(?:st|nd|rd|th))?[-/.\\s]+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\\.?,?[-/.\\s]+\\d{4}${TIME_SUFFIX_PATTERN}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\\.?[-/.\\s]+\\d{1,2}(?:\\s*(?:st|nd|rd|th))?(?:\\s*,|\\s*,\\s*|[-/.\\s]+)\\d{4}${TIME_SUFFIX_PATTERN})`;
