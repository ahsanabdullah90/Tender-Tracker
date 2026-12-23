import { db, generateRecordId, safeJsonParse } from '../connection.js';
import { currentProfileId } from '../profileContext.js';
import type {
  MarkingCriterionResult,
  MarkingReview,
  MarkingReviewHistoryItem
} from '../../../shared/markingReviewTypes.js';

/** Saved marking-scheme reviews of a tender's draft proposal (S2), per profile. */

interface ReviewRow {
  id: string;
  tender_id: string;
  profile_id: string;
  draft_signature: string;
  draft_label: string;
  criteria_fingerprint: string;
  model: string;
  total_score: number;
  total_max: number;
  truncated: number;
  results_json: string;
  created_at: string;
}

/** A review with the two keys that say which input it was made from. */
export interface StoredMarkingReview extends MarkingReview {
  draft_signature: string;
  criteria_fingerprint: string;
}

/** How many reviews of one tender are kept per profile; older ones are dropped. */
const KEEP_REVIEWS = 20;

function mapRow(row: ReviewRow): StoredMarkingReview {
  return {
    id: row.id,
    tender_id: row.tender_id,
    draft_label: row.draft_label,
    model: row.model,
    total_score: row.total_score,
    total_max: row.total_max,
    truncated: row.truncated === 1,
    created_at: row.created_at,
    results: safeJsonParse<MarkingCriterionResult[]>(row.results_json, []),
    draft_signature: row.draft_signature,
    criteria_fingerprint: row.criteria_fingerprint
  };
}

export function insertMarkingReview(
  input: Omit<StoredMarkingReview, 'id' | 'created_at'>,
  profileId = currentProfileId()
): StoredMarkingReview {
  const id = generateRecordId('mrev');
  db.transaction(() => {
    db.prepare(
      `INSERT INTO proposal_marking_reviews
         (id, tender_id, profile_id, draft_signature, draft_label, criteria_fingerprint, model, total_score, total_max,
          truncated, results_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      input.tender_id,
      profileId,
      input.draft_signature,
      input.draft_label,
      input.criteria_fingerprint,
      input.model,
      input.total_score,
      input.total_max,
      input.truncated ? 1 : 0,
      JSON.stringify(input.results)
    );
    db.prepare(
      `DELETE FROM proposal_marking_reviews WHERE tender_id = ? AND profile_id = ? AND id NOT IN (
         SELECT id FROM proposal_marking_reviews WHERE tender_id = ? AND profile_id = ?
         ORDER BY created_at DESC, rowid DESC LIMIT ${KEEP_REVIEWS})`
    ).run(input.tender_id, profileId, input.tender_id, profileId);
  })();
  return getLatestMarkingReview(input.tender_id, profileId) as StoredMarkingReview;
}

export function getLatestMarkingReview(tenderId: string, profileId = currentProfileId()): StoredMarkingReview | null {
  const row = db
    .prepare(
      `SELECT * FROM proposal_marking_reviews WHERE tender_id = ? AND profile_id = ?
       ORDER BY created_at DESC, rowid DESC LIMIT 1`
    )
    .get(tenderId, profileId) as ReviewRow | undefined;
  return row ? mapRow(row) : null;
}

/** Earlier reviews of the tender for the profile, newest first, without the newest one. */
export function listMarkingReviewHistory(tenderId: string, profileId = currentProfileId()): MarkingReviewHistoryItem[] {
  return db
    .prepare(
      `SELECT id, created_at, draft_label, total_score, total_max FROM proposal_marking_reviews
       WHERE tender_id = ? AND profile_id = ? ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET 1`
    )
    .all(tenderId, profileId) as MarkingReviewHistoryItem[];
}
