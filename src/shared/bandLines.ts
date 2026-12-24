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
    .replace(/(pkr|rupees|rs\.?|usd|us\$|\$|%)/gi, word => {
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

function rangeOf(range: string): { min: number | null; max: number | null } | null {
  let found: RegExpMatchArray | null;
  const one = (s: string) => amountParts(s)?.value ?? null;
  if ((found = range.match(/^(.+?)\s*(?:-|–|\bto\b)\s*(.+)$/i))) {
    const low = amountParts(found[1]);
    const high = amountParts(found[2]);
    if (!low || !high) return null;
    // "50 to 100 million" means 50 million to 100 million.
    const shared = low.multiplier === 1 && high.multiplier > 1 && low.value * high.multiplier <= high.value;
    const min = shared ? low.value * high.multiplier : low.value;
    return min <= high.value ? { min, max: high.value } : null;
  }
  if ((found = range.match(/^(?:(?:over|above|at least)\s+(.+)|(.+?)\s*(?:\+|or more|and above))$/i))) {
    const min = one(found[1] ?? found[2]);
    return min == null ? null : { min, max: null };
  }
  if ((found = range.match(/^(?:under|below|up to|less than)\s+(.+)$/i))) {
    const max = one(found[1]);
    return max == null ? null : { min: null, max };
  }
  const exact = one(range);
  return exact == null ? null : { min: exact, max: exact };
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
    if (note(units[0], line)) out.bands.push({ ...range, points: Number(m[2]) });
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
    let range = `${b.min == null ? '' : full(b.min)}-${b.max == null ? '' : full(b.max)}`;
    if (b.min == null) range = `under ${full(b.max as number)}`;
    else if (b.max == null) range = `${full(b.min)}+`;
    else if (b.min === b.max) range = full(b.min);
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
