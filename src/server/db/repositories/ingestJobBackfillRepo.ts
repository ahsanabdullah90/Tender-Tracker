import type Database from 'better-sqlite3';
import { db, safeJsonParse } from '../connection.js';
import { isDetailPageDiscoveryUrl } from '../../domain/detailDiscovery.js';
import { refreshTenderDocFetchStatus, realDossierCount, DETAIL_REFRESH_LABEL } from './ingestJobStatusRepo.js';
import {
  DETAIL_DISCOVER_LABEL,
  JOB_PRIORITY,
  collectRowDocumentUrls,
  enqueueDocumentJobs,
  type EnqueueJobInput
} from './ingestJobsRepo.js';

// Startup repair, on-demand reconcile and prune of queued document jobs, split out of ingestJobsRepo.ts (GOV-10).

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
