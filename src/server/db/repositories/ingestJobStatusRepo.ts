import crypto from 'crypto';
import type Database from 'better-sqlite3';
import { db, safeJsonParse } from '../connection.js';
import type { ActiveDocumentJobView } from '../../../shared/backgroundTasks.js';
import { countRealDossiers } from '../../../shared/documentUtils.js';
import { refreshTenderDocState } from './docStateRepo.js';

/** Own files in a stored `cached_dossiers` JSON (an old "Tender Notice" template link is not one). */
export function realDossierCount(json: string | null | undefined): number {
  return countRealDossiers(safeJsonParse<{ originalUrl?: string | null }[]>(json ?? null, []));
}

export const DETAIL_REFRESH_LABEL = '__detail_refresh__';

/**
 * Job status types, per-tender job summaries / doc_fetch_status derivation, queue counts and failed-job
 * listing for the durable ingest queue. Split out of ingestJobsRepo.ts (GOV-10); that module re-exports
 * everything here, so callers keep importing from ingestJobsRepo.ts.
 */

export type IngestJobStatus = 'pending' | 'processing' | 'done' | 'failed';
export type DocFetchStatus = 'none' | 'pending' | 'partial' | 'complete' | 'failed';

export interface IngestJob {
  id: string;
  tender_id: string;
  url: string;
  label: string | null;
  priority: number;
  attempts: number;
  max_attempts: number;
  status: IngestJobStatus;
  lease_until: string | null;
  last_error: string | null;
  /** Set by `deferJob`: why the job is waiting (SCR-16). */
  defer_reason?: 'vision' | 'auto_brief' | null;
  next_retry_at: string;
  created_at: string;
}

export interface FailedDocumentJobView {
  id: string;
  tender_id: string;
  tender_title: string;
  portal_id: string;
  portal_name: string;
  doc_url: string;
  doc_label: string;
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  updated_at: string;
}

/** Lists failed document ingest jobs joined with tender metadata for operator inspection/retry. */
export function listFailedDocumentJobs(limit: number = 50): FailedDocumentJobView[] {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit) || 50));
  return db
    .prepare(
      `
    SELECT j.id, j.tender_id, COALESCE(t.title, j.tender_id) AS tender_title,
           COALESCE(t.portal_id, '') AS portal_id, COALESCE(t.portal_name, '') AS portal_name,
           j.url AS doc_url, COALESCE(j.label, '') AS doc_label,
           j.attempts, j.max_attempts, j.last_error,
           COALESCE(j.next_retry_at, j.created_at) AS updated_at
    FROM document_ingest_jobs j
    LEFT JOIN tenders t ON t.id = j.tender_id
    WHERE j.status = 'failed'
    ORDER BY j.created_at DESC
    LIMIT ?
  `
    )
    .all(safeLimit) as FailedDocumentJobView[];
}

export interface DocumentQueueCounts {
  readyPending: number;
  readyTenders: number;
  awaitingScopePending: number;
  awaitingScopeTenders: number;
  totalPending: number;
  processing: number;
  processingTenders: number;
  activeTenderIds: string[];
}

