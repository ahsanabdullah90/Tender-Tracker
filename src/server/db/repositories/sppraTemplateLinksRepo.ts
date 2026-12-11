import { db, safeJsonParse } from '../connection.js';
import type { CachedDossier } from '../../../shared/types.js';
import { refreshTenderDocFetchStatus } from './ingestJobStatusRepo.js';

export interface RemovedTemplateLinks {
  tendersTouched: number;
  jobsRemoved: number;
  linksRemoved: number;
  /** Saved files that came from a template link; the caller moves them off disk. */
  dossiersRemoved: { tenderId: string; dossier: CachedDossier }[];
}

/**
 * Strips SPPRA listing "template" links (see `isSppraTemplateNoticeUrl`) from tenders: their
 * `attachment_urls`, the `cached_dossiers` entries saved from them, and their ingest jobs, then
 * recomputes `doc_fetch_status`. Idempotent; the predicate is passed in to keep the layer order.
 */
export function removeSppraTemplateLinks(isTemplateUrl: (url: string) => boolean): RemovedTemplateLinks {
  const result: RemovedTemplateLinks = { tendersTouched: 0, jobsRemoved: 0, linksRemoved: 0, dossiersRemoved: [] };
  const tenders = db
    .prepare(
      `SELECT id, attachment_urls, cached_dossiers FROM tenders
       WHERE attachment_urls LIKE '%downloadportalfilebyguid%' OR cached_dossiers LIKE '%downloadportalfilebyguid%'
          OR id IN (SELECT tender_id FROM document_ingest_jobs WHERE url LIKE '%downloadportalfilebyguid%')`
    )
    .all() as { id: string; attachment_urls: string | null; cached_dossiers: string | null }[];
  const jobs = db
    .prepare(`SELECT id, tender_id, url FROM document_ingest_jobs WHERE url LIKE '%downloadportalfilebyguid%'`)
    .all() as { id: string; tender_id: string; url: string }[];

  const updateRow = db.prepare('UPDATE tenders SET attachment_urls = ?, cached_dossiers = ? WHERE id = ?');
  const deleteJob = db.prepare('DELETE FROM document_ingest_jobs WHERE id = ?');

  db.transaction(() => {
    const touched = new Set<string>();
    for (const job of jobs) {
      if (!isTemplateUrl(job.url)) continue;
      result.jobsRemoved += deleteJob.run(job.id).changes;
      touched.add(job.tender_id);
    }
    for (const row of tenders) {
      const urls = safeJsonParse<string[]>(row.attachment_urls, []);
      const dossiers = safeJsonParse<CachedDossier[]>(row.cached_dossiers, []);
      const keptUrls = urls.filter(u => typeof u !== 'string' || !isTemplateUrl(u));
      const keptDossiers = dossiers.filter(d => !d.originalUrl || !isTemplateUrl(d.originalUrl));
      if (keptUrls.length === urls.length && keptDossiers.length === dossiers.length) continue;
      result.linksRemoved += urls.length - keptUrls.length;
      for (const d of dossiers) {
        if (!keptDossiers.includes(d)) result.dossiersRemoved.push({ tenderId: row.id, dossier: d });
      }
      updateRow.run(JSON.stringify(keptUrls), JSON.stringify(keptDossiers), row.id);
      touched.add(row.id);
    }
    for (const id of touched) refreshTenderDocFetchStatus(id);
    result.tendersTouched = touched.size;
  })();
  return result;
}
