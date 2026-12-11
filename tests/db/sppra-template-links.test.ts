import fs from 'fs';
import path from 'path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { db, initDatabase, DOSSIERS_DIR, safeJsonParse } from '../../src/server/db/index.js';
import { enqueueDocumentJobs, getJobsForTender } from '../../src/server/db/repositories/ingestJobsRepo.js';
import {
  reconcileStaleTenderDocFetchStatuses,
  refreshTenderDocFetchStatus
} from '../../src/server/db/repositories/ingestJobStatusRepo.js';
import { purgeSppraTemplateNoticeLinks, TRASH_DIR } from '../../src/server/services/dossierMaintenance.js';
import { buildSppraDownloadUrl } from '../../src/server/services/sppraClient.js';

const ID = 't-sppra-template-1';
const TEMPLATE_URL = buildSppraDownloadUrl(
  768648,
  'ae8ebf4f-2393-4222-8fa5-04aaaa4efc42240919114634645',
  'Tender Notice'
);
const REAL_URL = buildSppraDownloadUrl(
  9006712,
  '34838510-93e5-4383-81bc-9e10f09d3cec261211022430172',
  'Standard Bidding Document'
);

function insertTender(id: string, portalId: string, attachments: string[], dossiers: object[]) {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, closing_date,
       pipeline_status, ingestion_status, attachment_urls, cached_dossiers, domain_tracks, matched_keywords)
     VALUES (?, ?, ?, 'Portal', 'Supply of solar panels', 'Works', 'https://portalsindh.eprocure.gov.pk/#/?pdid=1',
       '2099-01-15T09:00:00.000Z', 'New Opportunity', 'ready', ?, ?, '[]', '[]')`
  ).run(id, id, portalId, JSON.stringify(attachments), JSON.stringify(dossiers));
}

const docStatus = (id: string) =>
  (db.prepare('SELECT doc_fetch_status FROM tenders WHERE id = ?').get(id) as { doc_fetch_status: string })
    .doc_fetch_status;

describe('SPPRA template links and doc_fetch_status', () => {
  const cleanup = () => {
    db.prepare(`DELETE FROM document_ingest_jobs WHERE tender_id LIKE 't-sppra-template-%'`).run();
    db.prepare(`DELETE FROM tenders WHERE id LIKE 't-sppra-template-%'`).run();
    fs.rmSync(path.join(DOSSIERS_DIR, ID), { recursive: true, force: true });
    fs.rmSync(path.join(TRASH_DIR, 'sppra-template-links'), { recursive: true, force: true });
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
  });
  afterEach(cleanup);

  it('removes template links, their jobs and saved files, keeps real documents', () => {
    fs.mkdirSync(path.join(DOSSIERS_DIR, ID), { recursive: true });
    fs.writeFileSync(path.join(DOSSIERS_DIR, ID, 'SPPRA_X_Tender-Notice-1.jpg'), 'wrong file');
    fs.writeFileSync(path.join(DOSSIERS_DIR, ID, 'SPPRA_X_Bidding-Document-1.pdf'), '%PDF real');
    insertTender(
      ID,
      'sppra',
      [TEMPLATE_URL],
      [
        {
          label: 'Tender Notice',
          localPath: `/api/dossiers/${ID}/SPPRA_X_Tender-Notice-1.jpg`,
          originalUrl: TEMPLATE_URL
        },
        { label: 'SBD', localPath: `/api/dossiers/${ID}/SPPRA_X_Bidding-Document-1.pdf`, originalUrl: REAL_URL }
      ]
    );
    enqueueDocumentJobs(ID, [{ url: TEMPLATE_URL }, { url: REAL_URL }]);
    db.prepare(`UPDATE document_ingest_jobs SET status = 'failed' WHERE tender_id = ? AND url = ?`).run(
      ID,
      TEMPLATE_URL
    );
    db.prepare(`UPDATE document_ingest_jobs SET status = 'done' WHERE tender_id = ? AND url = ?`).run(ID, REAL_URL);
    refreshTenderDocFetchStatus(ID);
    expect(docStatus(ID)).toBe('partial');

    expect(purgeSppraTemplateNoticeLinks()).toEqual({ tenders: 1, jobs: 1, files: 1 });

    const row = db.prepare('SELECT attachment_urls, cached_dossiers FROM tenders WHERE id = ?').get(ID) as {
      attachment_urls: string;
      cached_dossiers: string;
    };
    expect(safeJsonParse<string[]>(row.attachment_urls, [])).toEqual([]);
    expect(safeJsonParse<{ originalUrl: string }[]>(row.cached_dossiers, []).map(d => d.originalUrl)).toEqual([
      REAL_URL
    ]);
    expect(getJobsForTender(ID).map(j => j.url)).toEqual([REAL_URL]);
    expect(docStatus(ID)).toBe('complete');
    expect(fs.existsSync(path.join(TRASH_DIR, 'sppra-template-links', ID, 'SPPRA_X_Tender-Notice-1.jpg'))).toBe(true);
    expect(fs.existsSync(path.join(DOSSIERS_DIR, ID, 'SPPRA_X_Bidding-Document-1.pdf'))).toBe(true);

    // Idempotent on the next start-up.
    expect(purgeSppraTemplateNoticeLinks()).toEqual({ tenders: 0, jobs: 0, files: 0 });
  });

  it('does not call a tender complete when its finished jobs saved no file', () => {
    const id = 't-sppra-template-undp';
    insertTender(id, 'undp', [], []);
    enqueueDocumentJobs(id, [{ url: 'https://procurement-notices.undp.org/view_negotiation.cfm?nego_id=1' }]);
    db.prepare(`UPDATE document_ingest_jobs SET status = 'done' WHERE tender_id = ?`).run(id);
    expect(refreshTenderDocFetchStatus(id)).toBe('none');

    db.prepare(`UPDATE tenders SET doc_fetch_status = 'complete' WHERE id = ?`).run(id);
    reconcileStaleTenderDocFetchStatuses();
    expect(docStatus(id)).toBe('none');
  });
});
