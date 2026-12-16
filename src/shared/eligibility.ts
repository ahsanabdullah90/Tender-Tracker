/** Automated RFP eligibility and JV gate (Phase 1B): what the RFP asks, and whether the Firm Vault meets it. */

export type EligibilityVerdict = 'eligible_solo' | 'eligible_jv' | 'knockout_gap' | 'unclear';

export type EligibilityClauseKind =
  | 'registration'
  | 'pec_category'
  | 'turnover'
  | 'similar_projects'
  | 'bid_security'
  | 'jv_rules'
  | 'local_office'
  | 'other';

/**
 * `met`: the lead meets it alone. `met_with_jv`: it is met only together with the JV partner.
 * `gap`: no firm in the Vault meets it. `check`: a person has to confirm it (a bid security, a local office).
 */
export type EligibilityClauseStatus = 'met' | 'met_with_jv' | 'gap' | 'check';

/** One knockout requirement read from the RFP, with the page it came from. */
export interface RfpEligibilityClause {
  kind: EligibilityClauseKind;
  /** The requirement in a short sentence, in the RFP's words. */
  requirement: string;
  /** The registration or PEC category asked for, such as `PRA`, `NTN` or `C-2`. */
  value?: string | null;
  /** Minimum average annual turnover, or the bid security amount, in PKR. */
  amountPkr?: number | null;
  /** How many similar projects. */
  count?: number | null;
  /** Minimum value of each similar project, in PKR. */
  minProjectValuePkr?: number | null;
  /** The page it was found on, such as `[File.pdf p.18]`. */
  citation: string | null;
}

export interface RfpJvRules {
  /** Null when the RFP says nothing about joint ventures. */
  allowed: boolean | null;
  maxPartners: number | null;
  leadSharePct: number | null;
  citation: string | null;
}

export interface RfpEligibilityRules {
  clauses: RfpEligibilityClause[];
  jv: RfpJvRules;
}

export interface EligibilityClauseResult extends RfpEligibilityClause {
  status: EligibilityClauseStatus;
  /** The company (or JV pair) whose Vault records meet it. */
  by: string | null;
  /** The Vault records that were matched, for example `PEC C-4 card (valid to 2027-06-30)`. */
  evidence: string[];
  /** For a gap: what is missing, such as `Needs C-2; the Vault holds C-4`. */
  note: string;
}

export interface EligibilityReport {
  generated_at: string;
  /** The AI that read the RFP, `bid-brief` when it came from the tender's brief, or `none`. */
  model: string;
  verdict: EligibilityVerdict;
  /** The one-line verdict shown on the badge. */
  summary: string;
  lead: string | null;
  partner: string | null;
  clauses: EligibilityClauseResult[];
  /** What was read from the RFP, kept so a re-check after a Vault change needs no AI call. */
  rules: RfpEligibilityRules;
}

/** The columns a tender gets from the eligibility gate. */
export interface TenderEligibilityFields {
  eligibility_report?: EligibilityReport | null;
  eligibility_status?: EligibilityVerdict | null;
  eligibility_checked_at?: string | null;
}

/** Tenders at or above this AI fit score are checked automatically (aligned with the fit check). */
export const ELIGIBILITY_MIN_FIT_SCORE = 60;
/** The RFP needs at least this much clean text before it is read. */
export const ELIGIBILITY_MIN_TEXT_CHARS = 400;

export const ELIGIBILITY_VERDICT_LABELS: Record<EligibilityVerdict, string> = {
  eligible_solo: 'Eligible (Solo)',
  eligible_jv: 'Eligible with JV',
  knockout_gap: 'Knockout gap',
  unclear: 'Eligibility unclear'
};
