import path from 'path';
import { db, generateRecordId, safeJsonParse, DOSSIERS_DIR, PROPOSALS_DIR } from '../connection.js';
import { purgeTenderDirsOnDisk } from '../../domain/fileUtils.js';
import {
  appendRemovalLog,
  KEEP_VISIBLE_IN_ANY_PROFILE_SQL,
  LONG_PAST_REVIEW_FLAG_SQL,
  RemovedTenderRow,
  WANTED_BY_OTHER_PROFILE_SQL
} from '../../domain/tenderRemoval.js';
import { IN_ACTIVE_PROFILE_SQL } from '../../domain/profileMatching.js';
import type { TenderExclusionReason } from '../../domain/tenderExclusions.js';
import { recordFilteredTender, removeFilteredTender } from './filteredTendersRepo.js';
import { recordTenderSuppression } from './tenderSuppressionRepo.js';
import { lastPassedAtSql, passedInEveryProfileSql } from './profileStateRepo.js';

// The suppression list (deleted_tenders) lives in tenderSuppressionRepo.ts.
export * from './tenderSuppressionRepo.js';

/** The listing columns of a removed tender that the removal log and the Filtered out list keep. */
interface RemovedTenderDetailRow extends RemovedTenderRow {
  canonical_id: string | null;
  reference_no: string | null;
  portal_id: string;
  direct_url: string | null;
  description: string | null;
  publish_date: string | null;
  estimated_value: string | null;
  location: string | null;
  attachment_urls: string | null;
  pipeline_status: string | null;
  cached_dossiers: string | null;
}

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
const PIPELINE_STAGES_SQL = "'Under Review', 'Planned', 'Preparing Bid', 'Submitted', 'Won', 'Lost', 'Cancelled'";
// Protected when ANY profile has the tender in a bid or outcome stage (PR-2: the full test applies to each state row).
const PROTECTED_STAGE_SQL =
  "EXISTS (SELECT 1 FROM tender_profile_state s WHERE s.tender_id = tenders.id AND s.stage IN ('Submitted', 'Won', 'Lost', 'Cancelled'))";
const EVER_SUBMITTED_OR_WON_SQL =
  "(EXISTS (SELECT 1 FROM tender_profile_state s WHERE s.tender_id = tenders.id AND s.stage IN ('Submitted', 'Won')) OR EXISTS (SELECT 1 FROM pipeline_audit_logs l WHERE l.tender_id = tenders.id AND l.new_status IN ('Submitted', 'Won')) OR EXISTS (SELECT 1 FROM proposal_snapshots s WHERE s.tender_id = tenders.id))";

/**
 * The date an undated tender is aged from: its publish date when the portal stated one, otherwise
 * when we first saw it. A publish date inferred from an upload folder is only an upper bound and
 * is never used for ageing (docs/16 A2).
 */
const UNDATED_AGE_ANCHOR_SQL =
  "CASE WHEN publish_date IS NULL OR COALESCE(publish_date_source, 'listing') = 'upload_folder' THEN created_at ELSE publish_date END";

export const ACTIVE_UNEXPIRED_SQL = `((closing_date IS NULL AND ((${UNDATED_AGE_ANCHOR_SQL}) IS NULL OR julianday('now') - julianday(${UNDATED_AGE_ANCHOR_SQL}) <= CASE WHEN portal_id = 'tender_services' THEN ${TENDER_SERVICES_UNDATED_MAX_AGE_DAYS} ELSE ${UNDATED_MAX_AGE_DAYS} END)) OR julianday(closing_date) >= julianday('now') OR is_bookmarked = 1 OR COALESCE(needs_review, 0) = 1)`;

/**
 * Crash recovery: a tender left in 'staging' longer than `olderThanMinutes` (e.g. the process
 * died mid-ingest) is released to 'ready' so it is neither invisible nor exempt from retention.
 */
