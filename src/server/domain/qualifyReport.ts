import { bandFaults, factValueText } from './factRegister.js';
import { buildProjectCriteria } from './projectRanking.js';
import { claimsFor, type ClaimContext, type ClaimRequest, type Claimed } from './qualifyClaims.js';
import {
  isPassMarkLine,
  isPriceLine,
  marksFor,
  moneyOf,
  nextStep,
  passMarkOf,
  recentYearsOf,
  sourceOf,
  thresholdOf,
  type ClaimSource
} from './qualifyRules.js';
import type { EligibilityReport } from '../../shared/eligibility.js';
import type { FactUnit } from '../../shared/factTypes.js';
import type { MatrixRow } from '../../shared/requirementTypes.js';
import type {
  PassMark,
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

const amount = (value: number, unit: FactUnit) => factValueText({ value_number: value, value_text: null, unit });

function request(input: QualifyInput, source: ClaimSource, text: string): ClaimRequest {
  const { sectorWords } = buildProjectCriteria({
    clause: { kind: 'similar_projects', requirement: text, citation: null },
    tenderTitle: input.tenderTitle
  });
  return { source, text, recentYears: recentYearsOf(text), minValuePkr: moneyOf(text), sectorWords };
}

function byHand(row: MatrixRow): Pick<QualifyCondition, 'result' | 'note'> | null {
  if (!row.status_override) return null;
  const result = row.status_override === 'covered' ? 'pass' : row.status_override === 'missing' ? 'fail' : 'check';
  return { result, note: `You marked this line ${row.status_override} in the matrix.` };
}

function conditionOf(input: QualifyInput, row: MatrixRow) {
  const threshold = thresholdOf(row.text);
  const claimed = threshold ? claimsFor(request(input, threshold.source, row.text), input.ctx) : null;
  const base = { id: row.id, text: row.text, source: row.source, claims: claimed?.claims ?? [] };
  const combinable = threshold !== null && PARTNER_CAN_ADD.includes(threshold.source);
  const done = (result: QualifyCondition['result'], note: string) => ({
    condition: { ...base, result, note } as QualifyCondition,
    combinable
  });

  const hand = byHand(row);
  if (hand) return done(hand.result, hand.note);
  if (!threshold || !claimed) {
    const seen = row.evidence.map(e => e.label).join(', ');
    return done('check', seen ? `A Vault record looks to match: ${seen}. Confirm it.` : 'No matching record found.');
  }
  const needs = `Needs at least ${amount(threshold.min, threshold.unit)}`;
  if (claimed.accepted === null) return done('check', `${needs}; nothing is recorded in the Vault.`);
  const proven = unproven(claimed)
    ? 'nothing has proof on file'
    : `proven ${amount(claimed.strict ?? 0, threshold.unit)}`;
  const have = `${proven}, recorded ${amount(claimed.accepted, threshold.unit)}`;
  const result =
    (claimed.strict ?? 0) >= threshold.min ? 'pass' : claimed.accepted >= threshold.min ? 'claimed' : 'fail';
  return done(result, `${needs}; ${have}.`);
}

/** Records exist, but none of them is finished work with its proof on file. */
const unproven = (claimed: Claimed) => claimed.claims.length > 0 && !claimed.claims.some(c => c.counts_strict);

function bandText(value: number | null, unit: FactUnit, points: number): string {
  return value === null ? 'Nothing recorded' : `${amount(value, unit)} = ${points} ${points === 1 ? 'mark' : 'marks'}`;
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

  const claimed: Claimed = claimsFor(request(input, source, row.text), input.ctx);
  out.claims = claimed.claims;
  const strict = claimed.strict === null ? null : marksFor(claimed.strict, row, 'strict');
  const accepted = claimed.accepted === null ? null : marksFor(claimed.accepted, row, 'accepted');
  out.strict = strict?.points ?? 0;
  out.accepted = accepted?.points ?? 0;
  out.strict_band = unproven(claimed)
    ? 'no record with proof on file'
    : bandText(claimed.strict, row.score_unit, out.strict);
  out.accepted_band = bandText(claimed.accepted, row.score_unit, out.accepted);
  out.flags.push(...new Set([...(strict?.flags ?? []), ...(accepted?.flags ?? [])]));
  const value = claimed.strict ?? 0;
  // With nothing proven, the next step is proof on file rather than a bigger figure.
  const step = unproven(claimed) ? null : nextStep(value, row);
  if (step) {
    const more =
      step.gap === 0 ? `Just over ${amount(value, row.score_unit)}` : `${amount(step.gap, row.score_unit)} more`;
    out.next = `${more} gives ${step.points} marks`;
  }
  return out;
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

const RANK: Record<QualifyVerdict, number> = { unknown: 0, bid: 1, partner: 2, skip: 3 };
/** Needing more than this share of the marks that are not counted is too thin to bid alone. */
const HIGH_SHARE = 0.8;

function recommend(
  conditions: ReturnType<typeof conditionOf>[],
  criteria: QualifyCriterion[],
  totals: QualifyTotals,
  pass: PassMark | null,
  eligibility: EligibilityReport | null
): { verdict: QualifyVerdict; reasons: string[] } {
  if (!conditions.length && !criteria.length) {
    return { verdict: 'unknown', reasons: ['No conditions or criteria are listed yet. Read the RFP in the matrix.'] };
  }
  let verdict: QualifyVerdict = 'bid';
  const reasons: string[] = [];
  const worsen = (to: QualifyVerdict) => {
    if (RANK[to] > RANK[verdict]) verdict = to;
  };

  for (const { condition, combinable } of conditions.filter(c => c.condition.result === 'fail')) {
    worsen(combinable ? 'partner' : 'skip');
    reasons.push(`Not met: ${condition.text} ${condition.note}`);
  }
  if (eligibility?.verdict === 'knockout_gap') {
    worsen('skip');
    reasons.push(`The eligibility check found a gap: ${eligibility.summary}`);
  } else if (eligibility?.verdict === 'eligible_jv') {
    worsen('partner');
    reasons.push(`The eligibility check says: ${eligibility.summary}`);
  }

  if (pass) {
    const open = Math.round((totals.judged + totals.unset + totals.unchecked) * 100) / 100;
    const needed = Math.round(Math.max(0, pass.marks - totals.strict) * 100) / 100;
    const partnerCanAdd = criteria.some(c => c.strict !== null && c.max !== null && c.strict < c.max);
    if (totals.accepted + open < pass.marks) {
      worsen(partnerCanAdd ? 'partner' : 'skip');
      reasons.push(
        `Even with every claim accepted and full marks elsewhere, the pass mark of ${pass.marks} is out of reach.`
      );
    } else if (needed > open * HIGH_SHARE) {
      worsen(partnerCanAdd ? 'partner' : 'skip');
      reasons.push(`Passing needs ${needed} of the ${open} marks that are not counted, which is very thin.`);
    } else {
      reasons.push(
        `Pass mark ${pass.marks}: ${totals.strict} marks are proven, so ${needed} of the other ${open} are needed.`
      );
    }
  } else if (criteria.length) {
    reasons.push('No pass mark was found. Add it in the matrix as a line such as "Pass mark 70 marks".');
  }

  const count = (result: QualifyCondition['result']) => conditions.filter(c => c.condition.result === result).length;
  // "Bid" needs something behind it: a condition met, or a pass mark that was weighed.
  if (verdict === 'bid' && !pass && count('pass') + count('claimed') === 0) verdict = 'unknown';
  if (count('claimed')) reasons.push(`${count('claimed')} condition(s) lack proof on file: add it before bidding.`);
  if (count('check')) reasons.push(`${count('check')} condition(s) need checking by hand.`);
  return { verdict, reasons };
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
  const scored = current.filter(r => r.kind === 'criterion' && !isPassMarkLine(r.text) && !isPriceLine(r.text));
  const criteria = scored.map(r => criterionOf(input, r));
  const totals = totalsOf(criteria);
  const pass = passMarkOf(current, totals.marks);
  return {
    tender_id: input.tenderId,
    team: input.ctx.companies.map(c => c.name),
    conditions: conditions.map(c => c.condition),
    criteria,
    totals,
    pass_mark: pass,
    ...recommend(conditions, criteria, totals, pass, input.eligibility),
    questions: scored.flatMap(r => bandFaults(r.bands, r.score_unit).map(fault => `${r.text}: ${fault}`)),
    earlier_lines: input.rows.length - current.length
  };
}
