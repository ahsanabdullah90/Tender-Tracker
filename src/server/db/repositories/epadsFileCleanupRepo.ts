import crypto from 'node:crypto';
import { db, safeJsonParse } from '../connection.js';
import type { CachedDossier } from '../../../shared/types.js';
import { refreshTenderDocFetchStatus } from './ingestJobStatusRepo.js';

/** One EPADS (SPPRA / KPPRA) tender and every file link it holds, for the foreign-file audit. */
export interface EpadsFileAuditRow {
  id: string;
  portalId: string;
  referenceNo: string | null;
  publishDate: string | null;
  pipelineStatus: string | null;
  slimmed: boolean;
  attachmentUrls: string[];
  dossiers: CachedDossier[];
  jobUrls: string[];
  /** Has document text, a Summary, a quick brief or a gap report built from its files. */
  hasDerivedText: boolean;
}

interface AuditDbRow {
  id: string;
  portal_id: string;
  reference_no: string | null;
  publish_date: string | null;
  pipeline_status: string | null;
  slimmed_at: string | null;
  attachment_urls: string | null;
  cached_dossiers: string | null;
  derived: number;
}

/** Every tender of the given EPADS portals with its attachment links, saved files and job URLs. */
export function listEpadsTendersForFileAudit(portalIds: string[] = ['sppra', 'kppra']): EpadsFileAuditRow[] {
  if (!portalIds.length) return [];
  const rows = db
    .prepare(
      `SELECT id, portal_id, reference_no, publish_date, pipeline_status, slimmed_at, attachment_urls, cached_dossiers,
              (length(COALESCE(extracted_text, '')) > 0 OR structured_summary IS NOT NULL
                OR bid_brief IS NOT NULL OR gap_report IS NOT NULL) AS derived
       FROM tenders WHERE portal_id IN (${portalIds.map(() => '?').join(',')})`
    )
    .all(...portalIds) as AuditDbRow[];
  const jobsFor = db.prepare('SELECT url FROM document_ingest_jobs WHERE tender_id = ?');
  return rows.map(row => ({
    id: row.id,
    portalId: row.portal_id,
    referenceNo: row.reference_no,
    publishDate: row.publish_date,
    pipelineStatus: row.pipeline_status,
    slimmed: Boolean(row.slimmed_at),
    attachmentUrls: safeJsonParse<unknown[]>(row.attachment_urls, []).filter((u): u is string => typeof u === 'string'),
    dossiers: safeJsonParse<CachedDossier[]>(row.cached_dossiers, []),
    jobUrls: (jobsFor.all(row.id) as { url: string }[]).map(j => j.url),
    hasDerivedText: Boolean(row.derived)
  }));
}

/**
 * Drops the given file URLs from one tender: its `attachment_urls`, the `cached_dossiers` entries
 * saved from them and their ingest jobs. Returns the removed saved files so the caller can move
 * them off disk.
 */
export function removeTenderFileLinks(
  tenderId: string,
  urls: string[]
): { dossiersRemoved: CachedDossier[]; linksRemoved: number; jobsRemoved: number } {
  const drop = new Set(urls);
  const result = { dossiersRemoved: [] as CachedDossier[], linksRemoved: 0, jobsRemoved: 0 };
  if (!drop.size) return result;
  db.transaction(() => {
    const row = db.prepare('SELECT attachment_urls, cached_dossiers FROM tenders WHERE id = ?').get(tenderId) as
      { attachment_urls: string | null; cached_dossiers: string | null } | undefined;
    if (!row) return;
    const links = safeJsonParse<unknown[]>(row.attachment_urls, []);
    const dossiers = safeJsonParse<CachedDossier[]>(row.cached_dossiers, []);
    const keptLinks = links.filter(u => typeof u !== 'string' || !drop.has(u));
    const keptDossiers = dossiers.filter(d => !d.originalUrl || !drop.has(d.originalUrl));
    result.linksRemoved = links.length - keptLinks.length;
    result.dossiersRemoved = dossiers.filter(d => !keptDossiers.includes(d));
    db.prepare('UPDATE tenders SET attachment_urls = ?, cached_dossiers = ? WHERE id = ?').run(
      JSON.stringify(keptLinks),
      JSON.stringify(keptDossiers),
      tenderId
    );
    const deleteJob = db.prepare('DELETE FROM document_ingest_jobs WHERE tender_id = ? AND url = ?');
    for (const url of drop) result.jobsRemoved += deleteJob.run(tenderId, url).changes;
    refreshTenderDocFetchStatus(tenderId);
  })();
  return result;
}

/**
 * Clears what was built from a tender's files (document text, Summary, quick brief, gap report and
 * chat corpus) and queues its remaining saved files to be read again, so all of it is rebuilt from
 * the tender's own files only. Passed or slimmed tenders are cleared but not re-read.
 */
export function resetTenderDocumentText(tenderIds: string[]): { reset: number; requeued: number } {
  const out = { reset: 0, requeued: 0 };
  const clear = db.prepare(
    `UPDATE tenders SET extracted_text = '', structured_summary = NULL, summary_source_chars = NULL,
            bid_brief = NULL, gap_report = NULL, updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`
  );
  const read = db.prepare('SELECT cached_dossiers, pipeline_status, slimmed_at FROM tenders WHERE id = ?');
  const requeue = db.prepare(
    `INSERT INTO document_ingest_jobs (id, tender_id, url, label, priority, max_attempts, status, attempts, next_retry_at)
     VALUES (?, ?, ?, ?, 20, 3, 'pending', 0, CURRENT_TIMESTAMP)
     ON CONFLICT(tender_id, url) DO UPDATE SET status = 'pending', attempts = 0, next_retry_at = CURRENT_TIMESTAMP,
       lease_until = NULL, last_error = NULL, defer_reason = NULL
     WHERE document_ingest_jobs.status != 'processing'`
  );
  const dropChat = [
    db.prepare('DELETE FROM tender_chat_chunks WHERE tender_id = ?'),
    db.prepare('DELETE FROM tender_chat_corpus WHERE tender_id = ?')
  ];
  db.transaction(() => {
    for (const id of tenderIds) {
      if (!clear.run(id).changes) continue;
      out.reset++;
      for (const stmt of dropChat) stmt.run(id);
      const row = read.get(id) as
        { cached_dossiers: string | null; pipeline_status: string | null; slimmed_at: string | null } | undefined;
      if (!row || row.slimmed_at || row.pipeline_status === 'Passed') continue;
      for (const dossier of safeJsonParse<CachedDossier[]>(row.cached_dossiers, [])) {
        if (!dossier.originalUrl) continue;
        out.requeued += requeue.run(
          `job-${crypto.randomUUID()}`,
          id,
          dossier.originalUrl,
          dossier.label ?? null
        ).changes;
      }
      refreshTenderDocFetchStatus(id);
    }
  })();
  return out;
}
