import type { FirmFact, FactUnit } from '../../shared/factTypes.js';
import type { MarkingBand } from '../../shared/requirementTypes.js';
import { MAX_BANDS, parseAmount, unitFromWord } from '../../shared/bandLines.js';

/** Pure rules of the fact register and marking bands (EX-1a). Code does the counting and arithmetic, never the AI. */

const numberText = (n: number): string => n.toLocaleString('en-US', { maximumFractionDigits: 2 });

/** The value in words, as it would go into a form cell: the fact itself, never "see annex" (L18). */
export function factValueText(fact: Pick<FirmFact, 'value_number' | 'value_text' | 'unit'>): string {
  if (fact.value_number == null) return fact.value_text ?? '';
  const n = numberText(fact.value_number);
  if (fact.unit === 'PKR' || fact.unit === 'USD') return `${fact.unit} ${n}`;
  if (fact.unit === 'percent') return `${n}%`;
  return fact.unit === 'none' ? n : `${n} ${fact.unit}`;
}

/** The value with its year and completion, such as "12 staff (year 2025, completed)". */
export function factStatement(
  fact: Pick<FirmFact, 'value_number' | 'value_text' | 'unit' | 'period_year' | 'period_start' | 'completion'>
): string {
  const parts: string[] = [];
  if (fact.period_year != null) {
    parts.push(fact.period_start ? `${fact.period_start} to ${fact.period_year}` : `year ${fact.period_year}`);
  }
  if (fact.completion !== 'not_applicable') parts.push(fact.completion);
  const value = factValueText(fact);
  return parts.length ? `${value} (${parts.join(', ')})` : value;
}

/** Phrases that point elsewhere instead of stating the fact (L18). */
const POINTER =
  /\b(annex(ure)?s?|appendix|attached|enclosed|see (above|below|page)|refer to|as (stated|mentioned|given|detailed|provided|shown) (in|above|below))\b/i;
export const pointsElsewhere = (value: string): boolean => POINTER.test(value);

/** A real calendar date written YYYY-MM-DD. */
export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

/**
 * A band covers `min` to `max` (either may be open). Where a document's bands touch (5 to 10, 10 to 15), `strict`
 * takes the lower mark and `best` the higher, so the two totals can differ.
 */
export function bandFor(
  value: number,
  bands: readonly MarkingBand[],
  mode: 'best' | 'strict' = 'best'
): MarkingBand | null {
  const hits = bands.filter(
    b =>
      (b.min == null || (b.min_excluded ? value > b.min : value >= b.min)) &&
      (b.max == null || (b.max_excluded ? value < b.max : value <= b.max))
  );
  return hits.sort((a, b) => (mode === 'best' ? b.points - a.points : a.points - b.points))[0] ?? null;
}

export interface ScoreRules {
  bands: readonly MarkingBand[];
  score_unit: FactUnit | null;
  per_item_marks: number | null;
  per_item_cap: number | null;
}

export interface Standing {
  /** False when the units differ or the bands' unit is unknown: no mark is claimed. */
  comparable: boolean;
  points: number;
  /** The next value worth more marks and how far away it is; null when the value already gets the most. */
  next: number | null;
  gap: number | null;
}

/** What a value of a unit earns under a criterion's rules (bands, or N marks per item capped at M). */
export function standing(value: number, unit: FactUnit, rules: ScoreRules, mode: 'best' | 'strict' = 'best'): Standing {
  const none: Standing = { comparable: false, points: 0, next: null, gap: null };
  if (rules.score_unit == null || rules.score_unit !== unit) return none;
  if (rules.per_item_marks != null) {
    const cap = rules.per_item_cap ?? Infinity;
    const points = Math.min(cap, Math.floor(value) * rules.per_item_marks);
    const next = points < cap ? Math.floor(value) + 1 : null;
    return { comparable: true, points, next, gap: next == null ? null : next - value };
  }
  const points = bandFor(value, rules.bands, mode)?.points ?? 0;
  // "Over 10" is reached at 11 for a count, and just past 10 for an amount.
  const reached = (b: MarkingBand) => (b.min as number) + (b.min_excluded && COUNT_UNITS.includes(unit) ? 1 : 0);
  const next =
    rules.bands
      .filter(b => b.points > points && b.min != null && (b.min > value || (b.min_excluded && b.min === value)))
      .map(reached)
      .sort((a, b) => a - b)[0] ?? null;
  return { comparable: true, points, next, gap: next == null ? null : next - value };
}

