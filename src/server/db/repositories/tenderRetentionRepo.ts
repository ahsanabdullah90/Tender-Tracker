import { db, generateRecordId } from '../connection.js';
import { LONG_PAST_REVIEW_FLAG_SQL, WANTED_BY_OTHER_PROFILE_SQL } from '../../domain/tenderRemoval.js';
import { IN_ACTIVE_PROFILE_SQL } from '../../domain/profileMatching.js';
import { lastPassedAtSql, passedInEveryProfileSql } from './profileStateRepo.js';

// The visibility and age SQL fragments and the retention sweeps' selectors, split out of tenderLifecycleRepo.ts (GOV-10).

/**
 * Rows in 'staging' are mid-ingest (documents still being checked) and must not be visible as
 * opportunities: excluded from listing, portal summary, KPIs and retention sweeps. They remain
 * visible to duplicate detection and suppression checks, which query `tenders` directly. It also keeps only the tenders
 * the active profile has a state row for (P-2b).
 */
export const NOT_STAGING_SQL = `(COALESCE(ingestion_status, 'ready') NOT IN ('staging', 'awaiting_scope') AND ${IN_ACTIVE_PROFILE_SQL})`;

/** Excludes the Inbox's Review list (low AI fit, not yet decided) from Inbox counts and alerts. */
export const NOT_FIT_REVIEW_SQL = "NOT (COALESCE(fit_review, 0) = 1 AND pipeline_status = 'New Opportunity')";

/**
 * 'awaiting_scope': the listing matched no track, so the tender is hidden until the worker has
 * read its documents and either releases it (a track matched) or removes it (docs/15 F2).
 */
export type IngestionStatus = 'staging' | 'ready' | 'awaiting_scope';

/**
 * Undated tenders are aged for this many days, in ingest (B6b), retention and the Inbox alike, so
 * the three never disagree (docs/16 A2).
 */
export const UNDATED_MAX_AGE_DAYS = 90;
const TENDER_SERVICES_UNDATED_MAX_AGE_DAYS = 21;

/** Pipeline stages after triage; a tender that reached any of them is history worth keeping. */
export const PIPELINE_STAGES_SQL =
  "'Under Review', 'Planned', 'Preparing Bid', 'Submitted', 'Won', 'Lost', 'Cancelled'";

/**
 * The date an undated tender is aged from: its publish date when the portal stated one, otherwise
 * when we first saw it. A publish date inferred from an upload folder is only an upper bound and
 * is never used for ageing (docs/16 A2).
 */
const UNDATED_AGE_ANCHOR_SQL =
  "CASE WHEN publish_date IS NULL OR COALESCE(publish_date_source, 'listing') = 'upload_folder' THEN created_at ELSE publish_date END";

export const ACTIVE_UNEXPIRED_SQL = `((closing_date IS NULL AND ((${UNDATED_AGE_ANCHOR_SQL}) IS NULL OR julianday('now') - julianday(${UNDATED_AGE_ANCHOR_SQL}) <= CASE WHEN portal_id = 'tender_services' THEN ${TENDER_SERVICES_UNDATED_MAX_AGE_DAYS} ELSE ${UNDATED_MAX_AGE_DAYS} END)) OR julianday(closing_date) >= julianday('now') OR is_bookmarked = 1 OR COALESCE(needs_review, 0) = 1)`;

/**
 * Retention queries for automated lifecycle daemon
 */
export function getPassedTendersPendingSlim(olderThanMinutes: number = 2, limit: number = 200): string[] {
  const rows = db
    .prepare(
      `
    SELECT id FROM tenders
    WHERE ${passedInEveryProfileSql('tenders')}
      AND slimmed_at IS NULL
      AND ${lastPassedAtSql('tenders')} IS NOT NULL
      AND julianday('now') >= julianday(${lastPassedAtSql('tenders')}, '+' || ? || ' minutes')
    ORDER BY ${lastPassedAtSql('tenders')} ASC
    LIMIT ?
  `
    )
    .all(olderThanMinutes, limit) as { id: string }[];
  return rows.map(r => r.id);
}

/**
 * Unbookmarked tenders in one stage whose deadline passed more than `graceDays` ago. Tenders flagged
 * for operator review (e.g. a corrigendum moved the deadline earlier) stay until the operator
 * confirms or passes them; `includeLongPastFlagged` lets the Inbox sweep take long-past flagged rows
 * anyway. Undated rows age from the stated publish date, else first-seen time (never from an
 * upload-folder guess), with the same limit as ingest and the Inbox (docs/16 A2).
 */
