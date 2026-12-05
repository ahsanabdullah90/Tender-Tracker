import type { ShortlistSource } from '../../../shared/shortlistTypes.js';
import type { ShortlistTrainingSample } from '../../domain/personalShortlister.js';
import { db } from '../connection.js';
import type { CountRow } from '../rowTypes.js';
import { ACTIVE_UNEXPIRED_SQL, NOT_STAGING_SQL } from './tenderLifecycleRepo.js';

export interface InboxShortlistCandidateRow {
  id: string;
  title: string;
  organization: string | null;
  description: string | null;
  portal_name: string;
  estimated_value: string | null;
  closing_date: string | null;
  domain_tracks: string;
  matched_keywords: string;
  match_score: number;
  embedding: Buffer | null;
  shortlist_score: number | null;
}

export interface TenderShortlistUpdate {
  id: string;
  score: number;
  reason: string;
  source: ShortlistSource;
}

/**
 * Fetches historical Tracked/Won/Bookmarked and Passed tenders for personal shortlisting.
 */
export function getShortlistTrainingSamples(limit: number = 400): ShortlistTrainingSample[] {
  return db
    .prepare(
      `
    SELECT id, title, organization, description, pipeline_status, is_bookmarked, embedding
    FROM tenders
    WHERE ${NOT_STAGING_SQL}
      AND (
        pipeline_status IN ('Won', 'Submitted', 'Preparing Bid', 'Under Review', 'Passed')
        OR is_bookmarked = 1
      )
    ORDER BY
      CASE pipeline_status
        WHEN 'Won' THEN 1
        WHEN 'Submitted' THEN 2
        WHEN 'Preparing Bid' THEN 3
        WHEN 'Under Review' THEN 4
        ELSE 5
      END,
      updated_at DESC
    LIMIT ?
  `
    )
    .all(limit) as ShortlistTrainingSample[];
}

/**
 * Returns active open Inbox tenders eligible for shortlisting, soonest/highest-match first.
 */
export function getInboxTendersForShortlist(
  opts: {
    limit?: number;
    onlyUnscored?: boolean;
  } = {}
): InboxShortlistCandidateRow[] {
  const limit = Math.max(1, Math.min(200, Math.round(opts.limit ?? 60)));
  const unscoredClause = opts.onlyUnscored ? 'AND shortlist_score IS NULL' : '';
  return db
    .prepare(
      `
    SELECT id, title, organization, description, portal_name, estimated_value, closing_date,
           domain_tracks, matched_keywords, match_score, embedding, shortlist_score
    FROM tenders
    WHERE ${NOT_STAGING_SQL}
      AND ${ACTIVE_UNEXPIRED_SQL}
      AND pipeline_status IN ('New Opportunity', 'Watching')
      ${unscoredClause}
    ORDER BY
      CASE WHEN shortlist_score IS NULL THEN 0 ELSE 1 END,
      match_score DESC,
      CASE WHEN closing_date IS NULL THEN 1 ELSE 0 END,
      closing_date ASC
    LIMIT ?
  `
    )
    .all(limit) as InboxShortlistCandidateRow[];
}

/**
 * Persists shortlist scores and rationales transactionally without disturbing `updated_at`.
 */
export function updateTenderShortlistScores(updates: TenderShortlistUpdate[]): number {
  if (updates.length === 0) return 0;
  const stmt = db.prepare(`
    UPDATE tenders
    SET shortlist_score = ?,
        shortlist_reason = ?,
        shortlist_source = ?,
        shortlist_updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `);
  const tx = db.transaction((rows: TenderShortlistUpdate[]) => {
    let changed = 0;
    for (const row of rows) {
      const clampedScore = Math.max(0, Math.min(100, Math.round(row.score)));
      const cleanReason = row.reason.trim().slice(0, 320);
      changed += stmt.run(clampedScore, cleanReason, row.source, row.id).changes;
    }
    return changed;
  });
  return tx(updates);
}

/**
 * Counts Inbox tenders and personal training examples for the shortlist status endpoint.
 */
export function getShortlistSummaryStats(): {
  positiveCount: number;
  negativeCount: number;
  inboxTotalCount: number;
  inboxScoredCount: number;
} {
  const positiveCount = (
    db
      .prepare(
        `
      SELECT COUNT(*) AS c FROM tenders
      WHERE ${NOT_STAGING_SQL}
        AND (pipeline_status IN ('Won', 'Submitted', 'Preparing Bid', 'Under Review') OR is_bookmarked = 1)
    `
      )
      .get() as CountRow
  ).c;

  const negativeCount = (
    db
      .prepare(
        `
      SELECT COUNT(*) AS c FROM tenders
      WHERE ${NOT_STAGING_SQL}
        AND pipeline_status = 'Passed'
        AND is_bookmarked != 1
    `
      )
      .get() as CountRow
  ).c;

  const inboxTotalCount = (
    db
      .prepare(
        `
      SELECT COUNT(*) AS c FROM tenders
      WHERE ${NOT_STAGING_SQL}
        AND ${ACTIVE_UNEXPIRED_SQL}
        AND pipeline_status IN ('New Opportunity', 'Watching')
    `
      )
      .get() as CountRow
  ).c;

  const inboxScoredCount = (
    db
      .prepare(
        `
      SELECT COUNT(*) AS c FROM tenders
      WHERE ${NOT_STAGING_SQL}
        AND ${ACTIVE_UNEXPIRED_SQL}
        AND pipeline_status IN ('New Opportunity', 'Watching')
        AND shortlist_score IS NOT NULL
    `
      )
      .get() as CountRow
  ).c;

  return { positiveCount, negativeCount, inboxTotalCount, inboxScoredCount };
}
