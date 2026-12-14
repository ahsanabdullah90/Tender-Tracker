import type { Tender } from '../../shared/types.js';
import type { UpcomingMilestoneItem } from '../../shared/bidControlTypes.js';

function escapeIcsText(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/;/g, '\\;').replace(/,/g, '\\,');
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
 * Generates an RFC 5545 iCalendar (`.ics`) feed for tenders with closing dates and
 * intermediate bid milestones, embedding `VALARM` deadline reminders.
 */
export function generateTenderIcs(
  tenders: Tender[],
  calendarName: string = 'Tender Tracker Deadlines',
  milestones: UpcomingMilestoneItem[] = []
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

  for (const item of milestones) {
    const m = item.milestone;
    if (m.completed_at) continue;
    const dueDate = new Date(m.due_at);
    if (Number.isNaN(dueDate.getTime())) continue;

    const dtStart = formatIcsUtcTimestamp(dueDate);
    const dtEnd = formatIcsUtcTimestamp(new Date(dueDate.getTime() + 30 * 60 * 1000));
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:milestone-${escapeIcsText(m.id)}@tender-tracker.local`);
    lines.push(`DTSTAMP:${nowStamp}`);
    lines.push(`DTSTART:${dtStart}`);
    lines.push(`DTEND:${dtEnd}`);
    lines.push(`SUMMARY:${escapeIcsText(`[Milestone] ${m.title} — ${item.tender_title}`)}`);
    lines.push(
      `DESCRIPTION:${escapeIcsText(
        [
          `Tender: ${item.tender_title}`,
          `Organization: ${item.organization}`,
          ...(m.location_or_note ? [m.location_or_note] : [])
        ].join('\n')
      )}`
    );
    lines.push('BEGIN:VALARM');
    lines.push('TRIGGER:-PT24H');
    lines.push('ACTION:DISPLAY');
    lines.push(`DESCRIPTION:${escapeIcsText(`24h reminder: ${m.title} (${item.tender_title})`)}`);
    lines.push('END:VALARM');
    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');
  return `${lines.join('\r\n')}\r\n`;
}
