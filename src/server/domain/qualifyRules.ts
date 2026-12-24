import { bandFor, COUNT_UNITS, standing } from './factRegister.js';
import { parseAmountPkr } from './eligibilityParsing.js';
import type { FactKey, FactUnit } from '../../shared/factTypes.js';
import type { MarkingBand, TenderRequirement } from '../../shared/requirementTypes.js';
import type { PassMark, QualifyMode } from '../../shared/qualify.js';

/**
 * Pure rules of the qualify page (EX-1b): which record a line asks about, what threshold it sets, the pass mark, and
 * the marks a figure earns. When a line's wording is not clear the app says so and claims nothing.
 */

/** Where a figure comes from: the fact register, the company record (turnover) or the projects register. */
export type ClaimSource = FactKey | 'turnover' | 'projects';

const PERSON =
  /\b(team leader|expert|specialist|key (staff|personnel|professionals?)|cvs?|degree|proposed (staff|team)|qualifications? of)\b/i;
const FIRM =
  /\b(firm|company|organi[sz]ation|bidder|applicant|in business|incorporat\w*|registration|registered|establish\w*|existence|operation)\b/i;

export function sourceOf(text: string, unit: FactUnit | null): ClaimSource | null {
  switch (unit) {
    case 'students':
      return 'students_assessed';
    case 'sittings':
      return 'assessment_sittings';
    case 'certificates':
      return PERSON.test(text) ? null : 'certifications_held';
    case 'staff':
      return 'professional_staff';
    case 'contracts':
    case 'projects':
      return PERSON.test(text) ? null : 'projects';
    case 'PKR':
      return /\b(turnover|revenue)\b/i.test(text) ? 'turnover' : null;
    case 'years':
      // A person's years of experience come from a CV and are judged, never read from the firm's record.
      return !PERSON.test(text) && FIRM.test(text) ? 'years_in_business' : null;
    default:
      return null;
  }
}

const WORDS = 'one two three four five six seven eight nine ten eleven twelve'.split(' ');

/** Lower case, "five (5)" and "five" as 5, and no thousands commas, so figures can be matched. */
function plain(text: string): string {
  return text
    .toLowerCase()
    .replace(/(\d),(?=\d)/g, '$1')
    .replace(/\b[a-z]+\s*\((\d+)\)/g, '$1')
    .replace(new RegExp(`\\b(${WORDS.join('|')})\\b`, 'g'), w => String(WORDS.indexOf(w) + 1));
}

/** "In the last 5 years" gives 5; null when the line sets no period. */
export function recentYearsOf(text: string): number | null {
  const found = /(?:last|past|preceding|previous)\s+(\d{1,2})\s+(?:financial\s+|fiscal\s+)?years?/.exec(plain(text));
  return found ? Number(found[1]) : null;
}

const MONEY =
  /(?:pkr|rs\.?|rupees)\s*\d+(?:\.\d+)?\s*(?:(?:billion|bn|crore|cr|million|mn|m|lakh|lac|thousand|k)\b)?|\d+(?:\.\d+)?\s*(?:billion|crore|million|lakh)\b/g;

/** The single rupee amount a line names; null when it names none or several different ones. */
export function moneyOf(text: string): number | null {
  const found = new Set((plain(text).match(MONEY) ?? []).map(m => parseAmountPkr(m)));
  return found.size === 1 ? [...found][0] : null;
}

export interface Threshold {
  source: ClaimSource;
  /** The unit the threshold counts in. */
  unit: FactUnit;
  min: number;
}

const AT_LEAST = '(?:at least|a minimum of|minimum of|minimum|not less than|no less than)\\s+';
const COUNTED_WORDS: [RegExp, ClaimSource, FactUnit][] = [
  [
    new RegExp(`${AT_LEAST}(\\d+)\\s+(?:full[- ]time\\s+)?(?:professional|technical|permanent)?\\s*staff`),
    'professional_staff',
    'staff'
  ],
  [new RegExp(`${AT_LEAST}(\\d+)\\s+students`), 'students_assessed', 'students'],
  [new RegExp(`${AT_LEAST}(\\d+)\\s+(?:assessment\\s+)?sittings`), 'assessment_sittings', 'sittings'],
  [new RegExp(`${AT_LEAST}(\\d+)\\s+(?:valid\\s+)?certifications`), 'certifications_held', 'certificates']
];

/** The pass or fail figure a condition sets, when its wording is plain enough to check. */
export function thresholdOf(text: string): Threshold | null {
  const line = plain(text);
  if (/\b(turnover|revenue)\b/.test(line)) {
    const min = moneyOf(text);
    return min ? { source: 'turnover', unit: 'PKR', min } : null;
  }
  const projects =
    /\b(\d{1,2})\s+(?:(?!years?\b|months?\b|days?\b|million\b|crore\b|marks?\b|of\b|for\b|in\b|on\b|per\b|the\b|copy\b|copies\b)[a-z-]+\s+){0,3}?(?:assignments?|contracts?|projects?)\b/.exec(
      line
    );
  if (projects && !PERSON.test(text)) return { source: 'projects', unit: 'projects', min: Number(projects[1]) };
  for (const [pattern, source, unit] of COUNTED_WORDS) {
    const found = pattern.exec(line);
    if (found) return PERSON.test(text) ? null : { source, unit, min: Number(found[1]) };
  }
  // "At least 5 years" or "5 years of experience", but not the period in "in the last 5 years".
  const years =
    new RegExp(`${AT_LEAST}(\\d{1,2})\\s*years`).exec(line) ??
    /\b(\d{1,2})\s*\+?\s*years'?\s+(?:of\s+)?(?:experience|existence|operation|in business)/.exec(line);
  if (years && sourceOf(text, 'years')) return { source: 'years_in_business', unit: 'years', min: Number(years[1]) };
  return null;
}

