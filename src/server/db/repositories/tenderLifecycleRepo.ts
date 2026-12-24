import path from 'path';
import { db, safeJsonParse, DOSSIERS_DIR, PROPOSALS_DIR } from '../connection.js';
import { purgeTenderDirsOnDisk } from '../../domain/fileUtils.js';
import {
  appendRemovalLog,
  KEEP_VISIBLE_IN_ANY_PROFILE_SQL,
  RemovedTenderRow,
  WANTED_BY_OTHER_PROFILE_SQL
} from '../../domain/tenderRemoval.js';
import type { TenderExclusionReason } from '../../domain/tenderExclusions.js';
import { keepOutcomesOfDeleted } from './bidOutcomesRepo.js';
import { recordFilteredTender, removeFilteredTender } from './filteredTendersRepo.js';
import { recordTenderSuppression } from './tenderSuppressionRepo.js';
import { PIPELINE_STAGES_SQL } from './tenderRetentionRepo.js';

// The suppression list (deleted_tenders) lives in tenderSuppressionRepo.ts.
export * from './tenderSuppressionRepo.js';
// The visibility and age SQL fragments and the retention selectors live in tenderRetentionRepo.ts.
export * from './tenderRetentionRepo.js';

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

// Protected when ANY profile has the tender in a bid or outcome stage (PR-2: the full test applies to each state row).
const PROTECTED_STAGE_SQL =
  "EXISTS (SELECT 1 FROM tender_profile_state s WHERE s.tender_id = tenders.id AND s.stage IN ('Submitted', 'Won', 'Lost', 'Cancelled'))";
const EVER_SUBMITTED_OR_WON_SQL =
  "(EXISTS (SELECT 1 FROM tender_profile_state s WHERE s.tender_id = tenders.id AND s.stage IN ('Submitted', 'Won')) OR EXISTS (SELECT 1 FROM pipeline_audit_logs l WHERE l.tender_id = tenders.id AND l.new_status IN ('Submitted', 'Won')) OR EXISTS (SELECT 1 FROM proposal_snapshots s WHERE s.tender_id = tenders.id))";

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
      keepOutcomesOfDeleted(chunk);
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
