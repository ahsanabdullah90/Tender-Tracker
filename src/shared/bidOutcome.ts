/** The result of a submitted bid (EX-1b): Won, Lost or Cancelled, with optional scores and winner, per profile. */
export const BID_OUTCOMES = ['Won', 'Lost', 'Cancelled'] as const;
export type BidOutcomeStatus = (typeof BID_OUTCOMES)[number];

export const WINNER_MAX_CHARS = 200;
/** What a score is out of unless the client marks out of another total (700, 1,000...). */
export const DEFAULT_SCORE_MAX = 100;
export const SCORE_MAX_LIMIT = 100_000;

/** What the client published about the marking. Every field is optional, because clients publish different parts. */
export interface BidOutcomeDetails {
  technical_score: number | null;
  technical_max: number | null;
  financial_score: number | null;
  financial_max: number | null;
  /** The technical share of the combined score; the financial share is 100 minus it. */
  technical_weight_pct: number | null;
  combined_score: number | null;
  combined_max: number | null;
  /** Who won, when it was not us. */
  winner: string | null;
}

export interface BidOutcome extends BidOutcomeDetails {
  /** Null while the bid has no result yet. */
  outcome: BidOutcomeStatus | null;
  recorded_at: string | null;
}

export const EMPTY_OUTCOME_DETAILS: BidOutcomeDetails = {
  technical_score: null,
  technical_max: null,
  financial_score: null,
  financial_max: null,
  technical_weight_pct: null,
  combined_score: null,
  combined_max: null,
  winner: null
};

export const OUTCOME_SCORES = [
  { label: 'Technical', score: 'technical_score', max: 'technical_max' },
  { label: 'Financial', score: 'financial_score', max: 'financial_max' },
  { label: 'Combined', score: 'combined_score', max: 'combined_max' }
] as const;

export function isBidOutcome(status: string): status is BidOutcomeStatus {
  return (BID_OUTCOMES as readonly string[]).includes(status);
}

/** Fills the gaps with null; a score given without a total is out of 100, so a saved score is never ambiguous. */
export function fillOutcomeDetails(given: {
  [K in keyof BidOutcomeDetails]?: BidOutcomeDetails[K];
}): BidOutcomeDetails {
  const details = { ...EMPTY_OUTCOME_DETAILS };
  for (const { score, max } of OUTCOME_SCORES) {
    details[score] = given[score] ?? null;
    details[max] = given[max] ?? (details[score] === null ? null : DEFAULT_SCORE_MAX);
  }
  details.technical_weight_pct = given.technical_weight_pct ?? null;
  details.winner = given.winner ?? null;
  return details;
}

function within(value: number | null, min: number, max: number): boolean {
  return value === null || (Number.isFinite(value) && value >= min && value <= max);
}

/** What is wrong with the numbers, in words for the operator, or null when they are fine. */
export function outcomeDetailsProblem(details: BidOutcomeDetails): string | null {
  for (const { label, score, max } of OUTCOME_SCORES) {
    if (!within(details[max], 1, SCORE_MAX_LIMIT)) return `${label}: enter what the score is out of, such as 100.`;
    if (!within(details[score], 0, details[max] ?? DEFAULT_SCORE_MAX)) {
      return `${label}: enter a score between 0 and ${details[max] ?? DEFAULT_SCORE_MAX}.`;
    }
  }
  return within(details.technical_weight_pct, 0, 100) ? null : 'The technical weight must be between 0 and 100.';
}
