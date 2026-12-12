import fs from 'fs';
import path from 'path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { db, initDatabase, DATA_DIR, DOSSIERS_DIR, safeJsonParse } from '../../src/server/db/index.js';
import {
  enqueueDocumentJobs,
  getJobsForTender,
  pruneAlreadyCachedPendingJobs
} from '../../src/server/db/repositories/ingestJobsRepo.js';
import { buildSppraDownloadUrl } from '../../src/server/services/sppraClient.js';
import { applyEpadsFileCleanup, planEpadsFileCleanup } from '../../src/server/services/epadsFileCleanup.js';
import { applyDocumentResultToTender } from '../../src/server/services/documentApply.js';
import { getTenderById } from '../../src/server/db/repositories/tendersRepo.js';
import type { DocumentExtractionResult } from '../../src/server/services/documentExtractor.js';

const ID = 't-epads-clean-1';
const TRASHED = 't-epads-clean-2';
const CLEAN = 't-epads-clean-3';
const OLD_URL = buildSppraDownloadUrl(768628, 'f2dd3acb-e49a-4dc7-9e87-63a080b1a90b240919114403296', 'SBD');
const OWN_URL = buildSppraDownloadUrl(8987505, '1b2f6c1e-6a5d-4f0e-9c3e-7d8e1a2b3c4d261203101530412', 'SBD');
const trashDir = () => path.join(DATA_DIR, 'test-template-trash');
const quarantine = () => path.join(DATA_DIR, 'quarantine-test');

