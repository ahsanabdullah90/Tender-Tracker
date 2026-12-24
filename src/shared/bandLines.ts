import type { FactUnit } from './factTypes.js';
import type { MarkingBand } from './requirementTypes.js';

/**
 * How a criterion's marks are written, one rule per line: marking bands such as "5-10 = 3", "10+ = 5",
 * "PKR 50 to 100 million = 3" or "under 5 = 1", and a per-item rule such as "2 per contract, up to 10".
 * Amounts are stored as full numbers, so "50 million" and "5 crore" are read, never dropped.
 */

const MULTIPLIERS: Record<string, number> = {
  thousand: 1e3,
  k: 1e3,
  lakh: 1e5,
  lakhs: 1e5,
  lac: 1e5,
  million: 1e6,
  mn: 1e6,
  m: 1e6,
  crore: 1e7,
  crores: 1e7,
  cr: 1e7,
  billion: 1e9,
  bn: 1e9
};

const UNIT_WORDS: Record<string, FactUnit> = {
  year: 'years',
  years: 'years',
  contract: 'contracts',
  contracts: 'contracts',
  assignment: 'contracts',
  assignments: 'contracts',
  project: 'projects',
  projects: 'projects',
  staff: 'staff',
  persons: 'staff',
  student: 'students',
  students: 'students',
  sitting: 'sittings',
  sittings: 'sittings',
  certificate: 'certificates',
  certificates: 'certificates',
  certification: 'certificates',
  certifications: 'certificates',
  percent: 'percent',
  '%': 'percent',
  pkr: 'PKR',
  rs: 'PKR',
  'rs.': 'PKR',
  rupees: 'PKR',
  usd: 'USD',
  us$: 'USD',
  $: 'USD'
};

/** The unit a word names, such as "Rs." or "contract"; null when it names none. */
export function unitFromWord(word: string): FactUnit | null {
  return UNIT_WORDS[word.trim().toLowerCase()] ?? null;
}

/** More bands than this is reported, never dropped. */
export const MAX_BANDS = 12;

const AMOUNT = /^(\d[\d,]*(?:\.\d+)?)\s*(thousand|k|lakhs?|lac|million|mn|m|crores?|cr|billion|bn)?$/i;

interface Amount {
  value: number;
  /** 1 when no multiplier was written. */
  multiplier: number;
}

function amountParts(text: string): Amount | null {
  const m = text.trim().match(AMOUNT);
  if (!m) return null;
  const multiplier = m[2] ? MULTIPLIERS[m[2].toLowerCase()] : 1;
  return { value: Number(m[1].replace(/,/g, '')) * multiplier, multiplier };
}

/** Takes currency and unit words off the text, returning what is left and the unit they named. */
function splitUnit(text: string): { rest: string; units: FactUnit[] } {
  const units: FactUnit[] = [];
  const rest = text
    // Whole words only: "years" and "persons" contain "rs" (F-1).
    .replace(/(?<![a-z])(?:pkr|rupees|rs\.?|usd|us\$)(?![a-z])|\$|%/gi, word => {
      units.push(unitFromWord(word) as FactUnit);
      return ' ';
    })
    .replace(/\b([a-z]+)\b/gi, word => {
      const unit = unitFromWord(word);
      if (!unit) return word;
      units.push(unit);
      return ' ';
    })
    .replace(/\s+/g, ' ')
    .trim();
  return { rest, units };
}

/** One full number such as "60 million", "PKR 5 crore" or "1,200"; null when the text is not a number. */
export function parseAmount(text: string): number | null {
  return amountParts(splitUnit(text).rest)?.value ?? null;
}

/** The units written with a value, so "PKR 60 million" is not taken as a count of students. */
export function unitsIn(text: string): FactUnit[] {
  return splitUnit(text).units;
}

type Range = Omit<MarkingBand, 'points'>;

const BELOW = /^(under|below|less than|up to)\s+(.+)$/i;
const ABOVE = /^(over|above|more than|at least)\s+(.+)$/i;
const AND_ABOVE = /^(.+?)\s*(?:\+|or more|and above)$/i;

/** One end of a range, such as "over 5" or "under 10"; "over" and "under" leave the number itself out. */
function endOf(text: string, prefix: RegExp): { amount: Amount; excluded: boolean } | null {
  const found = text.trim().match(prefix);
  const amount = amountParts(found ? found[2] : text);
  if (!amount) return null;
  return { amount, excluded: found ? !/^(up to|at least)$/i.test(found[1]) : false };
}

function band(min: number | null, max: number | null, minOut = false, maxOut = false): Range {
  return { min, max, ...(minOut && { min_excluded: true }), ...(maxOut && { max_excluded: true }) };
}

