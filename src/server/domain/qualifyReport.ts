import { bandFaults, factValueText } from './factRegister.js';
import { buildProjectCriteria } from './projectRanking.js';
import { claimsFor, type ClaimContext, type ClaimRequest, type Claimed } from './qualifyClaims.js';
import { isPassMarkLine, passMarkOf, type PassMarkReading } from './qualifyPassMark.js';
import {
  isPriceLine,
  marksFor,
  nextStep,
  recentYearsOf,
  sourceOf,
  thresholdOf,
  type ClaimSource
} from './qualifyRules.js';
import { amountsOf, type Currency } from './qualifyText.js';
import type { EligibilityReport } from '../../shared/eligibility.js';
import type { FactUnit } from '../../shared/factTypes.js';
import type { MatrixRow } from '../../shared/requirementTypes.js';
import type {
  QualifyCondition,
  QualifyCriterion,
  QualifyReport,
  QualifyTotals,
  QualifyVerdict
} from '../../shared/qualify.js';

/** Puts the qualify page together (EX-1b) from the matrix lines and the team's records. Code does all the arithmetic. */

export interface QualifyInput {
  tenderId: string;
  tenderTitle: string;
  rows: MatrixRow[];
  ctx: ClaimContext;
  eligibility: EligibilityReport | null;
}

/** A joint-venture partner can add to these; a failed registration or age condition it usually cannot fix. */
const PARTNER_CAN_ADD: readonly ClaimSource[] = [
  'turnover',
  'projects',
  'students_assessed',
  'assessment_sittings',
  'professional_staff'
];

/** "1 project", not "1 projects". */
function amount(value: number, unit: FactUnit): string {
  const text = factValueText({ value_number: value, value_text: null, unit });
  return value === 1 ? text.replace(/s$/, '') : text;
}
const marksText = (points: number) => `${points} ${points === 1 ? 'mark' : 'marks'}`;

function request(input: QualifyInput, source: ClaimSource, text: string, currency: Currency = 'PKR'): ClaimRequest {
  const words = (requirement: string) =>
    buildProjectCriteria({
      clause: { kind: 'similar_projects', requirement, citation: null },
      tenderTitle: input.tenderTitle
    }).sectorWords;
  return {
    source,
    text,
    recentYears: recentYearsOf(text),
    amounts: amountsOf(text),
    currency,
    sectorWords: words(text),
    subjectWords: words('')
  };
}

/** A project value is held in rupees only, so another currency or an unreadable figure cannot be compared. */
const cannotCompare = ({ source, amounts }: ClaimRequest) =>
  source === 'projects' && (amounts.unread || amounts.list.some(m => m.currency !== 'PKR'));

/** Records exist, but none of them is finished work with its proof on file. */
const unproven = (claimed: Claimed) => claimed.claims.length > 0 && !claimed.claims.some(c => c.counts_strict);

function byHand(row: MatrixRow): Pick<QualifyCondition, 'result' | 'note'> | null {
  if (!row.status_override) return null;
  const result = row.status_override === 'covered' ? 'pass' : row.status_override === 'missing' ? 'fail' : 'check';
  return { result, note: `You marked this line ${row.status_override} in the matrix.` };
}

function conditionOf(input: QualifyInput, row: MatrixRow) {
  const threshold = thresholdOf(row.text);
  const asked = threshold ? request(input, threshold.source, row.text, threshold.unit === 'USD' ? 'USD' : 'PKR') : null;
  const claimed = asked ? claimsFor(asked, input.ctx) : null;
  const base = { id: row.id, text: row.text, source: row.source, claims: claimed?.claims ?? [] };
  const combinable = threshold !== null && PARTNER_CAN_ADD.includes(threshold.source);
  const done = (result: QualifyCondition['result'], note: string) => ({
    condition: { ...base, result, note } as QualifyCondition,
    combinable
  });

  const hand = byHand(row);
  if (hand) return done(hand.result, hand.note);
  if (!threshold || !asked || !claimed) {
    const seen = row.evidence.map(e => e.label).join(', ');
    return done('check', seen ? `A Vault record looks to match: ${seen}. Confirm it.` : 'Check this line by hand.');
  }
  const needs = `Needs at least ${amount(threshold.min, threshold.unit)}`;
  if (cannotCompare(asked)) return done('check', `${needs}; the amount asked for cannot be compared, check by hand.`);
  if (claimed.accepted === null) return done('check', `${needs}; nothing to compare is recorded in the Vault.`);
  const strict = claimed.strict ?? 0;
  const proven = unproven(claimed) ? 'nothing has proof on file' : `proven ${amount(strict, threshold.unit)}`;
  let have = `${proven}, recorded ${amount(claimed.accepted, threshold.unit)}`;
  const { combined } = claimed;
  if (combined) {
    const rupees = (n: number) => `PKR ${n.toLocaleString('en-US')}`;
    have += `; together worth ${rupees(combined.strict)} proven of ${rupees(combined.need)} asked`;
  }
  const enough = (count: number, total: number | undefined) =>
    count >= threshold.min && (!combined || (total ?? 0) >= combined.need);
  const result = enough(strict, combined?.strict)
    ? 'pass'
    : enough(claimed.accepted, combined?.accepted)
      ? 'claimed'
      : 'fail';
  const note = `${needs}; ${have}.`;
  return done(result, threshold.source === 'turnover' ? `${note} ${TURNOVER_NOTE}` : note);
}