function getExpiredTenderIdsInStage(
  status: 'New Opportunity' | 'Watching',
  graceDays: number,
  limit: number,
  includeLongPastFlagged: boolean
): string[] {
  const expiredSql = `(COALESCE(needs_review, 0) = 0
      AND (
        (closing_date IS NOT NULL AND julianday(closing_date) <= julianday('now', '-' || ? || ' days'))
        OR
        (closing_date IS NULL AND (${UNDATED_AGE_ANCHOR_SQL}) IS NOT NULL
          AND julianday(${UNDATED_AGE_ANCHOR_SQL}) <= julianday('now', '-' || CASE WHEN portal_id = 'tender_services' THEN ? ELSE ? END || ' days'))
      ))`;
  const rows = db
    .prepare(
      `
    SELECT id FROM tenders_ps AS tenders
    WHERE pipeline_status = ?
      AND is_bookmarked = 0
      AND ${NOT_STAGING_SQL}
      AND NOT (${WANTED_BY_OTHER_PROFILE_SQL})
      AND (${expiredSql}${includeLongPastFlagged ? ` OR ${LONG_PAST_REVIEW_FLAG_SQL}` : ''})
    ORDER BY closing_date ASC
    LIMIT ?
  `
    )
    .all(status, graceDays, TENDER_SERVICES_UNDATED_MAX_AGE_DAYS, UNDATED_MAX_AGE_DAYS, limit) as { id: string }[];
  return rows.map(r => r.id);
}

export function getExpiredUnreviewedTenderIds(graceDays: number = 2, limit: number = 200): string[] {
  return getExpiredTenderIdsInStage('New Opportunity', graceDays, limit, true);
}

export function getExpiredWatchingTenderIds(graceDays: number = 7, limit: number = 200): string[] {
  return getExpiredTenderIdsInStage('Watching', graceDays, limit, false);
}

export function retireExpiredWatchingTenders(ids: string[]): { retiredCount: number } {
  if (ids.length === 0) return { retiredCount: 0 };
  let retiredCount = 0;
  const tx = db.transaction(() => {
    const updateStmt = db.prepare(`
      UPDATE tenders_ps
      SET pipeline_status = 'Passed',
          status_notes = CASE WHEN status_notes IS NULL OR status_notes = '' THEN 'No extension issued' ELSE status_notes || ' (No extension issued)' END,
          passed_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `);
    const auditStmt = db.prepare(`
      INSERT INTO pipeline_audit_logs (id, tender_id, previous_status, new_status, notes)
      VALUES (?, ?, 'Watching', 'Passed', 'No extension issued')
    `);
    const exists = db.prepare('SELECT 1 FROM tenders WHERE id = ?');
    for (const id of ids) {
      if (!exists.get(id)) continue; // a view update reports no changed rows
      updateStmt.run(id);
      retiredCount += 1;
      auditStmt.run(generateRecordId('log'), id);
    }
  });
  tx();
  return { retiredCount };
}

export function getAgedOutPassedTenderIds(retentionDays: number = 10, limit: number = 200): string[] {
  const rows = db
    .prepare(
      `
    SELECT id FROM tenders
    WHERE ${passedInEveryProfileSql('tenders')}
      AND slimmed_at IS NOT NULL
      -- Tenders that were ever in the Pipeline are kept as history with their notes (docs/16 B2).
      AND NOT EXISTS (
        SELECT 1 FROM pipeline_audit_logs l
        WHERE l.tender_id = tenders.id AND l.new_status IN (${PIPELINE_STAGES_SQL})
      )
      AND julianday('now') >= julianday(COALESCE(closing_date, ${lastPassedAtSql('tenders')}, slimmed_at), '+' || ? || ' days')
    ORDER BY COALESCE(closing_date, ${lastPassedAtSql('tenders')}, slimmed_at) ASC
    LIMIT ?
  `
    )
    .all(retentionDays, limit) as { id: string }[];
  return rows.map(r => r.id);
}

/** Total count of tenders currently held awaiting document scope analysis (Phase 4 / docs/15 F2). */
export function countAwaitingScopeTenders(): number {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM tenders WHERE ingestion_status = 'awaiting_scope'`).get() as {
    n: number;
  };
  return row ? row.n : 0;
}

/** Tenders held for their documents longer than `olderThanDays` (their documents never arrived). */
export function getStaleAwaitingScopeTenderIds(olderThanDays: number = 3, limit: number = 200): string[] {
  return (
    db
      .prepare(
        `
    SELECT id FROM tenders
    WHERE ingestion_status = 'awaiting_scope'
      AND julianday(COALESCE(updated_at, created_at)) <= julianday('now', '-' || ? || ' days')
      AND NOT EXISTS (
        SELECT 1 FROM document_ingest_jobs j
        WHERE j.tender_id = tenders.id AND j.status = 'pending' AND j.attempts = 0
      )
    LIMIT ?
  `
      )
      .all(olderThanDays, limit) as { id: string }[]
  ).map(r => r.id);
}