function rangeOf(range: string): Range | null {
  // One-sided forms first: "up to 5" would otherwise be split at its "to".
  const below = BELOW.test(range) ? endOf(range, BELOW) : null;
  if (below) return band(null, below.amount.value, false, below.excluded);
  const above = ABOVE.test(range) ? endOf(range, ABOVE) : null;
  if (above) return band(above.amount.value, null, above.excluded);
  const andAbove = range.match(AND_ABOVE);
  if (andAbove) {
    const min = amountParts(andAbove[1]);
    return min ? band(min.value, null) : null;
  }
  const found = range.match(/^(.+?)\s*(?:-|–|\bto\b)\s*(.+)$/i);
  if (found) {
    const low = endOf(found[1], ABOVE);
    const high = endOf(found[2], BELOW);
    if (!low || !high) return null;
    // "50 to 100 million" means 50 million to 100 million.
    const shared =
      low.amount.multiplier === 1 &&
      high.amount.multiplier > 1 &&
      low.amount.value * high.amount.multiplier <= high.amount.value;
    const min = shared ? low.amount.value * high.amount.multiplier : low.amount.value;
    return min <= high.amount.value ? band(min, high.amount.value, low.excluded, high.excluded) : null;
  }
  const exact = amountParts(range)?.value;
  return exact == null ? null : band(exact, exact);
}
const PER_ITEM =
  /^(\d+(?:\.\d+)?)\s*(?:marks?|points?)?\s*(?:per|for each|for every|each)\s+([a-z]+)(?:\s*,?\s*(?:up to|max(?:imum)?(?: of)?|capped at)\s*(\d+(?:\.\d+)?)(?:\s*(?:marks?|points?))?)?$/i;

export interface ParsedBandLines {
  bands: MarkingBand[];
  /** The unit named in the lines, or null when none was written. */
  unit: FactUnit | null;
  perItem: number | null;
  cap: number | null;
  /** Lines that could not be read, so nothing is dropped without saying so. */
  errors: string[];
}

export function parseBandLines(text: string): ParsedBandLines {
  const out: ParsedBandLines = { bands: [], unit: null, perItem: null, cap: null, errors: [] };
  const note = (unit: FactUnit | undefined, line: string): boolean => {
    if (!unit) return true;
    if (out.unit && out.unit !== unit) {
      out.errors.push(`${line} (a different unit from the lines above)`);
      return false;
    }
    out.unit = unit;
    return true;
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const rule = line.match(PER_ITEM);
    if (rule) {
      if (!note(unitFromWord(rule[2]) ?? undefined, line)) continue;
      out.perItem = Number(rule[1]);
      out.cap = rule[3] ? Number(rule[3]) : null;
      continue;
    }
    const m = line.match(/^(.*?)\s*(?:=|:)\s*(\d+(?:\.\d+)?)\s*(?:marks?|points?)?$/i);
    const { rest, units } = m ? splitUnit(m[1]) : { rest: '', units: [] };
    const range = m ? rangeOf(rest) : null;
    if (!m || !range || new Set(units).size > 1) {
      out.errors.push(line);
      continue;
    }
    if (!note(units[0], line)) continue;
    if (out.bands.length >= MAX_BANDS) out.errors.push(`${line} (more than ${MAX_BANDS} bands)`);
    else out.bands.push({ ...range, points: Number(m[2]) });
  }
  return out;
}

const full = (n: number): string => n.toLocaleString('en-US', { maximumFractionDigits: 2 });

export function formatBandLines(rules: {
  bands: readonly MarkingBand[];
  per_item_marks?: number | null;
  per_item_cap?: number | null;
  score_unit?: FactUnit | null;
}): string {
  const lines = rules.bands.map(b => {
    const over = b.min_excluded ? 'over ' : '';
    const under = b.max_excluded ? 'under ' : '';
    let range: string;
    if (b.min == null) range = `${b.max_excluded ? 'under' : 'up to'} ${full(b.max as number)}`;
    else if (b.max == null) range = b.min_excluded ? `over ${full(b.min)}` : `${full(b.min)}+`;
    else if (b.min === b.max) range = full(b.min);
    else range = `${over}${full(b.min)}-${under}${full(b.max)}`;
    return `${range} = ${b.points}`;
  });
  if (rules.per_item_marks != null) {
    const one: Partial<Record<FactUnit, string>> = {
      contracts: 'contract',
      projects: 'project',
      years: 'year',
      staff: 'staff',
      students: 'student',
      sittings: 'sitting',
      certificates: 'certificate'
    };
    const item = (rules.score_unit && one[rules.score_unit]) || 'item';
    const cap = rules.per_item_cap != null ? `, up to ${rules.per_item_cap}` : '';
    lines.push(`${rules.per_item_marks} per ${item}${cap}`);
  }
  return lines.join('\n');
}
