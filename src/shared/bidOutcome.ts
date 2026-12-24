/** The result of a submitted bid (EX-1b): Won, Lost or Cancelled, with an optional score and winner, per profile. */
export const BID_OUTCOMES = ['Won', 'Lost', 'Cancelled'] as const;
export type BidOutcomeStatus = (typeof BID_OUTCOMES)[number];

export const WINNER_MAX_CHARS = 200;

export interface BidOutcomeDetails {
  /** Our score out of 100, when the buyer published it. */
  score: number | null;
  /** Who won, when it was not us. */
  winner: string | null;
}

export interface BidOutcome extends BidOutcomeDetails {
  /** Null while the bid has no result yet. */
  outcome: BidOutcomeStatus | null;
  recorded_at: string | null;
}

export function isBidOutcome(status: string): status is BidOutcomeStatus {
  return (BID_OUTCOMES as readonly string[]).includes(status);
}
