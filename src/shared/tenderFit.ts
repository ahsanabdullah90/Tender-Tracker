/**
 * AI tender fit check (docs/13 MATCH-10): a cheap AI model scores each open tender 0-100 against the
 * operator's line of work. The thresholds and defaults here are shared by the server and the client.
 */

/** From this score a tender belongs in the Inbox, whether the keywords matched it or left it out. */
export const FIT_INBOX_MIN = 60;
/**
 * Below the Inbox line, a keyword-matched tender goes to Review. A tender the keywords left out is brought
 * back to Review from this score, and stays filtered out below it.
 */
export const FIT_REVIEW_MIN = 40;

export const FIT_PROFILE_MAX_CHARS = 3000;

/** The operator-approved starting text; editable in Settings & data > AI Tools. */
export const DEFAULT_FIT_PROFILE =
  'We are a Pakistan-based education and development firm. We bid on: education-sector consultancy ' +
  '(third-party validation and monitoring, evaluations, baseline and endline surveys, feasibility studies, ' +
  'technical assistance); curriculum, textbook, teacher-training and student-assessment work; learning ' +
  'platforms, LMS and EdTech; running or managing public schools under PPP, and non-formal or accelerated ' +
  'learning programmes; construction, repair and upgrading of school, college and university buildings; ' +
  'technical and vocational (TVET) training as a training service provider; solar and clean-energy ' +
  'installations; and software, digitisation and IT systems for government. We do not bid on medical, ' +
  'hospital, legal or audit work, on goods-only purchases such as vehicles, furniture or general equipment, ' +
  'or on construction that is not for education buildings. We do not bid on construction supervision or ' +
  'design-supervision consultancy, or on civil works for buildings that are not schools, colleges, ' +
  'universities or training institutes. We do bid on supplying school science, STEAM and robotics labs and ' +
  'kits, foundation learning kits, and printing of learning material when bought for schools.';

export const FIT_SECTORS = [
  'Education',
  'Skills & TVET',
  'EdTech & IT',
  'Solar & Energy',
  'Buildings & Civil',
  'Roads & Transport',
  'Water & Sanitation',
  'Health',
  'Goods & Equipment',
  'Other'
] as const;

export const FIT_WORK_TYPES = [
  'Consultancy',
  'Feasibility',
  'Supervision',
  'Training',
  'Operations',
  'Design',
  'Construction',
  'Repair',
  'Supply',
  'Software',
  'Other'
] as const;

/** The fit fields on a tender: the score 0-100 against the line of work, and what the check said. */
export interface TenderFitFields {
  fit_score?: number | null;
  fit_reason?: string | null;
  fit_sector?: string | null;
  fit_work_type?: string | null;
  fit_checked_at?: string | null;
  /** 1 while the tender is in the Inbox's Review list. */
  fit_review?: number;
  /** 1 when the check brought it back from the Filtered out list. */
  fit_rescued?: number;
}

/** Why the check is not running; `ok` when it is. */
export type FitEngineState = 'ok' | 'off' | 'not_connected';

/** What the last run that did something reported. */
export interface FitRunSummary {
  at: string;
  checked: number;
  movedToReview: number;
  broughtBack: number;
  error: string | null;
}

/** `GET /api/storage` -> `ai_fit`: the Settings card. */
export interface TenderFitStatus {
  state: FitEngineState;
  model: string;
  /** The AI in plain words, e.g. "Claude Haiku (backup: DeepSeek Flash)". */
  engineLabel: string;
  /** True when the check may run now (DeepSeek calls wait for its off-peak hours; other AIs run any time). */
  runsNow: boolean;
  profile: string;
  monthSpendUsd: number;
  /** Open tenders and filtered-out listings still waiting for a score. */
  pending: number;
  reviewCount: number;
  offPeakNow: boolean;
  /** When the next off-peak period starts (PKT); null while it is off-peak. */
  nextOffPeakLabel: string | null;
  lastRun: FitRunSummary | null;
}

/** `GET /api/ai/fit/suggestion`: the weekly edit the AI drafted for the line-of-work text, not yet applied. */
export interface FitProfileSuggestion {
  text: string;
  reasons: string[];
  created_at: string;
  /** How many of the operator's disagreements the AI was shown. */
  based_on_decision_count: number;
}

/** True for a tender shown in the Inbox's Review list:scored low (or only a possible fit) and not yet decided. */
export function isReviewTender(t: { pipeline_status?: string | null; fit_review?: number | null }): boolean {
  return t.pipeline_status === 'New Opportunity' && t.fit_review === 1;
}

export type FitDisagreementKind = 'false_negative' | 'false_positive';
export type FitDisagreementDecision = 'track' | 'watch' | 'keep' | 'pass';

export interface FitDisagreementItem {
  tenderId: string;
  title: string;
  organization: string | null;
  portalName: string | null;
  decision: FitDisagreementDecision;
  decidedAt: string;
  fitScore: number;
  fitReason: string | null;
  fitSector: string | null;
  fitWorkType: string | null;
  /** True when the tender's current fit verdict (low, middle, high) differs from the score at decision time. */
  fitChanged: boolean;
  kind: FitDisagreementKind;
  /** Optional sanitized pass reason recorded on `triage_decisions` when decision === 'pass'. */
  passReason?: string | null;
}

export interface FitDisagreementSectorStat {
  sector: string;
  falseNegatives: number;
  falsePositives: number;
}

export interface FitDisagreementSummary {
  totalEvaluated: number;
  agreed: number;
  agreementRate: number | null;
  falseNegatives: number;
  falsePositives: number;
  topSectors: FitDisagreementSectorStat[];
  items: FitDisagreementItem[];
}
