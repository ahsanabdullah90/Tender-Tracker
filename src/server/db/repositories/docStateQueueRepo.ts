import type Database from 'better-sqlite3';
import { db, safeJsonParse } from '../connection.js';
import { getAppSetting, setAppSetting } from './appSettingsRepo.js';
import { isDetailPageDiscoveryUrl } from '../../domain/detailDiscovery.js';
import { JOB_PRIORITY, collectRowDocumentUrls, enqueueDocumentJobs } from './ingestJobsRepo.js';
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
      `SELECT id, portal_id, direct_url, attachment_urls FROM tenders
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
