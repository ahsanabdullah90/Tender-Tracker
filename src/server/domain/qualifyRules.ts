import { bandFor, COUNT_UNITS, standing } from './factRegister.js';
import { amountsOf, LIMIT_WORDS, plain, withoutSectionNumbers } from './qualifyText.js';
import type { FactKey, FactUnit } from '../../shared/factTypes.js';
import type { MarkingBand, TenderRequirement } from '../../shared/requirementTypes.js';
import type { QualifyMode } from '../../shared/qualify.js';

/**
 * Pure rules of the qualify page (EX-1b): which record a line asks about, what threshold it sets and the marks a
 * figure earns. When a line's wording is not clear the app says so and claims nothing.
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

/** "In the last 5 years" gives 5; null when the line sets no period. */
export function recentYearsOf(text: string): number | null {
  const found = /(?:last|past|preceding|previous)\s+(\d{1,2})\s+(?:financial\s+|fiscal\s+)?years?/.exec(plain(text));
  return found ? Number(found[1]) : null;
}

export interface Threshold {
  source: ClaimSource;
  /** The unit the threshold counts in. */
  unit: FactUnit;
  min: number;
}

const AT_LEAST = '(?:at least|a minimum of|minimum of|minimum|not less than|no less than)\\s+';
/** A count of projects needs "at least" or a verb such as "completed", so a stray number is never read as one. */
const DONE = '(?:completed|executed|implemented|delivered|undertaken|carried out|performed|conducted)';
const FILLER =
  '(?:(?!years?\\b|months?\\b|days?\\b|million\\b|crore\\b|marks?\\b|of\\b|for\\b|in\\b|on\\b|per\\b|the\\b|copy\\b|copies\\b)[a-z-]+\\s+){0,3}?';
const PROJECT = '(?:assignments?|contracts?|projects?)\\b(?!\\s+(?:staff|managers?|teams?|members?|personnel))';
const PROJECT_COUNTS = [
  new RegExp(`(?:${AT_LEAST}|\\b${DONE}\\s+(?:of\\s+)?)(\\d{1,2})(?![\\d.])\\s+${FILLER}${PROJECT}`),
  new RegExp(
    `(?<![\\d.])\\b(\\d{1,2})\\s+${FILLER}${PROJECT}\\s+(?:(?:successfully|been|must be|should be)\\s+)*${DONE}`
  )
];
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
const YEARS = [
  new RegExp(`${AT_LEAST}(\\d{1,2})\\s*years`),
  // Not the period in "in the last 5 years of operation".
  /(?<!(?:last|past|previous|preceding)\s)\b(\d{1,2})\s*\+?\s*years'?\s+(?:of\s+)?(?:experience|existence|operation|in business)/
];

/** The pass or fail figure a condition sets, when its wording is plain enough to check. */
export function thresholdOf(text: string): Threshold | null {
  const line = withoutSectionNumbers(plain(text));
  if (LIMIT_WORDS.test(line)) return null;
  if (/\b(turnover|revenue)\b/.test(line)) {
    const [money, more] = amountsOf(text).list;
    if (!money || more || money.currency === 'other') return null;
    return { source: 'turnover', unit: money.currency, min: money.value };
  }
  for (const pattern of PROJECT_COUNTS) {
    const found = pattern.exec(line);
    if (found) return PERSON.test(text) ? null : { source: 'projects', unit: 'projects', min: Number(found[1]) };
  }
  for (const [pattern, source, unit] of COUNTED_WORDS) {
    const found = pattern.exec(line);
    if (found) return PERSON.test(text) ? null : { source, unit, min: Number(found[1]) };
  }
  const years = YEARS.map(pattern => pattern.exec(line)).find(Boolean);
  if (years && sourceOf(text, 'years')) return { source: 'years_in_business', unit: 'years', min: Number(years[1]) };
  return null;
}

/** Price lines are scored from the price, not from the Vault, and are no part of the technical marks. */
export function isPriceLine(row: Pick<TenderRequirement, 'text' | 'category'>): boolean {
  if (/\b(turnover|revenue|financial (capacity|capability|strength|standing|position|soundness))\b/i.test(row.text)) {
    return false;
  }
  return (
    row.category === 'financial' ||
    /\b(financial (proposal|bid|score|offer|evaluation)|price (score|bid|proposal|evaluation)|quoted (price|rate))\b|^\s*price\b/i.test(
      row.text
    )
  );
}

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
