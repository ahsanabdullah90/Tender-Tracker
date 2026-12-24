import { db } from '../connection.js';
import { currentProfileId } from '../profileContext.js';
import {
  EMPTY_OUTCOME_DETAILS,
  WINNER_MAX_CHARS,
  isBidOutcome,
  type BidOutcome,
  type BidOutcomeDetails,
  type BidOutcomeStatus
} from '../../../shared/bidOutcome.js';

/** Scores and winner recorded with a bid's result (EX-1b), per profile. */

const DETAIL_COLUMNS = Object.keys(EMPTY_OUTCOME_DETAILS) as (keyof BidOutcomeDetails)[];

interface OutcomeRow extends BidOutcomeDetails {
  profile_id: string;
  outcome: string;
  recorded_at: string;
}

function cleanWinner(winner: string | null): string | null {
  const text = winner?.replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, WINNER_MAX_CHARS) : null;
}

/**
 * Records the result of a bid for the active profile, with a copy of its title and client. Without `details` (a move
 * made elsewhere, such as Undo) the saved scores and winner are kept when the result is the same, and cleared when it
 * changed.
 */
export function saveBidOutcome(tenderId: string, outcome: BidOutcomeStatus, details?: BidOutcomeDetails): void {
  const run = { tenderId, profileId: currentProfileId(), outcome };
  if (!details) {
    db.prepare(
      `INSERT INTO bid_outcomes (tender_id, profile_id, outcome, title, organization)
       SELECT id, @profileId, @outcome, title, organization FROM tenders WHERE id = @tenderId
       ON CONFLICT(tender_id, profile_id) DO UPDATE SET
         outcome = excluded.outcome, ${DETAIL_COLUMNS.map(c => `${c} = NULL`).join(', ')},
         title = excluded.title, organization = excluded.organization, recorded_at = CURRENT_TIMESTAMP
       WHERE bid_outcomes.outcome != excluded.outcome`
    ).run(run);
    return;
  }
  db.prepare(
    `INSERT INTO bid_outcomes (tender_id, profile_id, outcome, ${DETAIL_COLUMNS.join(', ')}, title, organization)
     SELECT id, @profileId, @outcome, ${DETAIL_COLUMNS.map(c => `@${c}`).join(', ')}, title, organization
     FROM tenders WHERE id = @tenderId
     ON CONFLICT(tender_id, profile_id) DO UPDATE SET
       outcome = excluded.outcome, ${DETAIL_COLUMNS.map(c => `${c} = excluded.${c}`).join(', ')},
       title = excluded.title, organization = excluded.organization, recorded_at = CURRENT_TIMESTAMP`
  ).run({
    ...run,
    ...details,
    winner: outcome === 'Won' ? null : cleanWinner(details.winner)
  });
}

/** The active profile's result for a tender. The stage decides the outcome; a row left from an undone result is ignored. */
export function getBidOutcome(tenderId: string): BidOutcome {
  const none: BidOutcome = { ...EMPTY_OUTCOME_DETAILS, outcome: null, recorded_at: null };
  const tender = db.prepare('SELECT pipeline_status FROM tenders_ps WHERE id = ?').get(tenderId) as
    { pipeline_status: string } | undefined;
  if (!tender || !isBidOutcome(tender.pipeline_status)) return none;
  const row = db
    .prepare('SELECT * FROM bid_outcomes WHERE tender_id = ? AND profile_id = ?')
    .get(tenderId, currentProfileId()) as OutcomeRow | undefined;
  if (!row || row.outcome !== tender.pipeline_status) return { ...none, outcome: tender.pipeline_status };
  const details = Object.fromEntries(DETAIL_COLUMNS.map(c => [c, row[c]])) as unknown as BidOutcomeDetails;
  return { ...details, outcome: tender.pipeline_status, recorded_at: row.recorded_at };
}

/**
 * Duplicate merge: every profile's result moves to the kept copy when that is the stage the kept copy now has. A
 * result with details already on the kept copy stays. Call it after the profile states were merged.
 */
export function moveBidOutcomes(winnerId: string, duplicateId: string): void {
  const rowsOf = db.prepare('SELECT * FROM bid_outcomes WHERE tender_id = ?');
  const kept = new Map((rowsOf.all(winnerId) as OutcomeRow[]).map(r => [r.profile_id, r]));
  const stageOf = db.prepare('SELECT stage FROM tender_profile_state WHERE tender_id = ? AND profile_id = ?');
  const drop = db.prepare('DELETE FROM bid_outcomes WHERE tender_id = ? AND profile_id = ?');
  const move = db.prepare('UPDATE bid_outcomes SET tender_id = ? WHERE tender_id = ? AND profile_id = ?');
  for (const row of rowsOf.all(duplicateId) as OutcomeRow[]) {
    const state = stageOf.get(winnerId, row.profile_id) as { stage: string } | undefined;
    const own = kept.get(row.profile_id);
    const ownHasDetails =
      own !== undefined && own.outcome === state?.stage && DETAIL_COLUMNS.some(c => own[c] !== null);
    if (state?.stage !== row.outcome || ownHasDetails) {
      drop.run(duplicateId, row.profile_id);
      continue;
    }
    drop.run(winnerId, row.profile_id);
    move.run(winnerId, duplicateId, row.profile_id);
  }
}

/**
 * A tender is about to be deleted: every profile's Won, Lost or Cancelled result stays, with the title and client, and
 * a row left from an undone result goes, because no stage is left to tell the two apart.
 */
export function keepOutcomesOfDeleted(tenderIds: string[]): void {
  const dropStale = db.prepare(
    `DELETE FROM bid_outcomes WHERE tender_id = ? AND NOT EXISTS (
       SELECT 1 FROM tender_profile_state s
       WHERE s.tender_id = bid_outcomes.tender_id AND s.profile_id = bid_outcomes.profile_id
         AND s.stage = bid_outcomes.outcome)`
  );
  const keep = db.prepare(
    `INSERT INTO bid_outcomes (tender_id, profile_id, outcome, title, organization)
     SELECT t.id, s.profile_id, s.stage, t.title, t.organization
     FROM tenders t JOIN tender_profile_state s ON s.tender_id = t.id
     WHERE t.id = ? AND s.stage IN ('Won', 'Lost', 'Cancelled')
     ON CONFLICT(tender_id, profile_id) DO UPDATE SET title = excluded.title, organization = excluded.organization`
  );
  for (const id of tenderIds) {
    dropStale.run(id);
    keep.run(id);
  }
}
