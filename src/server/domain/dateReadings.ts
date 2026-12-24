import type { DateProblem, DateReading } from '../../shared/dateCheck.js';
import { getPktDateKey } from '../../shared/pktDate.js';

const day = (iso: string): string => getPktDateKey(new Date(iso).getTime());

/**
 * What the operator should check about a tender's closing date (UP-6), or null. Days are compared
 * in Pakistan time, because listings carry no real time. The operator's own confirmation silences
 * everything a source had already said; a source that gives a new day afterwards raises it again.
 */
export function findDateProblem(closingDate: string | null, readings: DateReading[]): DateProblem | null {
  const confirmedAt = readings.find(r => r.source === 'manual')?.changed_at;
  if (!closingDate) return confirmedAt ? null : 'no_date';
  const stored = day(closingDate);
  const differs = readings.some(
    r =>
      r.source !== 'manual' &&
      r.closing_date !== null &&
      day(r.closing_date) !== stored &&
      (!confirmedAt || r.changed_at > confirmedAt)
  );
  return differs ? 'sources_differ' : null;
}
