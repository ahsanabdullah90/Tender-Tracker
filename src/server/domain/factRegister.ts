import type { FirmFact } from '../../shared/factTypes.js';
import type { MarkingBand } from '../../shared/requirementTypes.js';

/** Pure rules of the fact register and marking bands (EX-1a). Code does the counting and arithmetic, never the AI. */

/** A fact key is the canonical name of a figure: lower case, words joined by underscores. */
export function factKey(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
}

const numberText = (n: number): string => n.toLocaleString('en-US', { maximumFractionDigits: 2 });

/** The value in words, as it would go into a form cell: the fact itself, never "see annex" (L18). */
export function factValueText(fact: Pick<FirmFact, 'value_number' | 'value_text' | 'unit'>): string {
  if (fact.value_number == null) return fact.value_text ?? '';
  const n = numberText(fact.value_number);
  if (fact.unit === 'PKR' || fact.unit === 'USD') return `${fact.unit} ${n}`;
  if (fact.unit === 'percent') return `${n}%`;
  return fact.unit === 'none' ? n : `${n} ${fact.unit}`;
}

/** The value with its period and completion, such as "PKR 12,000,000 (1 Jul 2024 to 30 Jun 2025, completed)". */
export function factStatement(
  fact: Pick<FirmFact, 'value_number' | 'value_text' | 'unit' | 'period_start' | 'period_end' | 'completion'>
): string {
  const parts: string[] = [];
  if (fact.period_start && fact.period_end) parts.push(`${fact.period_start} to ${fact.period_end}`);
  else if (fact.period_end) parts.push(`to ${fact.period_end}`);
  else if (fact.period_start) parts.push(`from ${fact.period_start}`);
  if (fact.completion !== 'not_applicable') parts.push(fact.completion);
  const value = factValueText(fact);
  return parts.length ? `${value} (${parts.join(', ')})` : value;
}

/** A band covers `min` to `max` (either may be open); "5 to 10 years = 3 marks". */
export function bandFor(value: number, bands: readonly MarkingBand[]): MarkingBand | null {
  const hits = bands.filter(b => (b.min == null || value >= b.min) && (b.max == null || value <= b.max));
  // Where a document's bands touch (5 to 10 and 10 to 15), the better mark counts.
  return hits.sort((a, b) => b.points - a.points)[0] ?? null;
}

export interface BandStanding {
  band: MarkingBand | null;
  points: number;
  /** The next band worth more marks and how far away it is; null when the value already gets the most. */
  next: MarkingBand | null;
  gap: number | null;
}

export function bandStanding(value: number, bands: readonly MarkingBand[]): BandStanding {
  const band = bandFor(value, bands);
  const points = band?.points ?? 0;
  const better = bands
    .filter(b => b.points > points && b.min != null && b.min > value)
    .sort((a, b) => (a.min as number) - (b.min as number))[0];
  return { band, points, next: better ?? null, gap: better ? (better.min as number) - value : null };
}

/** Plain-words faults in a set of bands, each a likely pre-bid question (K8): gaps and overlaps. */
export function bandFaults(bands: readonly MarkingBand[]): string[] {
  const sorted = [...bands].sort((a, b) => (a.min ?? -Infinity) - (b.min ?? -Infinity));
  const out: string[] = [];
  for (let i = 0; i + 1 < sorted.length; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (a.max == null || b.min == null) {
      out.push(`Two bands overlap around ${b.min ?? a.max ?? 'the start'}.`);
    } else if (b.min < a.max) {
      out.push(`Two bands overlap between ${numberText(b.min)} and ${numberText(a.max)}.`);
    } else if (b.min - a.max > 1) {
      out.push(`No band covers values between ${numberText(a.max)} and ${numberText(b.min)}.`);
    }
  }
  return out;
}

/** Cleans untrusted band data (from the AI or the browser). Anything without usable numbers is dropped. */
export function cleanBands(raw: unknown, limit = 12): MarkingBand[] {
  if (!Array.isArray(raw)) return [];
  const out: MarkingBand[] = [];
  const num = (v: unknown): number | null => {
    const n = typeof v === 'string' ? Number(v.replace(/,/g, '')) : v;
    return typeof n === 'number' && Number.isFinite(n) ? n : null;
  };
  for (const item of raw) {
    if (out.length >= limit) break;
    if (!item || typeof item !== 'object') continue;
    const b = item as Record<string, unknown>;
    const min = num(b.min ?? b.from);
    const max = num(b.max ?? b.to);
    const points = num(b.points ?? b.marks);
    if (points == null || points < 0 || points > 1000 || (min == null && max == null)) continue;
    if (min != null && max != null && min > max) continue;
    out.push({ min, max, points });
  }
  return out;
}