export function releaseStaleStagingTenders(olderThanMinutes: number = 60): number {
  return db
    .prepare(
      `
    UPDATE tenders SET ingestion_status = 'ready'
    WHERE ingestion_status = 'staging'
      AND julianday(COALESCE(updated_at, created_at)) <= julianday('now', '-' || ? || ' minutes')
  `
    )
    .run(olderThanMinutes).changes;
}

/**
 * Controlled deletion of tenders and their physical dossier files. Every removed tender is written
 * with its title to the removal log (domain/tenderRemoval.ts). For 'no-track-match' an engaged tender
 * or AI-rescued tender (KEEP_VISIBLE_IN_ANY_PROFILE_SQL, MATCH-6/10) is not deleted: it is made visible ('ready') and returned in `keptIds`.
 * Every other 'no-track-match' removal is kept on the Filtered out list with `filteredReason` (MATCH-7).
 */
export function deleteTenders(
  tenderIds: string[],
  reason: 'user' | 'auto-expired' | 'passed-aged-out' | 'no-track-match' = 'user',
  options: {
    filteredReason?: 'documents_no_match' | 'documents_unread' | TenderExclusionReason;
    userNote?: string;
    /** The caller already left out engaged tenders by its own rule (the MATCH-12 exclusion sweep). */
    skipEngagedCheck?: boolean;
  } = {}
): { deletedCount: number; purgedFiles: string[]; keptIds: string[] } {
  if (!tenderIds || tenderIds.length === 0) {
    return { deletedCount: 0, purgedFiles: [], keptIds: [] };
  }

  let deletedCount = 0;
  const keptIds: string[] = [];
  const removed: RemovedTenderRow[] = [];
  const CHUNK_SIZE = 200;
  const deleteTx = db.transaction(() => {
    for (let i = 0; i < tenderIds.length; i += CHUNK_SIZE) {
      let chunk = tenderIds.slice(i, i + CHUNK_SIZE);
      if (reason !== 'user') {
        const protectedRows = db
          .prepare(
            `SELECT id FROM tenders WHERE id IN (${chunk.map(() => '?').join(',')})
             AND (${PROTECTED_STAGE_SQL} OR EXISTS (SELECT 1 FROM proposal_snapshots s WHERE s.tender_id = tenders.id)
               ${reason === 'auto-expired' ? `OR ${WANTED_BY_OTHER_PROFILE_SQL}` : ''})`
          )
          .all(...chunk) as { id: string }[];
        if (protectedRows.length > 0) {
          const keep = new Set(protectedRows.map(r => r.id));
          keptIds.push(...keep);
          chunk = chunk.filter(id => !keep.has(id));
          if (chunk.length === 0) continue;
        }
      }
      if (reason === 'no-track-match' && !options.skipEngagedCheck) {
        const engaged = db
          .prepare(
            `SELECT id FROM tenders WHERE id IN (${chunk.map(() => '?').join(',')}) AND ${KEEP_VISIBLE_IN_ANY_PROFILE_SQL}`
          )
          .all(...chunk) as { id: string }[];
        if (engaged.length > 0) {
          const keep = new Set(engaged.map(r => r.id));
          const release = db.prepare(
            `UPDATE tenders SET ingestion_status = 'ready', updated_at = CURRENT_TIMESTAMP
             WHERE id = ? AND ingestion_status = 'awaiting_scope'`
          );
          for (const id of keep) {
            release.run(id);
            removeFilteredTender(id);
          }
          keptIds.push(...keep);
          chunk = chunk.filter(id => !keep.has(id));
          if (chunk.length === 0) continue;
        }
      }
      const placeholders = chunk.map(() => '?').join(',');
      const rows = db
        .prepare(
          `SELECT id, canonical_id, reference_no, title, organization, portal_id, portal_name, direct_url, description,
                  publish_date, closing_date, estimated_value, location, attachment_urls, pipeline_status, cached_dossiers
           FROM tenders_ps AS tenders WHERE id IN (${placeholders})`
        )
        .all(...chunk) as RemovedTenderDetailRow[];
      for (const t of rows) {
        removed.push({
          ...t,
          doc_count: safeJsonParse<unknown[]>(t.cached_dossiers, []).length,
          ...(options.userNote?.trim() ? { delete_reason: options.userNote.trim() } : {})
        });
        if (reason !== 'passed-aged-out') {
          recordTenderSuppression(t.id, t.canonical_id || t.id, t.closing_date, reason);
        }
        if (reason === 'no-track-match') {
          recordFilteredTender({
            ...t,
            title: t.title || '(untitled)',
            attachment_urls: safeJsonParse<string[]>(t.attachment_urls, []),
            reason: options.filteredReason ?? 'documents_no_match'
          });
        } else {
          // Deleted by the operator or expired: it is no longer "filtered out by keywords".
          removeFilteredTender(t.id);
        }
      }
      deletedCount += db.prepare(`DELETE FROM tenders WHERE id IN (${placeholders})`).run(...chunk).changes;
    }
  });

  deleteTx();
  appendRemovalLog(removed, reason);

  const kept = new Set(keptIds);
  const { purged } = purgeTenderDirectories(kept.size ? tenderIds.filter(id => !kept.has(id)) : tenderIds);
  return { deletedCount, purgedFiles: purged, keptIds };
}