const TURNOVER_NOTE = 'Turnover is from company record; no file checked.';

function bandText(value: number | null, unit: FactUnit, points: number): string {
  return value === null ? 'Nothing recorded' : `${amount(value, unit)} = ${marksText(points)}`;
}

function criterionOf(input: QualifyInput, row: MatrixRow): QualifyCriterion {
  const out: QualifyCriterion = {
    id: row.id,
    text: row.text,
    source: row.source,
    scoring: row.scoring,
    max: row.points,
    strict: null,
    accepted: null,
    strict_band: '',
    accepted_band: '',
    next: null,
    flags: [],
    claims: []
  };
  if (row.points == null) out.flags.push('No marks are given for this line.');
  if (row.bands_unread.length > 0) out.flags.push('Some bands could not be read; type them in the matrix.');
  if (row.scoring === null) out.flags.push('Set it as counted or judged in the matrix.');
  if (row.scoring !== 'counted') return out;

  const hasRules = row.bands.length > 0 || row.per_item_marks != null;
  const source = sourceOf(row.text, row.score_unit);
  if (!hasRules) out.flags.push('No bands are recorded; type them in the matrix.');
  if (!row.score_unit) out.flags.push('What the bands count is not set.');
  else if (!source) out.flags.push('No record in the Vault matches this line; score it by hand.');
  if (!hasRules || !row.score_unit || !source) return out;

  const asked = request(input, source, row.text, row.score_unit === 'USD' ? 'USD' : 'PKR');
  const claimed = claimsFor(asked, input.ctx);
  out.claims = claimed.claims;
  if (cannotCompare(asked) || claimed.combined) {
    out.flags.push('The value this line asks for cannot be worked out here; score it by hand.');
    return out;
  }
  if (claimed.accepted === null) {
    out.flags.push('Nothing to compare is recorded in the Vault.');
    return out;
  }
  const strict = marksFor(claimed.strict ?? 0, row, 'strict');
  const accepted = marksFor(claimed.accepted, row, 'accepted');
  out.strict = strict.points;
  out.accepted = accepted.points;
  out.strict_band = unproven(claimed)
    ? 'no record with proof on file'
    : bandText(claimed.strict, row.score_unit, out.strict);
  out.accepted_band = bandText(claimed.accepted, row.score_unit, out.accepted);
  out.flags.push(...new Set([...strict.flags, ...accepted.flags]));
  if (source === 'turnover') out.flags.push(TURNOVER_NOTE);
  const value = claimed.strict ?? 0;
  // With nothing proven, the next step is proof on file rather than a bigger figure.
  const step = unproven(claimed) ? null : nextStep(value, row);
  if (step) {
    const more =
      step.gap === 0 ? `Just over ${amount(value, row.score_unit)}` : `${amount(step.gap, row.score_unit)} more`;
    out.next = `${more} gives ${marksText(step.points)}`;
  }
  return out;
}

const pageOf = (source: string) => Number(/p\.?\s*(\d+)/i.exec(source)?.[1] ?? NaN);

/**
 * Lines that may be headings: their marks are those of the lines right under them, they have no bands of their own,
 * and the parts are on the same or the next page.
 */
function headingIds(rows: MatrixRow[]): Set<string> {
  const headings = new Set<string>();
  rows.forEach((head, i) => {
    if (!head.points || head.bands.length > 0 || head.per_item_marks != null) return;
    let sum = 0;
    for (let j = i + 1; j < rows.length && sum < head.points; j++) {
      const part = rows[j];
      const gap = pageOf(part.source) - pageOf(head.source);
      // An unknown page gives NaN, which stops here: without pages nothing is taken for a heading.
      if (part.points == null || !(gap >= 0 && gap <= 1)) return;
      sum += part.points;
      if (sum === head.points && j > i + 1) headings.add(head.id);
    }
  });
  return headings;
}