function insertTender(id: string, dossiers: object[], attachments: string[] = []) {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, reference_no, direct_url,
       publish_date, closing_date, pipeline_status, ingestion_status, attachment_urls, cached_dossiers, domain_tracks,
       matched_keywords, extracted_text, structured_summary, summary_source_chars, bid_brief)
     VALUES (?, ?, 'sppra', 'SPPRA', 'Supply of solar panels for schools', 'Works', ?, 'https://portalsindh.eprocure.gov.pk/#/',
       '2026-12-04T09:00:00.000Z', '2099-01-15T09:00:00.000Z', 'New Opportunity', 'ready', ?, ?, '[]', '[]',
       'Call Deposit Receipt for auction', '{"source":"documents"}', 40, '{"tenderFee":"1000"}')`
  ).run(id, id, `EPADS-${id}`, JSON.stringify(attachments), JSON.stringify(dossiers));
}

const dossier = (id: string, file: string, url: string) => ({
  label: 'SBD',
  localPath: `/api/dossiers/${id}/${file}`,
  originalUrl: url,
  mimeType: 'application/pdf'
});

describe('EPADS foreign-file cleanup', () => {
  const cleanup = () => {
    db.prepare(`DELETE FROM document_ingest_jobs WHERE tender_id LIKE 't-epads-clean-%'`).run();
    db.prepare(`DELETE FROM tenders WHERE id LIKE 't-epads-clean-%'`).run();
    for (const dir of [path.join(DOSSIERS_DIR, ID), trashDir(), quarantine()]) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
  });
  afterEach(cleanup);

  it('plans, quarantines wrong files and resets text built from them', () => {
    fs.mkdirSync(path.join(DOSSIERS_DIR, ID), { recursive: true });
    fs.writeFileSync(path.join(DOSSIERS_DIR, ID, 'old.pdf'), 'other tender');
    fs.writeFileSync(path.join(DOSSIERS_DIR, ID, 'own.pdf'), '%PDF own');
    insertTender(ID, [dossier(ID, 'old.pdf', OLD_URL), dossier(ID, 'own.pdf', OWN_URL)], [OLD_URL, OWN_URL]);
    enqueueDocumentJobs(ID, [{ url: OLD_URL }, { url: OWN_URL }]);
    db.prepare(`UPDATE document_ingest_jobs SET status = 'done' WHERE tender_id = ?`).run(ID);
    // A tender whose wrong file the earlier start-up purge already moved to the trash.
    insertTender(TRASHED, []);
    fs.mkdirSync(path.join(trashDir(), TRASHED), { recursive: true });
    fs.writeFileSync(path.join(trashDir(), TRASHED, 'notice.jpg'), 'cnic');
    insertTender(CLEAN, [], [OWN_URL]);

    const plan = planEpadsFileCleanup(trashDir());
    expect(plan.tenders.map(t => t.id).sort()).toEqual([ID, TRASHED]);
    expect(plan).toMatchObject({ foreignLinks: 1, foreignFiles: 1, trashedFiles: 1, textResets: 2 });
    // Planning changes nothing.
    expect(fs.existsSync(path.join(DOSSIERS_DIR, ID, 'old.pdf'))).toBe(true);

    const result = applyEpadsFileCleanup(plan, quarantine());
    expect(result).toMatchObject({
      filesMoved: 1,
      trashedFilesMoved: 1,
      linksRemoved: 1,
      jobsRemoved: 1,
      textReset: 2,
      filesRequeued: 1
    });
    expect(fs.existsSync(path.join(quarantine(), ID, 'old.pdf'))).toBe(true);
    expect(fs.existsSync(path.join(quarantine(), 'from-startup-purge', TRASHED, 'notice.jpg'))).toBe(true);
    expect(fs.existsSync(trashDir())).toBe(false);
    expect(fs.existsSync(path.join(DOSSIERS_DIR, ID, 'own.pdf'))).toBe(true);
    expect(fs.existsSync(result.manifestPath!)).toBe(true);

    const row = db
      .prepare(
        'SELECT attachment_urls, cached_dossiers, extracted_text, structured_summary, bid_brief FROM tenders WHERE id = ?'
      )
      .get(ID) as Record<string, string | null>;
    expect(safeJsonParse<string[]>(row.attachment_urls, [])).toEqual([OWN_URL]);
    expect(safeJsonParse<{ originalUrl: string }[]>(row.cached_dossiers, []).map(d => d.originalUrl)).toEqual([
      OWN_URL
    ]);
    expect(row).toMatchObject({ extracted_text: '', structured_summary: null, bid_brief: null });
    expect(getJobsForTender(ID).map(j => [j.url, j.status])).toEqual([[OWN_URL, 'pending']]);

    // The re-queued file is read again: start-up pruning keeps jobs of tenders with no stored text.
    expect(pruneAlreadyCachedPendingJobs()).toBe(0);
    expect(getJobsForTender(ID)[0].status).toBe('pending');

    // The untouched tender keeps its text.
    const clean = db.prepare('SELECT extracted_text FROM tenders WHERE id = ?').get(CLEAN) as {
      extracted_text: string;
    };
    expect(clean.extracted_text).not.toBe('');
  });

  it('never takes the quick brief or search text from a file that is not this tender’s document', () => {
    insertTender(ID, []);
    db.prepare(`UPDATE tenders SET bid_brief = NULL, extracted_text = '' WHERE id = ?`).run(ID);
    const base = {
      referenceNo: null,
      organization: '',
      title: '',
      closingDateISO: null,
      closingDateFormatted: 'Not Available',
      estimatedValue: null,
      summaryScope: '',
      isCorrigendum: false,
      extractionMethod: 'local_text_ai',
      confidence: 'low',
      docType: 'other',
      scopeText: '',
      isCancellation: false,
      anchoredDeadlines: [],
      canAutoExpire: false,
      needsVision: false,
      textChars: 400,
      bidBrief: { tenderFee: 'Rs. 5,000' }
    } as unknown as DocumentExtractionResult;

    applyDocumentResultToTender(
      getTenderById(ID)!,
      {
        ...base,
        extractedText:
          'NATIONAL BANK OF PAKISTAN PAY ORDER No. 0045123 Date 05-12-2026 Pay to the Director the sum of Rupees Two Lac Only'
      },
      { label: 'Pay Order' }
    );
    expect(getTenderById(ID)!.bid_brief).toBeNull();
    expect(
      (db.prepare('SELECT extracted_text FROM tenders WHERE id = ?').get(ID) as { extracted_text: string })
        .extracted_text
    ).toBe('');

    applyDocumentResultToTender(getTenderById(ID)!, {
      ...base,
      extractedText:
        'TENDER NOTICE. Sealed bids are invited for Supply of solar panels for schools. Bidding documents, ' +
        'specifications and bill of quantities are available. Closing date 21 December 2026. Bid security 2%.'
    });
    expect(getTenderById(ID)!.bid_brief).toMatchObject({ tenderFee: 'Rs. 5,000' });
    expect(
      (db.prepare('SELECT extracted_text FROM tenders WHERE id = ?').get(ID) as { extracted_text: string })
        .extracted_text
    ).toContain('Supply of solar panels');
  });
});
