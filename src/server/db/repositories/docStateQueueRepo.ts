import type Database from 'better-sqlite3';
import { db, safeJsonParse } from '../connection.js';
import { getAppSetting, setAppSetting } from './appSettingsRepo.js';
import { isDetailPageDiscoveryUrl } from '../../domain/detailDiscovery.js';
import { JOB_PRIORITY, collectRowDocumentUrls, enqueueDocumentJobs, requeueFailedJobs } from './ingestJobsRepo.js';
import { refreshTenderDocFetchStatus, requeueDetailDiscovery } from './ingestJobStatusRepo.js';

/**
 * Self-repair for tenders whose documents are "not checked yet" (DR-2, D-8): queues each open one once, at start-up
 * and after a scan. "Once" is per tender: the id is remembered until its state leaves not-checked/fetching/retrying,
 * so a portal that never gives notice text is not asked again at every start.
 */
export const NOT_CHECKED_QUEUED_KEY = 'doc_not_checked_queued';

interface NotCheckedRow {
  id: string;
  portal_id: string;
  direct_url: string | null;
  attachment_urls: string | null;
}

export function queueNotCheckedTenders(database: Database.Database = db): number {
  const rows = database
    .prepare(
      `SELECT id, portal_id, direct_url, attachment_urls FROM tenders_ps AS tenders
       WHERE doc_state = 'not_checked'
         AND COALESCE(pipeline_status, '') != 'Passed'
         AND COALESCE(ingestion_status, 'ready') = 'ready'
         AND (closing_date IS NULL OR julianday(closing_date) >= julianday('now') - 1)
         AND NOT EXISTS (
           SELECT 1 FROM document_ingest_jobs j WHERE j.tender_id = tenders.id AND j.status IN ('pending', 'processing')
         )`
    )
    .all() as NotCheckedRow[];

  const seen = safeJsonParse<Record<string, string>>(getAppSetting(NOT_CHECKED_QUEUED_KEY), {});
  const next: Record<string, string> = {};
  // Keep the ids still on their way (fetching or retrying), so they are not queued a second time.
  const active = database
    .prepare(`SELECT id FROM tenders WHERE doc_state IN ('not_checked', 'fetching', 'retrying')`)
    .all() as { id: string }[];
  for (const { id } of active) if (seen[id]) next[id] = seen[id];

  let queued = 0;
  const nowIso = new Date().toISOString();
  database.transaction(() => {
    for (const row of rows) {
      if (seen[row.id]) continue;
      const urls = collectRowDocumentUrls(row.direct_url, row.attachment_urls);
      let added = 0;
      if (urls.length > 0) {
        added = enqueueDocumentJobs(
          row.id,
          urls.map(url => ({ url })),
          database
        );
      } else if (row.direct_url && isDetailPageDiscoveryUrl(row.direct_url, row.portal_id)) {
        added = requeueDetailDiscovery(row.id, row.direct_url, JOB_PRIORITY.primary, database);
      }
      next[row.id] = nowIso;
      if (added > 0) {
        refreshTenderDocFetchStatus(row.id, database);
        queued++;
      }
    }
  })();

  const json = JSON.stringify(next);
  if (json !== JSON.stringify(seen)) setAppSetting(NOT_CHECKED_QUEUED_KEY, json);
  return queued;
}

/**
 * Self-check after an update (DR-5). Bump this number whenever a portal adapter or a document rule changes so that
 * open tenders whose files could not be had before are asked again once (like EP-1a, BPPRA and the AJK fixes).
 */
export const DOC_SELF_CHECK_REVISION = 1;
export const DOC_SELF_CHECK_KEY = 'doc_self_check_revision';

/**
 * At start-up, when the stored revision is older than `DOC_SELF_CHECK_REVISION`, queues once every open tender whose
 * documents failed, were blocked, or were found to be none published, so an update that can now fix them does so
 * without anyone re-queuing by hand. Tenders that need a sign-in are left alone (an update cannot give one). Returns
 * how many tenders got work queued.
 */
export function queueFixableTenders(
  database: Database.Database = db,
  revision: number = DOC_SELF_CHECK_REVISION
): number {
  if (getAppSetting(DOC_SELF_CHECK_KEY) === String(revision)) return 0;
  const rows = database
    .prepare(
      `SELECT id, portal_id, direct_url, attachment_urls FROM tenders_ps AS tenders
       WHERE doc_state IN ('failed', 'portal_blocked', 'no_files_published')
         AND COALESCE(pipeline_status, '') != 'Passed'
         AND COALESCE(ingestion_status, 'ready') = 'ready'
         AND (closing_date IS NULL OR julianday(closing_date) >= julianday('now') - 1)
         AND NOT EXISTS (
           SELECT 1 FROM document_ingest_jobs j WHERE j.tender_id = tenders.id AND j.status IN ('pending', 'processing')
         )`
    )
    .all() as NotCheckedRow[];
  let queued = 0;
  database.transaction(() => {
    for (const row of rows) {
      let touched = requeueFailedJobs(row.id);
      if (touched === 0 && row.direct_url && isDetailPageDiscoveryUrl(row.direct_url, row.portal_id)) {
        touched = requeueDetailDiscovery(row.id, row.direct_url, JOB_PRIORITY.primary, database);
      }
      if (touched === 0) {
        const urls = collectRowDocumentUrls(row.direct_url, row.attachment_urls);
        if (urls.length > 0)
          touched = enqueueDocumentJobs(
            row.id,
            urls.map(url => ({ url })),
            database
          );
      }
      if (touched > 0) {
        refreshTenderDocFetchStatus(row.id, database);
        queued++;
      }
    }
  })();
  setAppSetting(DOC_SELF_CHECK_KEY, String(revision));
  return queued;
}
export interface RetryMissingResult {
  /** Open tenders of the portal that were failed or retrying. */
  tenders: number;
  /** Tenders that got work queued again. */
  requeued: number;
}

/**
 * "Retry all missing" on a portal tile (DR-4): puts the open tenders of one portal whose stored document state is
 * `failed` or `retrying` back in the queue now, with fresh attempts. Only tenders the server already knows are used;
 * the request carries nothing but the portal id.
 */
export function retryMissingDocuments(portalId: string, database: Database.Database = db): RetryMissingResult {
  const rows = database
    .prepare(
      `SELECT id, portal_id, direct_url FROM tenders_ps AS tenders
       WHERE portal_id = ? AND doc_state IN ('failed', 'retrying')
         AND COALESCE(pipeline_status, '') != 'Passed'
         AND COALESCE(ingestion_status, 'ready') = 'ready'
         AND (closing_date IS NULL OR julianday(closing_date) >= julianday('now') - 1)`
    )
    .all(portalId) as { id: string; portal_id: string; direct_url: string | null }[];
  let requeued = 0;
  const dueNow = database.prepare(
    `UPDATE document_ingest_jobs SET next_retry_at = CURRENT_TIMESTAMP WHERE tender_id = ? AND status = 'pending'`
  );
  for (const row of rows) {
    let touched = requeueFailedJobs(row.id);
    touched += dueNow.run(row.id).changes;
    if (touched === 0 && row.direct_url && isDetailPageDiscoveryUrl(row.direct_url, row.portal_id)) {
      // Failed with no job left to retry: read the portal's page again.
      touched += requeueDetailDiscovery(row.id, row.direct_url, JOB_PRIORITY.primary, database);
    }
    if (touched > 0) {
      refreshTenderDocFetchStatus(row.id, database);
      requeued++;
    }
  }
  return { tenders: rows.length, requeued };
}
