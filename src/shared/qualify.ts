/**
 * The qualify page (EX-1b): can this bid team meet the pass or fail conditions, how many marks does it reach, and
 * should it bid, find a partner or skip. Everything is worked out on this PC from the matrix lines and the Vault.
 */

/** "Accepted" takes every recorded claim; "strict" takes only finished work with its proof on file. */
export type QualifyMode = 'strict' | 'accepted';

export interface QualifyTest {
  name: string;
  /** Null when the record does not say. */
  ok: boolean | null;
}

/** One recorded figure or project behind a mark, with its proof. */
export interface QualifyClaim {
  company: string;
  label: string;
  value: string;
  /** The Vault file that proves it, and the page in it. */
  proof: string | null;
  page: string | null;
  counts_strict: boolean;
  counts_accepted: boolean;
  /** Project tests (finished, inside the period, above the value, similar, certificate); empty for a fact. */
  tests: QualifyTest[];
}

/** `pass`: proven. `claimed`: met only if the client accepts unproven claims. `check`: a person has to look. */
export type ConditionResult = 'pass' | 'claimed' | 'fail' | 'check';

export const CONDITION_LABELS: Record<ConditionResult, string> = {
  pass: 'Met',
  claimed: 'Met if accepted',
  fail: 'Not met',
  check: 'Check by hand'
};

export interface QualifyCondition {
  id: string;
  text: string;
  source: string;
  result: ConditionResult;
  /** What was compared, such as "Needs 5 years; proven 8". */
  note: string;
  claims: QualifyClaim[];
}

export interface QualifyCriterion {
  id: string;
  text: string;
  source: string;
  scoring: 'counted' | 'judged' | null;
  max: number | null;
  /** Null when the app cannot count this line (judged, not set, or nothing it can compare). */
  strict: number | null;
  accepted: number | null;
  /** What each mark rests on, such as "8 years = 3 marks". */
  strict_band: string;
  accepted_band: string;
  /** The next step up and the gap to it, checked strictly. */
  next: string | null;
  flags: string[];
  claims: QualifyClaim[];
}

export interface QualifyTotals {
  /** All technical marks the criteria give. */
  marks: number;
  counted: number;
  judged: number;
  /** Lines whose counted or judged is not set yet. */
  unset: number;
  /** Counted lines the app cannot work out. */
  unchecked: number;
  strict: number;
  accepted: number;
  /** Share of all marks that are judged, 0-100. */
  judged_share: number;
}

export interface PassMark {
  marks: number;
  /** The line it was read from. */
  from: string;
}

export type QualifyVerdict = 'bid' | 'can_pass' | 'partner' | 'skip' | 'check' | 'unknown';

export const VERDICT_LABELS: Record<QualifyVerdict, string> = {
  bid: 'Bid',
  can_pass: 'Can pass on judged marks',
  partner: 'Find a partner',
  skip: 'Skip',
  check: 'Check by hand',
  unknown: 'Not enough to say'
};

export interface QualifyReport {
  tender_id: string;
  /** The companies whose records are counted: the bid team, or the Primary company when none is set. */
  team: string[];
  conditions: QualifyCondition[];
  criteria: QualifyCriterion[];
  totals: QualifyTotals;
  pass_mark: PassMark | null;
  /** A pass mark line that can be read more than one way. */
  pass_mark_check: string | null;
  /** Price lines left out of the technical marks. */
  price_lines: number;
  verdict: QualifyVerdict;
  reasons: string[];
  /** With `can_pass`: the judged marks still needed, out of how many. Thin (over 80%) advises against bidding. */
  needs_judged: { needed: number; of: number; thin: boolean } | null;
  /** Faults in the RFP's bands, worth a pre-bid question. */
  questions: string[];
  /** Lines only an earlier reading of the RFP had; they are not counted. */
  earlier_lines: number;
}