export function getDocumentQueueCounts(): DocumentQueueCounts {
  const row = db
    .prepare(
      `
    SELECT
      SUM(CASE WHEN j.status = 'pending' AND t.ingestion_status = 'ready' THEN 1 ELSE 0 END) AS readyPending,
      COUNT(DISTINCT CASE WHEN j.status = 'pending' AND t.ingestion_status = 'ready' THEN j.tender_id END) AS readyTenders,
      SUM(CASE WHEN j.status = 'pending' AND t.ingestion_status = 'awaiting_scope' THEN 1 ELSE 0 END) AS awaitingScopePending,
      COUNT(DISTINCT CASE WHEN j.status = 'pending' AND t.ingestion_status = 'awaiting_scope' THEN j.tender_id END) AS awaitingScopeTenders,
      SUM(CASE WHEN j.status = 'pending' THEN 1 ELSE 0 END) AS totalPending,
      SUM(CASE WHEN j.status = 'processing' THEN 1 ELSE 0 END) AS processing,
      COUNT(DISTINCT CASE WHEN j.status = 'processing' THEN j.tender_id END) AS processingTenders
    FROM document_ingest_jobs j
    LEFT JOIN tenders t ON t.id = j.tender_id
    WHERE j.status IN ('pending', 'processing')
  `
    )
    .get() as
    | {
        readyPending: number | null;
        readyTenders: number | null;
        awaitingScopePending: number | null;
        awaitingScopeTenders: number | null;
        totalPending: number | null;
        processing: number | null;
        processingTenders: number | null;
      }
    | undefined;

  const activeRows = db
    .prepare(
      `
    SELECT DISTINCT tender_id FROM document_ingest_jobs WHERE status = 'processing'
  `
    )
    .all() as { tender_id: string }[];

  return {
    readyPending: row?.readyPending || 0,
    readyTenders: row?.readyTenders || 0,
    awaitingScopePending: row?.awaitingScopePending || 0,
    awaitingScopeTenders: row?.awaitingScopeTenders || 0,
    totalPending: row?.totalPending || 0,
    processing: row?.processing || 0,
    processingTenders: row?.processingTenders || 0,
    activeTenderIds: activeRows.map(r => r.tender_id)
  };
}

/**
 * Repairs tenders whose stored `doc_fetch_status` ('pending', 'none', or 'complete' with no saved file) has drifted from
 * `document_ingest_jobs` and `cached_dossiers` (e.g. a tender left at 'pending' with 0 jobs, or
 * at 'none' despite already having cached dossiers). Returns how many rows were reconciled.
 */
export function reconcileStaleTenderDocFetchStatuses(resetToNone?: string[]): number {
  const candidates = db
    .prepare(
      `
    SELECT id, COALESCE(doc_fetch_status, 'none') AS doc_fetch_status, cached_dossiers
    FROM tenders
    WHERE COALESCE(doc_fetch_status, 'none') IN ('pending', 'none')
       OR (doc_fetch_status = 'complete' AND (
            COALESCE(cached_dossiers, '[]') IN ('', '[]')
            OR (cached_dossiers LIKE '%downloadportalfilebyguid%' AND cached_dossiers LIKE '%Tender%Notice%')
          ))
  `
    )
    .all() as { id: string; doc_fetch_status: string; cached_dossiers: string }[];

  const setStatus = db.prepare(`UPDATE tenders SET doc_fetch_status = ? WHERE id = ?`);
  let reconciled = 0;

  const tx = db.transaction(() => {
    for (const row of candidates) {
      const summary = getJobSummaryForTender(row.id);
      const ownFiles = realDossierCount(row.cached_dossiers);
      let expected: DocFetchStatus;
      if (summary.total === 0) {
        expected = ownFiles > 0 ? 'complete' : 'none';
      } else {
        const derived = deriveDocFetchStatus(summary);
        expected =
          derived === 'none' && ownFiles > 0 ? 'complete' : derived === 'complete' && ownFiles === 0 ? 'none' : derived;
      }
      if (expected !== row.doc_fetch_status) {
        reconciled += setStatus.run(expected, row.id).changes;
        refreshTenderDocState(row.id);
        if (expected === 'none') resetToNone?.push(row.id);
      }
    }
  });
  tx();
  return reconciled;
}

export interface JobSummary {
  pending: number;
  processing: number;
  done: number;
  failed: number;
  total: number;
}

export function getJobSummaryForTender(tenderId: string, database: Database.Database = db): JobSummary {
  const rows = database
    .prepare(
      `
    SELECT status, COUNT(*) AS n FROM document_ingest_jobs WHERE tender_id = ? GROUP BY status
  `
    )
    .all(tenderId) as { status: IngestJobStatus; n: number }[];
  const summary: JobSummary = { pending: 0, processing: 0, done: 0, failed: 0, total: 0 };
  for (const r of rows) {
    if (r.status in summary) summary[r.status] = r.n;
    summary.total += r.n;
  }
  return summary;
}