/** Units that step in whole numbers. */
export const COUNT_UNITS: readonly FactUnit[] = [
  'years',
  'contracts',
  'projects',
  'staff',
  'students',
  'sittings',
  'certificates'
];

/** Plain-words faults in a set of bands, each a likely pre-bid question (K8): gaps and overlaps. */
export function bandFaults(bands: readonly MarkingBand[], unit: FactUnit | null): string[] {
  const sorted = [...bands].sort((a, b) => (a.min ?? -Infinity) - (b.min ?? -Infinity));
  const out: string[] = [];
  for (let i = 0; i + 1 < sorted.length; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (a.max == null || b.min == null) {
      out.push(`Two bands overlap around ${numberText(b.min ?? a.max ?? 0)}.`);
    } else if (b.min === a.max) {
      if (!a.max_excluded && !b.min_excluded) {
        out.push(`Two bands both include ${numberText(b.min)}, so which mark applies there is unclear.`);
      } else if (a.max_excluded && b.min_excluded) {
        out.push(`No band covers ${numberText(b.min)}.`);
      }
    } else if (b.min < a.max) {
      out.push(`Two bands overlap between ${numberText(b.min)} and ${numberText(a.max)}.`);
    } else {
      // Whole counts step by one (5, then 6); amounts and decimals leave a gap for any difference.
      const step =
        unit != null && COUNT_UNITS.includes(unit) && Number.isInteger(a.max) && Number.isInteger(b.min) ? 1 : 0;
      if (b.min - a.max > step) {
        out.push(`No band covers values between ${numberText(a.max)} and ${numberText(b.min)}.`);
      }
    }
  }
  return out;
}

export interface CleanScoring {
  bands: MarkingBand[];
  unit: FactUnit | null;
  perItem: number | null;
  cap: number | null;
  /** Bands that could not be read, kept as written so they are shown, never dropped. */
  unread: string[];
}

function amountOf(value: unknown): number | null | 'unreadable' {
  if (value == null || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 'unreadable';
  return typeof value === 'string' ? (parseAmount(value) ?? 'unreadable') : 'unreadable';
}

const marksOf = (value: unknown): number | null => {
  const n = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1000 ? n : null;
};

/** Cleans untrusted band data (from the AI reading or a stored column). */
export function cleanScoring(
  raw: { bands?: unknown; unit?: unknown; per_item_marks?: unknown; per_item_cap?: unknown },
  limit = MAX_BANDS
): CleanScoring {
  const out: CleanScoring = {
    bands: [],
    unit: typeof raw.unit === 'string' ? unitFromWord(raw.unit) : null,
    perItem: marksOf(raw.per_item_marks),
    cap: marksOf(raw.per_item_cap),
    unread: []
  };
  for (const item of Array.isArray(raw.bands) ? raw.bands : []) {
    const b = item && typeof item === 'object' ? (item as Record<string, unknown>) : null;
    const min = amountOf(b?.min ?? b?.from);
    const max = amountOf(b?.max ?? b?.to);
    const points = marksOf(b?.points ?? b?.marks);
    const bad =
      min === 'unreadable' ||
      max === 'unreadable' ||
      points == null ||
      (min == null && max == null) ||
      (min != null && max != null && min > max) ||
      out.bands.length >= limit;
    if (bad) out.unread.push(JSON.stringify(item).slice(0, 160));
    else
      out.bands.push({
        min: min as number | null,
        max: max as number | null,
        points: points as number,
        ...((b?.min_excluded === true || b?.from_excluded === true) && { min_excluded: true }),
        ...((b?.max_excluded === true || b?.to_excluded === true) && { max_excluded: true })
      });
  }
  return out;
}