/**
 * Slims Passed tenders: removes files, notes, description, keywords, while retaining slim record for dedup
 */
export function slimPassedTenders(tenderIds: string[]): { slimmedCount: number; purgedFiles: string[] } {
  if (!tenderIds || tenderIds.length === 0) {
    return { slimmedCount: 0, purgedFiles: [] };
  }

  const placeholders = tenderIds.map(() => '?').join(',');
  // Submitted/Won bids and tenders with frozen submission snapshots never lose their files or drafts.
  const protectedIds = new Set(
    (
      db
        .prepare(`SELECT id FROM tenders WHERE id IN (${placeholders}) AND ${EVER_SUBMITTED_OR_WON_SQL}`)
        .all(...tenderIds) as { id: string }[]
    ).map(r => r.id)
  );
  const purgeableIds = tenderIds.filter(id => !protectedIds.has(id));
  const fromPipeline = new Set(
    purgeableIds.length > 0
      ? (
          db
            .prepare(
              `
      SELECT DISTINCT tender_id FROM pipeline_audit_logs
      WHERE tender_id IN (${purgeableIds.map(() => '?').join(',')}) AND new_status IN (${PIPELINE_STAGES_SQL})
    `
            )
            .all(...purgeableIds) as { tender_id: string }[]
        ).map(r => r.tender_id)
      : []
  );
  const inboxOnly = purgeableIds.filter(id => !fromPipeline.has(id));
  const pipelineIds = purgeableIds.filter(id => fromPipeline.has(id));

  // Operator notes are never erased. A tender passed straight from the Inbox keeps a minimal slim
  // record (for dedup and undo); one that was in pre-submission Pipeline keeps its notes,
  // description, history and corrigenda, and drops files/extracted text; Submitted/Won bids keep everything.
  const slimTx = db.transaction(() => {
    if (protectedIds.size > 0) {
      const protectedList = Array.from(protectedIds);
      const ph = protectedList.map(() => '?').join(',');
      db.prepare(
        `UPDATE tenders SET slimmed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id IN (${ph})`
      ).run(...protectedList);
    }
    if (inboxOnly.length) {
      const ph = inboxOnly.map(() => '?').join(',');
      for (const tbl of [
        'corrigendum_logs',
        'document_ingest_jobs',
        'rfp_forms',
        'proposal_drafts',
        'proposal_snapshots',
        'tender_chat_messages',
        'tender_chat_chunks',
        'tender_chat_corpus'
      ]) {
        db.prepare(`DELETE FROM ${tbl} WHERE tender_id IN (${ph})`).run(...inboxOnly);
      }
      db.prepare(
        `
        UPDATE tenders_ps
        SET cached_dossiers = '[]',
            description = '',
            extracted_text = '',
            matched_keywords = '[]',
            estimated_value = NULL,
            location = NULL,
            bid_brief = NULL,
            gap_report = NULL,
            eligibility_report = NULL,
            embedding = NULL,
            attachment_urls = '[]',
            secondary_sources = '[]',
            fit_reason = NULL,
            slimmed_at = CURRENT_TIMESTAMP,
            updated_at = CURRENT_TIMESTAMP
        WHERE id IN (${ph})
      `
      ).run(...inboxOnly);
    }
    if (pipelineIds.length) {
      const ph = pipelineIds.map(() => '?').join(',');
      db.prepare(`DELETE FROM document_ingest_jobs WHERE tender_id IN (${ph})`).run(...pipelineIds);
      // The chat corpus is built from the files being dropped; saved questions stay.
      for (const tbl of ['tender_chat_chunks', 'tender_chat_corpus']) {
        db.prepare(`DELETE FROM ${tbl} WHERE tender_id IN (${ph})`).run(...pipelineIds);
      }
      db.prepare(
        `
        UPDATE tenders
        SET cached_dossiers = '[]', extracted_text = '', embedding = NULL,
            slimmed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE id IN (${ph})
      `
      ).run(...pipelineIds);
    }
  });

  slimTx();

  const { purged } = purgeTenderDirectories(purgeableIds);
  return { slimmedCount: tenderIds.length, purgedFiles: purged };
}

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