function totalsOf(criteria: QualifyCriterion[]): QualifyTotals {
  const add = (list: QualifyCriterion[], of: (c: QualifyCriterion) => number | null) =>
    Math.round(list.reduce((total, c) => total + (of(c) ?? 0), 0) * 100) / 100;
  const max = (c: QualifyCriterion) => c.max;
  const marks = add(criteria, max);
  const judged = add(
    criteria.filter(c => c.scoring === 'judged'),
    max
  );
  return {
    marks,
    counted: add(
      criteria.filter(c => c.scoring === 'counted'),
      max
    ),
    judged,
    unset: add(
      criteria.filter(c => c.scoring === null),
      max
    ),
    unchecked: add(
      criteria.filter(c => c.scoring === 'counted' && c.strict === null),
      max
    ),
    strict: add(criteria, c => c.strict),
    accepted: add(criteria, c => c.accepted),
    judged_share: marks > 0 ? Math.round((judged / marks) * 100) : 0
  };
}

/** Needing more than this share of the marks that are not counted is too thin to bid alone. */
const HIGH_SHARE = 0.8;

function recommend(
  conditions: ReturnType<typeof conditionOf>[],
  criteria: QualifyCriterion[],
  totals: QualifyTotals,
  mark: PassMarkReading,
  eligibility: EligibilityReport | null,
  /** Some lines may repeat the marks of others, so nothing is concluded against the tender from the pass mark. */
  twice: boolean
): Pick<QualifyReport, 'verdict' | 'reasons' | 'needs_judged'> {
  if (!conditions.length && !criteria.length) {
    const reasons = ['No conditions or criteria are listed yet. Read the RFP in the matrix.'];
    return { verdict: 'unknown', reasons, needs_judged: null };
  }
  const reasons: string[] = [];
  let judgedNeed: QualifyReport['needs_judged'] = null;
  const against = new Set<'partner' | 'skip'>();
  const { pass, doubt } = mark;
  const count = (result: QualifyCondition['result']) => conditions.filter(c => c.condition.result === result).length;
  const nothingRecorded =
    totals.accepted === 0 && conditions.every(c => c.condition.claims.length === 0 && c.condition.result !== 'pass');

  for (const { condition, combinable } of conditions.filter(c => c.condition.result === 'fail')) {
    against.add(combinable ? 'partner' : 'skip');
    reasons.push(`Not met: ${condition.text} ${condition.note}`);
  }
  if (eligibility?.verdict === 'knockout_gap') {
    against.add('skip');
    reasons.push(`The eligibility check found a gap: ${eligibility.summary}`);
  } else if (eligibility?.verdict === 'eligible_jv') {
    against.add('partner');
    reasons.push(`The eligibility check says: ${eligibility.summary}`);
  }

  const allMet = conditions.length > 0 && count('pass') === conditions.length && eligibility?.verdict !== 'unclear';
  if (twice) reasons.push('Some marks may be counted twice; check the marking criteria.');

  if (pass) {
    const open = Math.round((totals.judged + totals.unset + totals.unchecked) * 100) / 100;
    const needed = Math.round(Math.max(0, pass.marks - totals.strict) * 100) / 100;
    const partnerCanAdd = criteria.some(c => c.strict !== null && c.max !== null && c.strict < c.max);
    if (twice) {
      reasons.push(`Pass mark ${pass.marks}: ${totals.strict} marks are proven.`);
    } else if (needed > 0 && allMet && needed <= totals.judged) {
      // Every condition is met, so what is left is how well the judged parts are written.
      judgedNeed = { needed, of: totals.judged, thin: needed > totals.judged * HIGH_SHARE };
      reasons.push(
        `Pass mark ${pass.marks}: ${totals.strict} marks are proven, so ${needed} of the ${totals.judged} judged marks are needed.`
      );
      if (judgedNeed.thin) reasons.push('That is very thin, so bidding is not advised.');
    } else if (totals.accepted + open < pass.marks) {
      against.add(partnerCanAdd ? 'partner' : 'skip');
      reasons.push(
        `Even with every claim accepted and full marks elsewhere, the pass mark of ${pass.marks} is out of reach.`
      );
    } else if (needed === 0) {
      reasons.push(`Pass mark ${pass.marks}: the ${totals.strict} proven marks reach it.`);
    } else if (!nothingRecorded && needed > open * HIGH_SHARE) {
      against.add(partnerCanAdd ? 'partner' : 'skip');
      reasons.push(`Passing needs ${needed} of the ${open} marks that are not counted, which is very thin.`);
    } else {
      reasons.push(
        `Pass mark ${pass.marks}: ${totals.strict} marks are proven, so ${needed} of the other ${open} are needed.`
      );
    }
  } else if (doubt) {
    reasons.push(`Check the pass mark by hand; it can be read more than one way: ${doubt}`);
  } else if (criteria.length) {
    reasons.push('No pass mark was found. Add it in the matrix as a line such as "Pass mark 70 marks".');
  }
  if (count('claimed')) reasons.push(`${count('claimed')} condition(s) lack proof on file: add it before bidding.`);
  if (count('check')) reasons.push(`${count('check')} condition(s) need checking by hand.`);
  const done = (verdict: QualifyVerdict) => ({ verdict, reasons, needs_judged: judgedNeed });
  if (against.size) return done(against.has('skip') ? 'skip' : 'partner');

  // "Bid" only with every condition met with proof and the proven marks at the pass mark.
  if (allMet && pass && totals.strict >= pass.marks) return done('bid');
  if (judgedNeed) return done('can_pass');
  if (!conditions.length) reasons.push('No pass or fail conditions are listed, so check the eligibility lines.');
  const open = twice || nothingRecorded || doubt !== null || count('check') + count('claimed') > 0;
  return done(open ? 'check' : 'unknown');
}

