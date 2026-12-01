import type { Tender } from '../../shared/types.js';

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function formatIcsUtcTimestamp(date: Date): string {
  const iso = date.toISOString();
  return iso.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function safeCalendarUrl(url?: string | null): string {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // Ignore non-HTTP URLs
  }
  return '';
}

/**
 * Generates an RFC 5545 iCalendar (`.ics`) feed for tenders with closing dates,
 * embedding 48-hour and 24-hour `VALARM` deadline reminders.
 */
export function generateTenderIcs(
  tenders: Tender[],
  calendarName: string = 'Tender Tracker Deadlines'
): string {
  const nowStamp = formatIcsUtcTimestamp(new Date());
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Tender Tracker//Pakistan Procurement Watchdog//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calendarName)}`
  ];

  for (const t of tenders) {
    if (!t.closing_date) continue;
    const closeDate = new Date(t.closing_date);
    if (Number.isNaN(closeDate.getTime())) continue;

    const dtStart = formatIcsUtcTimestamp(closeDate);
    const dtEnd = formatIcsUtcTimestamp(new Date(closeDate.getTime() + 30 * 60 * 1000));
    const url = safeCalendarUrl(t.direct_url);
    const descParts = [
      `Portal: ${t.portal_name}`,
      `Organization: ${t.organization}`,
      `Reference: ${t.reference_no || 'N/A'}`,
      `Status: ${t.pipeline_status}`,
      ...(url ? [`URL: ${url}`] : [])
    ];

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${escapeIcsText(t.id)}@tender-tracker.local`);
    lines.push(`DTSTAMP:${nowStamp}`);
    lines.push(`DTSTART:${dtStart}`);
    lines.push(`DTEND:${dtEnd}`);
    lines.push(`SUMMARY:${escapeIcsText(`[Deadline] ${t.title}`)}`);
    lines.push(`DESCRIPTION:${escapeIcsText(descParts.join('\n'))}`);
    if (t.location) {
      lines.push(`LOCATION:${escapeIcsText(t.location)}`);
    }
    if (url) {
      lines.push(`URL:${url}`);
    }
    lines.push('BEGIN:VALARM');
    lines.push('TRIGGER:-PT48H');
    lines.push('ACTION:DISPLAY');
    lines.push(`DESCRIPTION:${escapeIcsText(`48h reminder: ${t.title}`)}`);
    lines.push('END:VALARM');
    lines.push('BEGIN:VALARM');
    lines.push('TRIGGER:-PT24H');
    lines.push('ACTION:DISPLAY');
    lines.push(`DESCRIPTION:${escapeIcsText(`24h reminder: ${t.title}`)}`);
    lines.push('END:VALARM');
    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');
  return `${lines.join('\r\n')}\r\n`;
}