const PASS_WORDS =
  /\b(pass(ing)?[- ]?(marks?|score)|(minimum|min\.)\s+(technical\s+)?(qualifying|qualification|passing|required)?\s*(technical\s+)?(score|marks)|required to qualify|to (technically )?qualify)\b/i;

// The line must talk about marks or a score, so "bid security of 2% required to qualify" is not read as one.
export const isPassMarkLine = (text: string): boolean =>
  PASS_WORDS.test(text) && /\b(mark|point|scor)/i.test(text) && /\d/.test(text);

/** The pass mark read from the matrix lines; a percentage is taken of the technical marks. The highest wins. */
export function passMarkOf(rows: readonly Pick<TenderRequirement, 'text'>[], totalMarks: number): PassMark | null {
  let best: PassMark | null = null;
  for (const { text } of rows) {
    if (!isPassMarkLine(text)) continue;
    const line = plain(text);
    const percent = /(\d+(?:\.\d+)?)\s*(?:%|percent)/.exec(line);
    const stated = /(\d+(?:\.\d+)?)\s*(?:marks?|points?)\b/.exec(line) ?? /(?:is|of|:)\s*(\d+(?:\.\d+)?)\b/.exec(line);
    const marks = percent ? (Number(percent[1]) * totalMarks) / 100 : stated ? Number(stated[1]) : null;
    if (marks == null || marks <= 0 || marks > totalMarks) continue;
    if (!best || marks > best.marks) best = { marks: Math.round(marks * 100) / 100, from: text };
  }
  return best;
}

/** Price and financial-bid lines are scored from the price, not from the Vault. */
export const isPriceLine = (text: string): boolean =>
  /\b(financial (proposal|bid|score|offer)|price (score|bid|proposal)|quoted (price|rate))\b/i.test(text);

export type ScoredLine = Pick<TenderRequirement, 'points' | 'bands' | 'score_unit' | 'per_item_marks' | 'per_item_cap'>;

export interface Marks {
  points: number;
  flags: string[];
}

/** The mark from the bands alone. A figure above the last band keeps that band's marks. */
function bandMarks(value: number, bands: readonly MarkingBand[], mode: QualifyMode, flags: string[]): number {
  const hit = bandFor(value, bands, mode === 'strict' ? 'strict' : 'best');
  if (hit) return hit.points;
  const open = bands.some(b => b.max == null);
  const top = [...bands].sort((a, b) => (b.max ?? 0) - (a.max ?? 0))[0];
  if (!open && top?.max != null && value >= top.max) {
    flags.push('The figure is above the last band; that band is counted.');
    return top.points;
  }
  const lowest = Math.min(...bands.map(b => b.min ?? -Infinity));
  if (value > lowest) flags.push('No band covers this figure.');
  return 0;
}

/**
 * The marks a figure earns on a counted line, never more than the line's own marks. When a line has both bands and a
 * per-item rule, "strict" takes the lower of the two and "accepted" the higher.
 */
export function marksFor(value: number, row: ScoredLine, mode: QualifyMode): Marks {
  const flags: string[] = [];
  const found: number[] = [];
  if (row.bands.length > 0) found.push(bandMarks(value, row.bands, mode, flags));
  if (row.per_item_marks != null && row.score_unit) {
    const cap = row.per_item_cap ?? row.points;
    found.push(
      standing(value, row.score_unit, {
        bands: [],
        score_unit: row.score_unit,
        per_item_marks: row.per_item_marks,
        per_item_cap: cap
      }).points
    );
    if (row.per_item_cap == null && row.points == null) flags.push('No maximum is recorded for the per-item rule.');
  }
  if (found.length === 2) flags.push('This line has both bands and a per-item rule; check which the client uses.');
  const points = found.length ? (mode === 'strict' ? Math.min(...found) : Math.max(...found)) : 0;
  return { points: row.points == null ? points : Math.min(points, row.points), flags };
}

export interface NextStep {
  /** How much more is needed; 0 means "just over the current figure". */
  gap: number;
  points: number;
}

/** The smallest increase that earns more marks under the strict reading; null when nothing more can be gained. */
export function nextStep(value: number, row: ScoredLine): NextStep | null {
  const now = marksFor(value, row, 'strict').points;
  const whole = row.score_unit != null && COUNT_UNITS.includes(row.score_unit);
  const targets = new Set<number>();
  for (const band of row.bands) {
    if (band.min == null || band.min < value) continue;
    // Where two bands touch, the figure is already "at" the next band but strictly still in the lower one.
    targets.add(band.min > value && !band.min_excluded ? band.min : band.min + (whole ? 1 : 0));
  }
  if (row.per_item_marks != null) targets.add(Math.floor(value) + 1);
  for (const target of [...targets].sort((a, b) => a - b)) {
    const probe = !whole && target === value ? value + Math.max(1, Math.abs(value)) * 1e-6 : target;
    const points = marksFor(probe, row, 'strict').points;
    if (points > now) return { gap: target - value, points };
  }
  return null;
}