export interface PendingFilePurgeRow {
  id: string;
  folder_path: string;
  attempts: number;
}

export function enqueuePendingFilePurge(id: string, folderPath: string, errorMessage: string): void {
  db.prepare(
    `
    INSERT INTO pending_file_purges (id, folder_path, attempts, last_error)
    VALUES (?, ?, 1, ?)
    ON CONFLICT(id) DO UPDATE SET attempts = attempts + 1, last_error = excluded.last_error
  `
  ).run(id, folderPath, errorMessage);
}

export function getPendingFilePurges(maxAttempts: number = 10): PendingFilePurgeRow[] {
  return db
    .prepare('SELECT id, folder_path, attempts FROM pending_file_purges WHERE attempts < ?')
    .all(maxAttempts) as PendingFilePurgeRow[];
}

export function deletePendingFilePurge(id: string): void {
  db.prepare('DELETE FROM pending_file_purges WHERE id = ?').run(id);
}

export function incrementPendingFilePurgeAttempt(id: string, errorMessage: string): void {
  db.prepare('UPDATE pending_file_purges SET attempts = attempts + 1, last_error = ? WHERE id = ?').run(
    errorMessage,
    id
  );
}

export function countPendingFilePurges(maxAttempts: number = 10): number {
  try {
    const row = db.prepare('SELECT COUNT(*) as c FROM pending_file_purges WHERE attempts < ?').get(maxAttempts) as
      { c: number } | undefined;
    return row?.c || 0;
  } catch {
    return 0;
  }
}

function purgeTenderDirectories(tenderIds: string[]): { purged: string[]; queued: string[] } {
  if (tenderIds.length === 0) return { purged: [], queued: [] };
  purgeTenderDirsOnDisk(PROPOSALS_DIR, path.resolve(PROPOSALS_DIR, '.trash'), tenderIds, (id, folderPath, message) =>
    enqueuePendingFilePurge(`purge-prop-${id}-${Date.now()}`, folderPath, message)
  );
  return purgeTenderDirsOnDisk(
    DOSSIERS_DIR,
    path.resolve(DOSSIERS_DIR, '.trash'),
    tenderIds,
    (id, folderPath, message) => enqueuePendingFilePurge(`purge-${id}-${Date.now()}`, folderPath, message)
  );
}
