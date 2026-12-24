import { db } from '../connection.js';
import { currentProfileId } from '../profileContext.js';
import {
  WINNER_MAX_CHARS,
  isBidOutcome,
  type BidOutcome,
  type BidOutcomeDetails,
  type BidOutcomeStatus
} from '../../../shared/bidOutcome.js';

/** Score and winner recorded with a bid's result (EX-1b), per profile. */

interface OutcomeRow {
  outcome: string;
  score: number | null;
  winner: string | null;
  recorded_at: string;
}

function cleanWinner(winner: string | null): string | null {
  const text = winner?.replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, WINNER_MAX_CHARS) : null;
}

/**
 * Records the result of a bid for the active profile. Without `details` (a move made elsewhere, such as Undo) the
 * saved score and winner are kept when the result is the same, and cleared when it changed.
 */
export function saveBidOutcome(tenderId: string, outcome: BidOutcomeStatus, details?: BidOutcomeDetails): void {
  const run = { tenderId, profileId: currentProfileId(), outcome };
  if (!details) {
    db.prepare(
      `INSERT INTO bid_outcomes (tender_id, profile_id, outcome) VALUES (@tenderId, @profileId, @outcome)
       ON CONFLICT(tender_id, profile_id) DO UPDATE SET
         outcome = excluded.outcome, score = NULL, winner = NULL, recorded_at = CURRENT_TIMESTAMP
       WHERE bid_outcomes.outcome != excluded.outcome`
    ).run(run);
    return;
  }
  db.prepare(
    `INSERT INTO bid_outcomes (tender_id, profile_id, outcome, score, winner)
     VALUES (@tenderId, @profileId, @outcome, @score, @winner)
     ON CONFLICT(tender_id, profile_id) DO UPDATE SET
       outcome = excluded.outcome, score = excluded.score, winner = excluded.winner, recorded_at = CURRENT_TIMESTAMP`
  ).run({ ...run, score: details.score, winner: outcome === 'Won' ? null : cleanWinner(details.winner) });
}

/** The active profile's result for a tender. The stage decides the outcome; a row left from an undone result is ignored. */
export function getBidOutcome(tenderId: string): BidOutcome {
  const none: BidOutcome = { outcome: null, score: null, winner: null, recorded_at: null };
  const tender = db.prepare('SELECT pipeline_status FROM tenders_ps WHERE id = ?').get(tenderId) as
    { pipeline_status: string } | undefined;
  if (!tender || !isBidOutcome(tender.pipeline_status)) return none;
  const row = db
    .prepare('SELECT outcome, score, winner, recorded_at FROM bid_outcomes WHERE tender_id = ? AND profile_id = ?')
    .get(tenderId, currentProfileId()) as OutcomeRow | undefined;
  if (!row || row.outcome !== tender.pipeline_status) return { ...none, outcome: tender.pipeline_status };
  return { outcome: tender.pipeline_status, score: row.score, winner: row.winner, recorded_at: row.recorded_at };
}
