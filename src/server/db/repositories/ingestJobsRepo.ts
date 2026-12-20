import crypto from 'crypto';
import type Database from 'better-sqlite3';
import { db, safeJsonParse } from '../connection.js';
import {
  safeDecodeURIComponent,
  isDirectDocumentUrl,
  isDownloadableCandidateUrl,
  isCorrigendumLabel,
  MAX_DOCUMENTS_PER_TENDER,
  capDocumentUrlsWithCorrigenda
} from '../../../shared/documentUtils.js';
import { isDetailPageDiscoveryUrl } from '../../domain/detailDiscovery.js';
import { reportIgnoredError } from '../../../shared/errors.js';
import { refreshTenderDocState } from './docStateRepo.js';

export { isDetailPageDiscoveryUrl };

/**
 * Durable document-ingest queue (docs/13-ingestion-pipeline-plan.md, Phase 1.2).
 * Rows live in `document_ingest_jobs` and are removed automatically (ON DELETE CASCADE) when
 * their tender is deleted. Every status change goes through this repository.
 */

import {
  refreshTenderDocFetchStatus,
  realDossierCount,
  DETAIL_REFRESH_LABEL,
  type IngestJob,
  type IngestJobStatus
} from './ingestJobStatusRepo.js';

export * from './ingestJobStatusRepo.js';

export interface EnqueueJobInput {
  url: string;
  label?: string | null;
  /** Lower runs first. Defaults to documentJobPriority(label || url). */
  priority?: number;
  maxAttempts?: number;
}

export const JOB_PRIORITY = { corrigendum: 10, primary: 20, other: 50 } as const;
export const DETAIL_DISCOVER_LABEL = '__detail_discover__';

/** Retry delays after the 1st, 2nd, 3rd... failed attempt (minutes). The last value repeats. */
const JOB_BACKOFF_MINUTES = [2, 10, 30];

/** After those quick retries an open tender's file is tried once a day, for up to this many days (DR-3). */
const DAILY_RETRY_DAYS = 5;
const DAILY_RETRY_MINUTES = 24 * 60;
/** Jobs created with a smaller attempt cap are one-shot on purpose and never get the daily retries. */
const DEFAULT_MAX_ATTEMPTS = 3;
/** SQL condition on document_ingest_jobs j: the tender is open and the job is young enough for a daily retry. */
const DAILY_ELIGIBLE_SQL = `j.max_attempts >= ${DEFAULT_MAX_ATTEMPTS}
  AND julianday(j.created_at) >= julianday('now', '-${DAILY_RETRY_DAYS} days')
  AND EXISTS (
    SELECT 1 FROM tenders t
    WHERE t.id = j.tender_id AND t.pipeline_status != 'Passed'
      AND (t.closing_date IS NULL OR julianday(t.closing_date) >= julianday('now'))
  )`;

/**
 * Corrigenda/addenda/extensions first (they can change the deadline), then the main bidding
 * documents, then everything else (BOQs, drawings, annexures).
 */
export function documentJobPriority(labelOrUrl: string): number {
  const text = safeDecodeURIComponent(labelOrUrl).toLowerCase();
  if (isCorrigendumLabel(text) || /\bextension\b/.test(text)) return JOB_PRIORITY.corrigendum;
  if (/\brfp\b|\brfq\b|\bnit\b|\beoi\b|bidding|tender[\s_-]*(notice|document)|notice|\bifb\b/.test(text))
    return JOB_PRIORITY.primary;
  return JOB_PRIORITY.other;
}

/**
 * Queues documents for a tender. Idempotent: a (tender_id, url) pair already queued, in any
 * state, is left untouched. The tender must already exist (foreign key). Returns how many new
 * jobs were created.
 */
