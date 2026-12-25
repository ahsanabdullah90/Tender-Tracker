import type { DateProblem, DateReading } from '../../shared/dateCheck.js';
import { getPktDateKey } from '../../shared/pktDate.js';

const day = (iso: string): string => getPktDateKey(new Date(iso).getTime());

/**
 * What the operator should check about a tender's closing date (UP-6), or null. Days are compared
 * in Pakistan time, because listings carry no real time. The operator's own confirmation silences
 * everything a source had already said; a source that gives a new day afterwards raises it again,
 * and so does the saved date moving away from the confirmed one. When the saved date came from a
 * corrigendum, earlier days are the ones it extended, not a dispute (a corrigendum that moves a
 * deadline earlier waits in Alerts). The same holds for a date the operator typed before readings
 * were kept, which has no confirmation of its own.
 */
export function findDateProblem(
  closingDate: string | null,
  readings: DateReading[],
  savedSource?: string | null
): DateProblem | null {
  const confirmed = readings.find(r => r.source === 'manual');
  if (!closingDate) return confirmed ? null : 'no_date';
  const stored = day(closingDate);
  if (confirmed?.closing_date && day(confirmed.closing_date) !== stored) return 'sources_differ';
  const differs = readings.some(r => {
    if (r.source === 'manual' || r.closing_date === null) return false;
    const said = day(r.closing_date);
    const settled = savedSource === 'corrigendum_doc' || (savedSource === 'manual' && !confirmed);
    if (said === stored || (settled && said < stored)) return false;
    return !confirmed || r.changed_at > confirmed.changed_at;
  });
  return differs ? 'sources_differ' : null;
}
