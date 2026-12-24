import type { FactUnit } from './factTypes.js';

/** Compliance matrix (S1): what an RFP asks for, and how well the proposal and the Firm Vault answer it. */

export const REQUIREMENT_KINDS = ['requirement', 'criterion'] as const;
export type RequirementKind = (typeof REQUIREMENT_KINDS)[number];

export const REQUIREMENT_CATEGORIES = ['eligibility', 'technical', 'financial', 'submission', 'other'] as const;
export type RequirementCategory = (typeof REQUIREMENT_CATEGORIES)[number];

export const REQUIREMENT_CATEGORY_LABELS: Record<RequirementCategory, string> = {
  eligibility: 'Eligibility',
  technical: 'Technical',
  financial: 'Financial',
  submission: 'Submission',
  other: 'Other'
};

export const COVERAGE_STATUSES = ['covered', 'partial', 'missing'] as const;
export type CoverageStatus = (typeof COVERAGE_STATUSES)[number];

export const COVERAGE_STATUS_LABELS: Record<CoverageStatus, string> = {
  covered: 'Covered',
  partial: 'Partial',
  missing: 'Missing'
};

/** How a criterion is scored (EX-1a): counted from facts and proof, or judged on how well it is written. */
export const SCORING_KINDS = ['counted', 'judged'] as const;
export type ScoringKind = (typeof SCORING_KINDS)[number];

export const SCORING_LABELS: Record<ScoringKind, string> = { counted: 'Counted', judged: 'Judged' };

/** One marking band such as "5 to 10 years = 3 marks"; either end may be open. */
export interface MarkingBand {
  min: number | null;
  max: number | null;
  points: number;
  /** "Over 10" and "less than 5" do not include the number itself. */
  min_excluded?: boolean;
  max_excluded?: boolean;
}

/** One line the RFP asks bidders to meet, or one evaluation criterion, as read from the tender documents. */
export interface TenderRequirement {
  id: string;
  tender_id: string;
  kind: RequirementKind;
  category: RequirementCategory;
  /** The requirement in the RFP's words, kept short. */
  text: string;
  mandatory: boolean;
  /** Marks for an evaluation criterion; null when the RFP gives none. */
  points: number | null;
  /** Where the RFP says it, such as "RFP.pdf p.12". */
  source: string;
  sort_order: number;
  /** Null until the RFP reading (or the operator) says how the criterion is scored. */
  scoring: ScoringKind | null;
  bands: MarkingBand[];
  /** The unit the bands and per-item rule count in; bands are never compared across units. */
  score_unit: FactUnit | null;
  /** "N marks per item, up to M". */
  per_item_marks: number | null;
  per_item_cap: number | null;
  /** Bands the reading gave that could not be read, as written. */
  bands_unread: string[];
  /** True when the operator typed the scoring or bands; a later reading keeps them. */
  scoring_by_hand: boolean;
  /** The operator's own status for the active profile; wins over the computed one. */
  status_override: CoverageStatus | null;
  /** The operator's note for the active profile. */
  note: string;
  /** True when a later reading of the RFP no longer contains this line but it carries the operator's status or note. */
  from_earlier: boolean;
}

/** A Vault record or person that backs a requirement. */
export interface RequirementEvidence {
  kind: 'card' | 'person';
  id: string;
  label: string;
}

export interface MatrixRow extends TenderRequirement {
  /** Computed from the draft proposal and the Vault. */
  auto_status: CoverageStatus;
  /** The operator's status when set, else the computed one. */
  status: CoverageStatus;
  /** The proposal section that answers it, when one does. */
  section: string | null;
  evidence: RequirementEvidence[];
}

/** How much of the RFP the last reading covered (S1-1, S1-4). */
export interface RequirementReading {
  /** False when a part of the RFP was skipped or failed, so the list may be short. */
  complete: boolean;
  parts_read: number;
  parts_total: number;
  pages_read: number;
  pages_total: number;
}

export interface ComplianceMatrix {
  tender_id: string;
  rows: MatrixRow[];
  summary: Record<CoverageStatus, number> & { total: number };
  /** When the RFP was last read; null when the requirements were only typed by hand or not read yet. */
  extracted_at: string | null;
  model: string | null;
  reading: RequirementReading | null;
  /** False when no proposal draft exists yet, so coverage rests on the Vault alone. */
  has_draft: boolean;
}

export interface RequirementInput {
  id?: string;
  kind?: RequirementKind;
  category?: RequirementCategory;
  text: string;
  mandatory?: boolean;
  points?: number | null;
  source?: string;
  scoring?: ScoringKind | null;
  bands?: MarkingBand[];
  score_unit?: FactUnit | null;
  per_item_marks?: number | null;
  per_item_cap?: number | null;
  bands_unread?: string[];
}