export function enqueueDocumentJobs(
  tenderId: string,
  jobs: EnqueueJobInput[],
  database: Database.Database = db
): number {
  const insert = database.prepare(`
    INSERT OR IGNORE INTO document_ingest_jobs (id, tender_id, url, label, priority, max_attempts)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  let created = 0;
  const tx = database.transaction(() => {
    for (const job of jobs) {
      if (!job.url) continue;
      const priority =
        job.priority ??
        (job.label === DETAIL_DISCOVER_LABEL
          ? JOB_PRIORITY.primary
          : job.label === DETAIL_REFRESH_LABEL
            ? JOB_PRIORITY.corrigendum
            : documentJobPriority(`${job.label || ''} ${job.url}`));
      const res = insert.run(
        `job-${crypto.randomUUID()}`,
        tenderId,
        job.url,
        job.label ?? null,
        priority,
        job.maxAttempts ?? 3
      );
      created += res.changes;
    }
  });
  tx();
  return created;
}

/**
 * Atomically claims up to `limit` due jobs: marks them 'processing', sets a lease, and counts the
 * attempt at claim time (so a crash mid-job still uses up an attempt and a poison document
 * cannot loop forever). Prioritizes tracked/bookmarked ready tenders first, then open Inbox
 * ('ready') tenders by soonest closing deadline, then hidden 'awaiting_scope' listings.
 */
/** excludePortalIds leaves out jobs of tenders from those portals (a portal a scan is fetching right now). */
export function claimDueJobs(
  limit: number = 5,
  leaseMinutes: number = 5,
  excludePortalIds: readonly string[] = []
): IngestJob[] {
  const exclusion = excludePortalIds.length
    ? `AND (t.portal_id IS NULL OR t.portal_id NOT IN (${excludePortalIds.map(() => '?').join(',')}))`
    : '';
  const select = db.prepare(`
    SELECT j.id FROM document_ingest_jobs j
    LEFT JOIN tenders t ON t.id = j.tender_id
    WHERE j.status = 'pending' AND julianday(j.next_retry_at) <= julianday('now') ${exclusion}
    ORDER BY
      CASE
        WHEN t.ingestion_status = 'ready' AND (t.is_bookmarked = 1 OR t.pipeline_status NOT IN ('New Opportunity', 'Passed')) THEN 0
        WHEN t.ingestion_status = 'ready' THEN 1
        ELSE 2
      END ASC,
      CASE
        WHEN t.ingestion_status = 'ready' AND t.closing_date IS NOT NULL AND julianday(t.closing_date) >= julianday('now')
          THEN julianday(t.closing_date)
        ELSE 99999999
      END ASC,
      j.priority ASC,
      j.created_at ASC
    LIMIT ?
  `);
  const claim = db.prepare(`
    UPDATE document_ingest_jobs
    SET status = 'processing',
        attempts = attempts + 1,
        lease_until = datetime('now', '+' || ? || ' minutes')
    WHERE id = ? AND status = 'pending'
  `);
  const fetchRow = db.prepare('SELECT * FROM document_ingest_jobs WHERE id = ?');

  const tx = db.transaction((): IngestJob[] => {
    const claimed: IngestJob[] = [];
    for (const { id } of select.all(...excludePortalIds, limit) as { id: string }[]) {
      if (claim.run(leaseMinutes, id).changes > 0) {
        claimed.push(fetchRow.get(id) as IngestJob);
      }
    }
    return claimed;
  });
  return tx();
}

export function completeJob(jobId: string): boolean {
  return (
    db
      .prepare(
        `
    UPDATE document_ingest_jobs SET status = 'done', lease_until = NULL, last_error = NULL, next_retry_at = CURRENT_TIMESTAMP WHERE id = ?
  `
      )
      .run(jobId).changes > 0
  );
}

/**
 * True when a job that used its quick retries may still try again tomorrow: the tender is open (no
 * deadline yet, or not passed; not Passed), the job is under `DAILY_RETRY_DAYS` old, and it was not
 * created as a one-shot job (DR-3).
 */
function canRetryDaily(jobId: string, maxAttempts: number): boolean {
  if (maxAttempts < DEFAULT_MAX_ATTEMPTS) return false;
  const row = db.prepare(`SELECT 1 FROM document_ingest_jobs j WHERE j.id = ? AND ${DAILY_ELIGIBLE_SQL}`).get(jobId);
  return Boolean(row);
}

/**
 * Records a failed attempt. Retries with exponential backoff (2 → 10 → 30 minutes), then once a day for up
 * to 5 days while the tender is open (DR-3), until the job is out of retries (or immediately when
 * `options.permanent` is true), then marks the job 'failed'. Returns the job's new status.
 */
export function failJob(jobId: string, error: string, options?: { permanent?: boolean }): IngestJobStatus | null {
  const job = db
    .prepare('SELECT tender_id, attempts, max_attempts FROM document_ingest_jobs WHERE id = ?')
    .get(jobId) as { tender_id: string; attempts: number; max_attempts: number } | undefined;
  if (!job) return null;

  const message = String(error || 'Unknown error').slice(0, 1000);
  if (!options?.permanent && job.attempts >= job.max_attempts && canRetryDaily(jobId, job.max_attempts)) {
    // Portals often attach files a day late or are down for hours: keep trying once a day while the tender is open.
    db.prepare(
      `
      UPDATE document_ingest_jobs
      SET status = 'pending', lease_until = NULL, last_error = ?, max_attempts = attempts + 1,
          next_retry_at = datetime('now', '+' || ? || ' minutes')
      WHERE id = ?
    `
    ).run(message, DAILY_RETRY_MINUTES, jobId);
    refreshTenderDocState(job.tender_id);
    return 'pending';
  }
  if (options?.permanent || job.attempts >= job.max_attempts) {
    db.prepare(
      `
      UPDATE document_ingest_jobs SET status = 'failed', lease_until = NULL, last_error = ? WHERE id = ?
    `
    ).run(message, jobId);
    refreshTenderDocState(job.tender_id);
    return 'failed';
  }

  const delay = JOB_BACKOFF_MINUTES[Math.min(Math.max(job.attempts - 1, 0), JOB_BACKOFF_MINUTES.length - 1)];
  db.prepare(
    `
    UPDATE document_ingest_jobs
    SET status = 'pending', lease_until = NULL, last_error = ?,
        next_retry_at = datetime('now', '+' || ? || ' minutes')
    WHERE id = ?
  `
  ).run(message, delay, jobId);
  refreshTenderDocState(job.tender_id);
  return 'pending';
}

/**
 * Returns 'processing' jobs whose lease has expired (worker crashed or was killed) to the queue,
 * or marks them 'failed' if they have used all their attempts. Returns how many were released.
 */
export function releaseExpiredLeases(): number {
  const tx = db.transaction(() => {
    const expiredTenders = db
      .prepare(
        `
      SELECT DISTINCT j.tender_id FROM document_ingest_jobs j
      WHERE j.status = 'processing' AND julianday(j.lease_until) < julianday('now') AND j.attempts >= j.max_attempts
        AND NOT (${DAILY_ELIGIBLE_SQL})
    `
      )
      .all() as { tender_id: string }[];
    const exhausted = db
      .prepare(
        `
      UPDATE document_ingest_jobs
      SET status = 'failed', lease_until = NULL,
          last_error = COALESCE(last_error, 'Lease expired (worker interrupted)')
      WHERE id IN (
        SELECT j.id FROM document_ingest_jobs j
        WHERE j.status = 'processing' AND julianday(j.lease_until) < julianday('now') AND j.attempts >= j.max_attempts
          AND NOT (${DAILY_ELIGIBLE_SQL})
      )
    `
      )
      .run().changes;
    const requeued = db
      .prepare(
        `
      UPDATE document_ingest_jobs
      SET status = 'pending', lease_until = NULL, next_retry_at = CURRENT_TIMESTAMP
      WHERE status = 'processing' AND julianday(lease_until) < julianday('now')
    `
      )
      .run().changes;
    for (const row of expiredTenders) {
      refreshTenderDocFetchStatus(row.tender_id);
    }
    return exhausted + requeued;
  });
  return tx();
}

/**
 * Puts a claimed job back in the queue without using up an attempt, e.g. when the daily Gemini
 * Vision budget is spent and a scanned document must wait.
 */
/** Why a job waits: the Vision budget, the Auto-Brief AI window, or (null) the network (SCR-16). */
export type JobDeferReason = 'vision' | 'auto_brief' | null;

export function deferJob(jobId: string, minutes: number, message: string, deferReason: JobDeferReason = null): boolean {
  return (
    db
      .prepare(
        `
    UPDATE document_ingest_jobs
    SET status = 'pending', lease_until = NULL, last_error = ?, defer_reason = ?,
        attempts = MAX(attempts - 1, 0),
        next_retry_at = datetime('now', '+' || ? || ' minutes')
    WHERE id = ?
  `
      )
      .run(message, deferReason, minutes, jobId).changes > 0
  );
}

/** Puts a tender's failed jobs back in the queue with fresh attempts (operator "Retry" action). */
export function requeueFailedJobs(tenderId: string): number {
  const requeued = db
    .prepare(
      `
    UPDATE document_ingest_jobs
    SET status = 'pending', attempts = 0, lease_until = NULL, next_retry_at = CURRENT_TIMESTAMP
    WHERE tender_id = ? AND status = 'failed'
  `
    )
    .run(tenderId).changes;

  // Also enqueue any stored attachment_urls or direct-document direct_url not yet in the queue.
  let newlyQueued = 0;
  try {
    const row = db.prepare('SELECT direct_url, attachment_urls FROM tenders WHERE id = ?').get(tenderId) as
      { direct_url: string | null; attachment_urls?: string | null } | undefined;
    if (row) {
      const urls = collectRowDocumentUrls(row.direct_url, row.attachment_urls);
      if (urls.length > 0) {
        newlyQueued = enqueueDocumentJobs(
          tenderId,
          urls.map(url => ({ url }))
        );
      }
    }
  } catch (err) {
    reportIgnoredError('IngestJobs', err);
  }
  return requeued + newlyQueued;
}

/** Re-queues a single failed document job for immediate processing. */
export function retryDocumentJob(jobId: string): { retried: boolean; tenderId: string | null } {
  const row = db.prepare(`SELECT tender_id FROM document_ingest_jobs WHERE id = ? AND status = 'failed'`).get(jobId) as
    { tender_id: string } | undefined;
  if (!row) return { retried: false, tenderId: null };

  const res = db
    .prepare(
      `
    UPDATE document_ingest_jobs
    SET status = 'pending', attempts = 0, lease_until = NULL, next_retry_at = CURRENT_TIMESTAMP
    WHERE id = ? AND status = 'failed'
  `
    )
    .run(jobId);

  if (res.changes > 0) {
    refreshTenderDocFetchStatus(row.tender_id);
    return { retried: true, tenderId: row.tender_id };
  }
  return { retried: false, tenderId: null };
}

/** Removes a failed document job from the queue so it no longer surfaces as an active failure. */
export function dismissFailedDocumentJob(jobId: string): { dismissed: boolean; tenderId: string | null } {
  const row = db.prepare(`SELECT tender_id FROM document_ingest_jobs WHERE id = ? AND status = 'failed'`).get(jobId) as
    { tender_id: string } | undefined;
  if (!row) return { dismissed: false, tenderId: null };

  const res = db.prepare(`DELETE FROM document_ingest_jobs WHERE id = ? AND status = 'failed'`).run(jobId);
  if (res.changes > 0) {
    refreshTenderDocFetchStatus(row.tender_id);
    return { dismissed: true, tenderId: row.tender_id };
  }
  return { dismissed: false, tenderId: null };
}

export function collectRowDocumentUrls(directUrl?: string | null, attachmentUrlsRaw?: string | null): string[] {
  const urls: string[] = [];
  if (isDirectDocumentUrl(directUrl)) urls.push(directUrl!);
  for (const u of safeJsonParse<string[]>(attachmentUrlsRaw || '[]', [])) {
    if (u && isDownloadableCandidateUrl(u) && !urls.includes(u)) urls.push(u);
  }
  return capDocumentUrlsWithCorrigenda(urls, MAX_DOCUMENTS_PER_TENDER);
}

/**
 * Idempotent startup repair (docs/14 P1-1): queues document jobs for New Opportunity tenders that
 * have a direct document URL, stored attachment_urls, or a supported dedicated detail page URL, no
 * own cached file yet (the old template "Tender Notice" link does not count), and doc_fetch_status = 'none' (including rows the status reconcile just reset).
 * Runs in one transaction (DA-10). `onlyIds` limits it to those tenders (the startup run passes the
 * rows the status reconcile just reset, so it no longer scans every tender at each boot).
 * Returns how many tenders had jobs queued.
 */
export function backfillExistingTenderDocumentJobs(
  database: Database.Database = db,
  onlyIds?: readonly string[]
): number {
  if (onlyIds && onlyIds.length === 0) return 0;
  return database.transaction(() => backfillTenderDocumentJobsInTx(database, onlyIds))();
}

type BackfillRow = {
  id: string;
  portal_id: string;
  direct_url: string | null;
  attachment_urls?: string | null;
  cached_dossiers?: string | null;
};

function backfillTenderDocumentJobsInTx(database: Database.Database, onlyIds?: readonly string[]): number {
  const where = `pipeline_status = 'New Opportunity'
      AND COALESCE(doc_fetch_status, 'none') = 'none'
      AND (cached_dossiers IS NULL OR cached_dossiers = '[]'
        OR (cached_dossiers LIKE '%downloadportalfilebyguid%' AND cached_dossiers LIKE '%Tender%Notice%'))`;
  const select = database.prepare(
    `SELECT id, portal_id, direct_url, attachment_urls, cached_dossiers FROM tenders WHERE ${where}${onlyIds ? ' AND id = ?' : ''}`
  );
  const rows: BackfillRow[] = onlyIds
    ? onlyIds.flatMap(id => select.all(id) as BackfillRow[])
    : (select.all() as BackfillRow[]);

  let tendersQueued = 0;
  for (const row of rows) {
    // A list holding only the old template Tender Notice link has no file of its own (KP-2b).
    if (realDossierCount(row.cached_dossiers) > 0) continue;
    const urls = collectRowDocumentUrls(row.direct_url, row.attachment_urls);
    const jobsToQueue: EnqueueJobInput[] =
      urls.length > 0
        ? urls.map(url => ({ url }))
        : isDetailPageDiscoveryUrl(row.direct_url, row.portal_id)
          ? [{ url: row.direct_url!, label: DETAIL_DISCOVER_LABEL, priority: JOB_PRIORITY.primary }]
          : [];
    if (jobsToQueue.length === 0) continue;
    const added = enqueueDocumentJobs(row.id, jobsToQueue, database);
    if (added > 0) {
      refreshTenderDocFetchStatus(row.id, database);
      tendersQueued++;
    }
  }
  return tendersQueued;
}

/**
 * Marks queued/in-flight document jobs matching `urls` (and optionally the dedicated detail-page
 * discovery job) as 'done' for a tender. Used when an on-demand fetch already downloaded them.
 */
export function markDocumentJobsDoneForUrls(
  tenderId: string,
  urls: string[],
  options?: { includeDetailDiscover?: boolean }
): number {
  const cleanUrls = Array.from(new Set(urls.filter(Boolean)));
  let updated = 0;
  const markUrl = db.prepare(`
    UPDATE document_ingest_jobs
    SET status = 'done', lease_until = NULL, last_error = NULL, next_retry_at = CURRENT_TIMESTAMP
    WHERE tender_id = ? AND url = ? AND status != 'done'
  `);
  const markDiscover = db.prepare(`
    UPDATE document_ingest_jobs
    SET status = 'done', lease_until = NULL, last_error = NULL, next_retry_at = CURRENT_TIMESTAMP
    WHERE tender_id = ? AND label IN (?, ?) AND status != 'done'
  `);
  const tx = db.transaction(() => {
    for (const url of cleanUrls) {
      updated += markUrl.run(tenderId, url).changes;
    }
    if (options?.includeDetailDiscover) {
      updated += markDiscover.run(tenderId, DETAIL_DISCOVER_LABEL, DETAIL_REFRESH_LABEL).changes;
    }
  });
  tx();
  return updated;
}

/**
 * Marks stale pending jobs as 'done' when their URL is already saved in `cached_dossiers`
 * (or detail-page discovery when cached_dossiers is already populated), and refreshes
 * `doc_fetch_status` for every affected tender. A tender with no stored text keeps its jobs: its
 * saved files still need reading. Returns how many jobs were pruned.
 */
export function pruneAlreadyCachedPendingJobs(): number {
  const rows = db
    .prepare(
      `
    SELECT j.id AS job_id, j.tender_id, j.url, j.label, t.cached_dossiers
    FROM document_ingest_jobs j
    JOIN tenders t ON t.id = j.tender_id
    WHERE j.status = 'pending'
      AND COALESCE(t.ingestion_status, 'ready') = 'ready'
      AND COALESCE(j.last_error, '') NOT LIKE '%Vision%'
      AND t.cached_dossiers IS NOT NULL
      AND t.cached_dossiers != '[]'
      AND length(COALESCE(t.extracted_text, '')) > 0
  `
    )
    .all() as { job_id: string; tender_id: string; url: string; label: string | null; cached_dossiers: string }[];

  const markDone = db.prepare(`
    UPDATE document_ingest_jobs
    SET status = 'done', lease_until = NULL, last_error = NULL
    WHERE id = ? AND status = 'pending'
  `);

  const affectedTenders = new Set<string>();
  let pruned = 0;
  const tx = db.transaction(() => {
    for (const row of rows) {
      const dossiers = safeJsonParse<{ originalUrl?: string }[]>(row.cached_dossiers, []);
      if (dossiers.length === 0) continue;
      const alreadyCached =
        row.label === DETAIL_DISCOVER_LABEL || dossiers.some(d => Boolean(d.originalUrl) && d.originalUrl === row.url);
      if (!alreadyCached) continue;
      const changed = markDone.run(row.job_id).changes;
      if (changed > 0) {
        pruned += changed;
        affectedTenders.add(row.tender_id);
      }
    }
  });
  tx();

  for (const tenderId of affectedTenders) {
    const nextStatus = refreshTenderDocFetchStatus(tenderId);
    if (nextStatus === 'none') {
      db.prepare(`UPDATE tenders SET doc_fetch_status = 'complete' WHERE id = ?`).run(tenderId);
    }
  }
  return pruned;
}