const HEADING_FLAG = 'Looks like a heading or total of other lines, so its marks are not counted again.';
const TWICE_FLAG = 'Marks may be counted twice: this looks like a heading of the lines below it.';
/** A line that is nothing but the total, such as "Sub-total (30 marks)". */
const TOTAL_ROW =
  /^\s*(grand\s+|sub[- ]?)?total(\s+(technical\s+)?(marks|score|points))?\s*[:=(-]?\s*\d*\s*(marks)?\)?\.?\s*$/i;

const pointsOf = (rows: MatrixRow[]) => Math.round(rows.reduce((sum, r) => sum + (r.points ?? 0), 0) * 100) / 100;

/**
 * The criteria with marks counted once. A guessed heading is left out only when that turns the sheet's total into a
 * round hundred which it was not before; otherwise every line counts and the guess is flagged.
 */
function countOnce(input: QualifyInput, scored: MatrixRow[]) {
  const lines = scored.filter(r => !TOTAL_ROW.test(r.text));
  const guesses = headingIds(lines);
  const without = pointsOf(lines.filter(r => !guesses.has(r.id)));
  const drop = guesses.size > 0 && pointsOf(lines) % 100 !== 0 && without % 100 === 0;
  const criteria = scored.map(r => {
    if (TOTAL_ROW.test(r.text) || (drop && guesses.has(r.id))) {
      return { ...criterionOf(input, { ...r, scoring: null }), max: null, flags: [HEADING_FLAG] };
    }
    const line = criterionOf(input, r);
    return guesses.has(r.id) ? { ...line, flags: [TWICE_FLAG, ...line.flags] } : line;
  });
  return { criteria, twice: guesses.size > 0 && !drop };
}

export function buildQualifyReport(input: QualifyInput): QualifyReport {
  const current = input.rows.filter(r => !r.from_earlier);
  const conditions = current
    .filter(
      r =>
        r.kind === 'requirement' &&
        r.mandatory &&
        r.category !== 'submission' &&
        !isPassMarkLine(r.text) &&
        (r.category === 'eligibility' || thresholdOf(r.text) !== null)
    )
    .map(r => conditionOf(input, r));
  const marked = current.filter(r => r.kind === 'criterion' && !isPassMarkLine(r.text));
  const scored = marked.filter(r => !isPriceLine(r));
  const { criteria, twice } = countOnce(input, scored);
  const totals = totalsOf(criteria);
  const mark = passMarkOf(current, totals.marks);
  return {
    tender_id: input.tenderId,
    team: input.ctx.companies.map(c => c.name),
    conditions: conditions.map(c => c.condition),
    criteria,
    totals,
    pass_mark: mark.pass,
    pass_mark_check: mark.doubt,
    price_lines: marked.length - scored.length,
    ...recommend(conditions, criteria, totals, mark, input.eligibility, twice),
    questions: scored.flatMap(r => bandFaults(r.bands, r.score_unit).map(fault => `${r.text}: ${fault}`)),
    earlier_lines: input.rows.length - current.length
  };
}