export function countPendingDocumentJobs(): number {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM document_ingest_jobs WHERE status = 'pending'`).get() as
    { n: number } | undefined;
  return row?.n || 0;
}

export function getJobsForTender(tenderId: string): IngestJob[] {
  return db
    .prepare(
      `
    SELECT * FROM document_ingest_jobs WHERE tender_id = ? ORDER BY priority ASC, created_at ASC
  `
    )
    .all(tenderId) as IngestJob[];
}

/**
 * Derives a tender's doc_fetch_status from its jobs: any job still queued/running → 'pending';
 * otherwise all done → 'complete', all failed → 'failed', a mix → 'partial', no jobs → 'none'.
 */
export function deriveDocFetchStatus(summary: JobSummary): DocFetchStatus {
  if (summary.total === 0) return 'none';
  if (summary.pending + summary.processing > 0) return 'pending';
  if (summary.failed === 0) return 'complete';
  if (summary.done === 0) return 'failed';
  return 'partial';
}

/**
 * Recomputes and stores a tender's doc_fetch_status from its jobs. Returns the new status.
 * 'complete' needs a saved file: finished jobs that saved none (a detail page with no attachments)
 * give 'none', and saved files with no jobs left give 'complete'.
 */
export function refreshTenderDocFetchStatus(tenderId: string, database: Database.Database = db): DocFetchStatus {
  let status = deriveDocFetchStatus(getJobSummaryForTender(tenderId, database));
  if (status === 'complete' || status === 'none') {
    const row = database.prepare('SELECT cached_dossiers FROM tenders WHERE id = ?').get(tenderId) as
      { cached_dossiers: string | null } | undefined;
    status = realDossierCount(row?.cached_dossiers) > 0 ? 'complete' : 'none';
  }
  database.prepare('UPDATE tenders SET doc_fetch_status = ? WHERE id = ?').run(status, tenderId);
  refreshTenderDocState(tenderId, database);
  return status;
}

/**
 * Returns SPPRA tenders whose initial listing document job failed permanently and have a `pdid=`
 * parameter in `direct_url` with no other active or completed jobs yet.
 */
export function getFailedSppraTendersNeedingPublishedDocDiscovery(
  limit: number = 50,
  database: Database.Database = db
): { id: string; direct_url: string }[] {
  return database
    .prepare(
      `
    SELECT t.id, t.direct_url
    FROM tenders_ps t
    WHERE t.portal_id = 'sppra'
      AND t.direct_url LIKE '%pdid=%'
      AND t.pipeline_status != 'Passed'
      AND t.doc_fetch_status = 'failed'
      AND NOT EXISTS (
        SELECT 1 FROM document_ingest_jobs j
        WHERE j.tender_id = t.id AND j.status IN ('pending', 'processing', 'done')
      )
      AND (
        SELECT COUNT(*) FROM document_ingest_jobs j
        WHERE j.tender_id = t.id AND j.status = 'failed'
      ) = 1
    LIMIT ?
  `
    )
    .all(limit) as { id: string; direct_url: string }[];
}

/**
 * Queues or resets a detail-page refresh job (`__detail_refresh__`) for `(tenderId, url)`.
 * Leaves an actively processing job untouched. Returns 1 if inserted/updated, else 0.
 */
export function requeueDetailDiscovery(
  tenderId: string,
  url: string,
  priority: number = 10,
  database: Database.Database = db
): number {
  if (!url) return 0;
  return database
    .prepare(
      `
    INSERT INTO document_ingest_jobs (
      id, tender_id, url, label, priority, max_attempts, status, attempts, next_retry_at, lease_until, last_error, defer_reason
    )
    VALUES (?, ?, ?, ?, ?, 3, 'pending', 0, CURRENT_TIMESTAMP, NULL, NULL, NULL)
    ON CONFLICT(tender_id, url) DO UPDATE SET
      label = excluded.label,
      priority = MIN(document_ingest_jobs.priority, excluded.priority),
      status = 'pending',
      attempts = 0,
      next_retry_at = CURRENT_TIMESTAMP,
      lease_until = NULL,
      last_error = NULL,
      defer_reason = NULL
    WHERE document_ingest_jobs.status != 'processing'
  `
    )
    .run(`job-${crypto.randomUUID()}`, tenderId, url, DETAIL_REFRESH_LABEL, priority).changes;
}

/**
 * True when `(tenderId, url)` is already queued/processing or finished within `withinHours` hours.
 */
export function wasDetailJobCheckedRecently(
  tenderId: string,
  url: string,
  withinHours: number = 24,
  database: Database.Database = db
): boolean {
  if (!url) return false;
  const row = database
    .prepare(
      `
    SELECT status, COALESCE(next_retry_at, created_at) AS checked_at
    FROM document_ingest_jobs
    WHERE tender_id = ? AND url = ?
  `
    )
    .get(tenderId, url) as { status: IngestJobStatus; checked_at: string | null } | undefined;
  if (!row) return false;
  if (row.status === 'pending' || row.status === 'processing') return true;
  if (row.status !== 'done' || !row.checked_at) return false;
  const recent = database
    .prepare(`SELECT (julianday('now') - julianday(?)) < (? / 24.0) AS is_recent`)
    .get(row.checked_at, withinHours) as { is_recent: number } | undefined;
  return Boolean(recent?.is_recent);
}

export interface DocumentQueueBreakdown {
  pending: number;
  processing: number;
  done: number;
  failed: number;
  deferredVision: number;
  deferredAutoBrief: number;
}

/** Returns total counts across all document ingest job states, including deferred reasons. */
export function getDocumentQueueBreakdown(database: Database.Database = db): DocumentQueueBreakdown {
  const row = database
    .prepare(
      `
    SELECT
      SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN status = 'processing' THEN 1 ELSE 0 END) AS processing,
      SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) AS done,
      SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
      SUM(CASE WHEN status = 'pending' AND defer_reason = 'vision' THEN 1 ELSE 0 END) AS deferredVision,
      SUM(CASE WHEN status = 'pending' AND defer_reason = 'auto_brief' THEN 1 ELSE 0 END) AS deferredAutoBrief
    FROM document_ingest_jobs
  `
    )
    .get() as
    | {
        pending: number | null;
        processing: number | null;
        done: number | null;
        failed: number | null;
        deferredVision: number | null;
        deferredAutoBrief: number | null;
      }
    | undefined;

  return {
    pending: row?.pending || 0,
    processing: row?.processing || 0,
    done: row?.done || 0,
    failed: row?.failed || 0,
    deferredVision: row?.deferredVision || 0,
    deferredAutoBrief: row?.deferredAutoBrief || 0
  };
}

/**
 * When the oldest document job that is due now was queued, or null when none is due. Jobs held back on purpose (deferred, a
 * later retry, or a tender not in scope yet) are left out.
 */
export function getOldestWaitingDocumentJobAt(database: Database.Database = db): string | null {
  const row = database
    .prepare(
      `SELECT MIN(datetime(j.created_at)) AS oldest FROM document_ingest_jobs j
       JOIN tenders t ON t.id = j.tender_id
       WHERE j.status = 'pending' AND j.defer_reason IS NULL AND t.ingestion_status = 'ready'
         AND datetime(j.next_retry_at) <= datetime('now')`
    )
    .get() as { oldest: string | null } | undefined;
  return row?.oldest ?? null;
}

/** Lists active ('processing') and waiting ('pending') document ingest jobs ordered by active-first, priority, and age. */
export function listActiveAndDeferredDocumentJobs(
  limit: number = 30,
  database: Database.Database = db
): ActiveDocumentJobView[] {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit) || 30));
  return database
    .prepare(
      `
    SELECT j.id, j.tender_id, COALESCE(t.title, j.tender_id) AS tender_title,
           COALESCE(t.portal_id, '') AS portal_id, COALESCE(t.portal_name, '') AS portal_name,
           j.url AS doc_url, COALESCE(j.label, '') AS doc_label,
           j.status, j.defer_reason, j.attempts, j.max_attempts, j.next_retry_at, j.created_at
    FROM document_ingest_jobs j
    LEFT JOIN tenders t ON t.id = j.tender_id
    WHERE j.status IN ('processing', 'pending')
    ORDER BY CASE WHEN j.status = 'processing' THEN 0 ELSE 1 END, j.priority ASC, j.created_at ASC
    LIMIT ?
  `
    )
    .all(safeLimit) as ActiveDocumentJobView[];
}
