import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { daysFromNow, uploadFolder } from '../setup/dates.js';
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import * as ocrSvc from '../../src/server/services/ocrService.js';
import {
  db,
  initDatabase,
  DOSSIERS_DIR,
  getAllTenders,
  getTenderById,
  getJobsForTender,
  getExpiredUnreviewedTenderIds,
  setAppSetting,
  backfillExistingTenderDocumentJobs,
  requeueFailedJobs,
  pruneOldDailyVisionCounters,
  DETAIL_DISCOVER_LABEL,
  DETAIL_REFRESH_LABEL,
  acceptAlert,
  listAlerts
} from '../../src/server/db/index.js';
import { processAndSaveTender } from '../../src/server/scrapers/ingestPipeline.js';
import { configureCrawlerPorts, resetCrawlerPorts } from '../../src/server/scrapers/crawlerDeps.js';
import { scanState } from '../../src/server/scrapers/scanState.js';
import { orderDocumentCandidates } from '../../src/server/scrapers/ingest/ingestDocuments.js';
import { addProgressListener, removeProgressListener } from '../../src/server/scrapers/crawlerEngine.js';
import {
  processDocumentQueue,
  drainDocumentQueue,
  recoverFailedSppraDocumentJobs
} from '../../src/server/runtime/ingestWorker.js';
import { buildSppraDownloadUrl } from '../../src/server/services/sppraClient.js';
import { applyRescanToExistingTender } from '../../src/server/scrapers/ingest/ingestRescan.js';
import {
  defaultNetworkMonitor,
  resetNetworkMonitorForTests,
  checkNetworkHealth
} from '../../src/server/services/networkMonitor.js';
import { beginScanBudget, endScanBudget } from '../../src/server/services/ingestBudget.js';
import { findSubmissionDeadlines } from '../../src/server/services/documentFieldExtractor.js';
import { PORTAL_DEFINITIONS } from '../../src/server/domain/portalList.js';
import { createApp } from '../../server.js';
import { makePdf, FILLER } from '../fixtures/documents/buildFixtures.js';

const DAY = 86400000;
// A CMS upload folder from the last few days, so the "inferred publish date" stays recent whenever the suite runs.
const UP = uploadFolder();
const YEAR = new Date().getFullYear();
const pktDate = (offsetDays: number) => {
  const d = new Date(Date.now() + offsetDays * DAY + 5 * 3600000);
  return `${String(d.getUTCDate()).padStart(2, '0')}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${d.getUTCFullYear()}`;
};
const noticePdf = (deadlineOffsetDays: number, extra: string[] = []) =>
  makePdf([...FILLER, ...extra, `Last date for submission of bids: ${pktDate(deadlineOffsetDays)} at 11:00 AM`]);

const portal = () => PORTAL_DEFINITIONS.find(p => p.id === 'pseb')!;
const tracks = [
  {
    id: 'track-it',
    name: 'IT & Software',
    positive_keywords: ['servers', 'laptops'],
    negative_keywords: ['cctv'],
    is_active: 1
  },
  {
    id: 'track-solar',
    name: 'Solar & Clean Energy',
    positive_keywords: ['solar', 'inverter'],
    negative_keywords: [],
    is_active: 1
  }
];

/** Mock downloader: serves a buffer per URL (or fails), writing it into the tender's dossier folder. */
function serveDocuments(files: Record<string, Buffer | Error>) {
  configureCrawlerPorts({
    downloadAndCacheDossier: vi.fn().mockImplementation(async (tenderId: string, url: string, label?: string) => {
      const body = files[url];
      if (!body) return null;
      if (body instanceof Error) throw body;
      const name = path.basename(new URL(url).pathname);
      const dir = path.resolve(DOSSIERS_DIR, tenderId);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.resolve(dir, name), body);
      const mimeType = /\.jpe?g$/i.test(name) ? 'image/jpeg' : 'application/pdf';
      return {
        label: label || name,
        localPath: `/api/dossiers/${tenderId}/${name}`,
        originalUrl: url,
        mimeType,
        sha256: `sha-${name}`,
        sizeBytes: body.length
      };
    })
  });
}

describe('Phase 3: ingest flow, scan budget and background document worker', () => {
  beforeEach(() => {
    initDatabase();
    for (const t of ['document_ingest_jobs', 'corrigendum_logs', 'pipeline_audit_logs', 'tenders', 'deleted_tenders'])
      db.prepare(`DELETE FROM ${t}`).run();
    db.prepare(`DELETE FROM app_settings WHERE key LIKE 'ingest_%'`).run();
    setAppSetting('gemini_api_key', '');
    scanState.reset();
    resetCrawlerPorts();
  });

  afterEach(() => {
    resetCrawlerPorts();
    endScanBudget();
    scanState.reset();
    resetNetworkMonitorForTests();
    vi.restoreAllMocks();
  });

  it('orders documents: corrigendum first, then primary documents, capped at 10 regular files while keeping corrigenda', () => {
    const urls = orderDocumentCandidates({
      directUrl: 'https://x.pk/listing',
      attachmentUrls: [
        'https://x.pk/boq.xlsx',
        'https://x.pk/RFP.pdf',
        'https://x.pk/Corrigendum-1.pdf',
        'https://x.pk/a.pdf',
        'https://x.pk/b.pdf',
        'https://x.pk/c.pdf',
        'https://x.pk/d.pdf',
        'https://x.pk/e.pdf',
        'https://x.pk/f.pdf',
        'https://x.pk/g.pdf',
        'https://x.pk/h.pdf',
        'https://x.pk/i.pdf',
        'https://x.pk/Addendum-2.pdf',
        'https://x.pk/RFP.pdf'
      ]
    });
    expect(urls[0]).toBe('https://x.pk/Corrigendum-1.pdf');
    expect(urls[1]).toBe('https://x.pk/Addendum-2.pdf');
    expect(urls[2]).toBe('https://x.pk/RFP.pdf');
    // 10 total non-corrigendum slots (RFP + 9 others) plus both corrigenda/addenda = 12, or at least both corrigenda retained
    expect(urls).toContain('https://x.pk/Corrigendum-1.pdf');
    expect(urls).toContain('https://x.pk/Addendum-2.pdf');
    expect(urls.length).toBeLessThanOrEqual(12);
    expect(urls.filter(u => !/corrigendum|addendum/i.test(u)).length).toBeLessThanOrEqual(10);
  });

  it('filters non-downloadable .html/.aspx links out of document candidates while retaining /pdf?file= and ?wpdmdl=', () => {
    const urls = orderDocumentCandidates({
      directUrl: 'https://bpptwo.vdc.services:5451/Tenders',
      attachmentUrls: [
        'https://bpptwo.vdc.services:9446/Reports/Works/BiddingDocumentWorks.html?id=101',
        'https://bpptwo.vdc.services:9446/Reports/GoodsProcurement/NITDocument.html?id=101',
        'https://epms.ppra.gov.pk/public/tenders/pdf?file=notice.pdf',
        'https://fde.gov.pk/?wpdmdl=5521',
        'https://bpptwo.vdc.services:9446/Images/BOQManual/real-boq.pdf'
      ]
    });
    expect(urls).toEqual([
      'https://epms.ppra.gov.pk/public/tenders/pdf?file=notice.pdf',
      'https://fde.gov.pk/?wpdmdl=5521',
      'https://bpptwo.vdc.services:9446/Images/BOQManual/real-boq.pdf'
    ]);
  });

  describe('ingest', () => {
    it("reads an undated tender's document locally before insert and records provenance (no Gemini)", async () => {
      const vision = vi.spyOn(ocrSvc, 'extractTenderFromImage');
      const url = `https://techdestination.com/wp-content/uploads/${UP.path}/RFP-Servers.pdf`;
      serveDocuments({ [url]: noticePdf(12, ['Tender No. PSEB/IT/2026-15']) });

      const res = await processAndSaveTender(
        { title: 'Supply of Rack Servers', organization: 'PSEB', directUrl: url },
        portal(),
        tracks
      );
      expect(res.isNew).toBe(true);
      const t = getAllTenders()[0];
      expect(t.closing_date).not.toBeNull();
      expect(t.deadline_source).toBe('primary_doc');
      expect(t.deadline_confidence).toBe('high');
      expect(t.doc_fetch_status).toBe('complete');
      expect(t.reference_no).toBe('PSEB/IT/2026-15');
      expect(t.cached_dossiers).toHaveLength(1);
      expect(t.publish_date).toBe(UP.lastDay); // upload-folder fallback, not "today"
      expect(vision).not.toHaveBeenCalled();
    });

    it('rejects and suppresses when the document deadline has clearly passed', async () => {
      const url = 'https://techdestination.com/wp-content/uploads/2026/09/RFP-Laptops.pdf';
      serveDocuments({ [url]: noticePdf(-20) });
      const res = await processAndSaveTender(
        { title: 'Supply of Laptops', organization: 'PSEB', directUrl: url },
        portal(),
        tracks
      );
      expect(res.isNew).toBe(false);
      expect(getAllTenders()).toHaveLength(0);
      expect((db.prepare('SELECT COUNT(*) c FROM deleted_tenders').get() as any).c).toBe(1);
    });

    it('a corrigendum that moves the deadline earlier waits in Alerts, is flagged, not deleted, and survives retention', async () => {
      const rfp = 'https://x.pk/uploads/RFP-Servers.pdf';
      const corr = 'https://x.pk/uploads/Corrigendum-Servers.pdf';
      serveDocuments({
        [rfp]: noticePdf(20),
        [corr]: makePdf([
          'CORRIGENDUM',
          ...FILLER,
          `The last date for submission of bids is revised to ${pktDate(-1)} at 11:00 AM`
        ])
      });
      const res = await processAndSaveTender(
        {
          title: 'Supply of Rack Servers',
          organization: 'PSEB',
          directUrl: 'https://x.pk/tenders/1',
          closingDate: new Date(Date.now() + 20 * DAY).toISOString(),
          attachmentUrls: [rfp, corr]
        },
        portal(),
        tracks
      );
      // Dated, not a direct document: nothing read before insert, both queued
      expect(res.isNew).toBe(true);
      const id = getAllTenders()[0].id;
      expect(getJobsForTender(id)).toHaveLength(2);

      await processDocumentQueue(5);
      const t = getTenderById(id)!;
      expect(t).not.toBeNull();
      expect(t.needs_review).toBe(1);
      expect(t.review_reason).toMatch(/^deadline_moved_earlier/);
      // The earlier date waits in Alerts (one alert, its deadline line) until accepted.
      expect(new Date(t.closing_date!).getTime()).toBeGreaterThan(Date.now());
      const alerts = listAlerts({ status: 'pending', tenderId: id });
      expect(alerts).toHaveLength(1);
      expect(alerts[0].changes.find(c => c.field === 'closing_date')?.new_iso).toBeTruthy();
      expect(getExpiredUnreviewedTenderIds(0, 100)).not.toContain(id);
    });

    it('queues documents whose upfront download fails, then the worker recovers them', async () => {
      const url = `https://x.pk/uploads/${UP.path}/Notice-Servers.pdf`;
      serveDocuments({ [url]: new Error('ETIMEDOUT') });
      await processAndSaveTender(
        { title: 'Supply of Rack Servers', organization: 'PSEB', directUrl: url },
        portal(),
        tracks
      );
      const id = getAllTenders()[0].id;
      expect(getTenderById(id)!.doc_fetch_status).toBe('pending');
      expect(getJobsForTender(id)[0].status).toBe('pending');

      serveDocuments({ [url]: noticePdf(9) });
      const report = await processDocumentQueue(5);
      expect(report.completed).toBe(1);
      const t = getTenderById(id)!;
      expect(t.doc_fetch_status).toBe('complete');
      expect(t.closing_date).not.toBeNull();
      expect(t.deadline_source).toBe('primary_doc');
    });

    it('the scan time budget sends documents to the background queue', async () => {
      setAppSetting('ingest_upfront_time_budget_sec', '0');
      const budget = beginScanBudget();
      const url = `https://x.pk/uploads/${UP.path}/Notice-Laptops.pdf`;
      const download = vi.fn();
      configureCrawlerPorts({ downloadAndCacheDossier: download });
      await processAndSaveTender(
        { title: 'Supply of Laptops', organization: 'PSEB', directUrl: url },
        portal(),
        tracks
      );
      expect(download).not.toHaveBeenCalled();
      expect(budget.documentsDeferred).toBe(1);
      expect(getAllTenders()[0].doc_fetch_status).toBe('pending');
    });

    it('the scan Vision budget defers scanned notices to the worker', async () => {
      setAppSetting('gemini_api_key', 'test-key');
      setAppSetting('ingest_vision_calls_per_scan', '0');
      const budget = beginScanBudget();
      const vision = vi.spyOn(ocrSvc, 'extractTenderFromImage');
      const url = `https://x.pk/uploads/${UP.path}/notice-servers.jpg`;
      serveDocuments({ [url]: Buffer.from('jpeg') });
      await processAndSaveTender(
        { title: 'Supply of Rack Servers', organization: 'PSEB', directUrl: url },
        portal(),
        tracks
      );
      expect(vision).not.toHaveBeenCalled();
      expect(budget.visionDeferred).toBe(1);
      const t = getAllTenders()[0];
      expect(t.cached_dossiers).toHaveLength(1);
      expect(getJobsForTender(t.id)).toHaveLength(1);
    });

    it('re-scores tracks from the document scope: a specific listing gains no track from its documents, and an ignore word only in the documents removes none (MATCH-9)', async () => {
      const url = `https://x.pk/uploads/${UP.path}/RFP-Servers.pdf`;
      serveDocuments({
        [url]: noticePdf(10, ['Scope of Work: supply of rack servers with rooftop solar panels and inverter backup'])
      });
      await processAndSaveTender(
        { title: 'Supply of Rack Servers', organization: 'PSEB', directUrl: url },
        portal(),
        tracks
      );
      // Solar panels met only in the documents of a server tender are incidental: no Solar track.
      expect(getAllTenders()[0].domain_tracks).toEqual(['IT & Software']);

      db.prepare('DELETE FROM tenders').run();
      const url2 = `https://x.pk/uploads/${UP.path}/RFP-Laptops.pdf`;
      serveDocuments({
        [url2]: noticePdf(10, ['Scope of Work: supply of laptops and solar inverter with CCTV cameras'])
      });
      await processAndSaveTender(
        { title: 'Supply of Laptops and Solar Inverter', organization: 'PSEB', directUrl: url2 },
        portal(),
        tracks
      );
      const t = getAllTenders()[0];
      // "cctv" is an IT ignore word, but ignore words are checked in the title only.
      expect(t.domain_tracks).toEqual(expect.arrayContaining(['IT & Software', 'Solar & Clean Energy']));
    });

    it('B6b: an old upload folder rejects only when no document could be read', async () => {
      const unreadable = 'https://x.pk/wp-content/uploads/2025/01/Old-Servers.jpg';
      serveDocuments({ [unreadable]: Buffer.from('jpeg') });
      expect(
        (
          await processAndSaveTender(
            { title: `Supply of Rack Servers ${YEAR}`, organization: 'PSEB', directUrl: unreadable },
            portal(),
            tracks
          )
        ).isNew
      ).toBe(false);

      const readable = 'https://x.pk/wp-content/uploads/2025/01/Template-Laptops.pdf';
      serveDocuments({ [readable]: noticePdf(15) });
      expect(
        (
          await processAndSaveTender(
            { title: `Supply of Laptops ${YEAR}`, organization: 'PSEB', directUrl: readable },
            portal(),
            tracks
          )
        ).isNew
      ).toBe(true);
    });

    it('B6b: a scanned old upload is kept when only Claude Vision can read it, and rejected when Gemini Vision is switched off (SCR-2)', async () => {
      const scanned = 'https://x.pk/wp-content/uploads/2025/01/Old-Servers.jpg';
      const ingestScanned = async (title: string) => {
        serveDocuments({ [scanned]: Buffer.from('jpeg') });
        return (await processAndSaveTender({ title, organization: 'PSEB', directUrl: scanned }, portal(), tracks))
          .isNew;
      };
      vi.spyOn(ocrSvc, 'extractTenderFromImage').mockResolvedValue(null);
      setAppSetting('ingest_vision_calls_per_scan', '0');
      beginScanBudget();
      try {
        setAppSetting('anthropic_api_key', 'sk-ant-vision-only');
        expect(await ingestScanned(`Supply of Rack Servers ${YEAR}`)).toBe(true);

        db.prepare('DELETE FROM tenders').run();
        db.prepare('DELETE FROM deleted_tenders').run();
        setAppSetting('anthropic_api_key', null);
        setAppSetting('gemini_api_key', 'test-key');
        setAppSetting('text_ai_tool_models', JSON.stringify({ vision_ocr: { enabled: false } }));
        expect(await ingestScanned(`Supply of Rack Servers ${YEAR + 1}`)).toBe(false);
      } finally {
        setAppSetting('anthropic_api_key', null);
        setAppSetting('text_ai_tool_models', null);
      }
    });
  });

  describe('worker', () => {
    const queueDatedTender = async (title: string, url: string) => {
      await processAndSaveTender(
        {
          title,
          organization: 'PSEB',
          directUrl: `https://x.pk/tenders/${encodeURIComponent(title)}`,
          attachmentUrls: [url],
          closingDate: null,
          publishDate: new Date().toISOString().slice(0, 10)
        },
        portal(),
        tracks
      );
    };

    it('auto-expires an unreviewed tender when a recovered document shows the deadline passed', async () => {
      const url = `https://x.pk/uploads/${UP.path}/RFP-Servers.pdf`;
      serveDocuments({ [url]: new Error('ECONNRESET') });
      await queueDatedTender('Supply of Rack Servers', url);
      const id = getAllTenders()[0].id;

      serveDocuments({ [url]: noticePdf(-3) });
      const report = await processDocumentQueue(5);
      expect(report.expired).toBe(1);
      expect(getTenderById(id)).toBeNull();
      expect(db.prepare('SELECT 1 FROM deleted_tenders WHERE id = ?').get(id)).toBeDefined();
    });

    it('never auto-expires a bookmarked tender; flags it instead of deleting', async () => {
      const url = `https://x.pk/uploads/${UP.path}/RFP-Laptops.pdf`;
      serveDocuments({ [url]: new Error('ECONNRESET') });
      await queueDatedTender('Supply of Laptops', url);
      const id = getAllTenders()[0].id;
      db.prepare('UPDATE tenders_ps SET is_bookmarked = 1 WHERE id = ?').run(id);

      serveDocuments({ [url]: noticePdf(-3) });
      await processDocumentQueue(5);
      expect(getTenderById(id)).not.toBeNull();
    });

    it('skips while a scan is running', async () => {
      scanState.setScanningForTest(true);
      expect((await processDocumentQueue(5)).skipped).toBe('scan_running');
    });

    it('defers scanned documents when the daily Vision budget is spent, without using an attempt', async () => {
      setAppSetting('gemini_api_key', 'test-key');
      setAppSetting('ingest_vision_calls_per_day', '0');
      const url = `https://x.pk/uploads/${UP.path}/notice-servers.jpg`;
      serveDocuments({ [url]: new Error('ETIMEDOUT') });
      await queueDatedTender('Supply of Rack Servers', url);
      const id = getAllTenders()[0].id;

      serveDocuments({ [url]: Buffer.from('jpeg') });
      const report = await processDocumentQueue(5);
      expect(report.deferred).toBe(1);
      const job = getJobsForTender(id)[0];
      expect(job.status).toBe('pending');
      expect(job.attempts).toBe(0);
      expect(job.last_error).toMatch(/Vision budget/);
    });
  });

  describe('API', () => {
    const app = createApp();

    it('PATCH /review confirms a flagged tender', async () => {
      db.prepare(
        `
        INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url, needs_review, review_reason)
        VALUES ('t-flag', 't-flag', 'Flagged', 'Org', 'pseb', 'PSEB', 'https://x.pk/1', 1, 'deadline_moved_earlier: a → b')
      `
      ).run();
      expect((await request(app).patch('/api/tenders/t-flag/review').send({ action: 'nope' })).status).toBe(400);
      const res = await request(app).patch('/api/tenders/t-flag/review').send({ action: 'confirm' });
      expect(res.status).toBe(200);
      expect(res.body.tender.needs_review).toBe(0);
      expect(res.body.tender.review_reason).toBeNull();
      expect((await request(app).patch('/api/tenders/missing/review').send({ action: 'confirm' })).status).toBe(404);
    });

    it('POST /retry-documents re-queues failed downloads', async () => {
      const url = `https://x.pk/uploads/${UP.path}/RFP-Servers.pdf`;
      serveDocuments({ [url]: new Error('ECONNRESET') });
      await processAndSaveTender(
        {
          title: 'Supply of Rack Servers',
          organization: 'PSEB',
          directUrl: 'https://x.pk/t/9',
          attachmentUrls: [url],
          closingDate: new Date(Date.now() + 9 * DAY).toISOString()
        },
        portal(),
        tracks
      );
      const id = getAllTenders()[0].id;
      db.prepare(`UPDATE document_ingest_jobs SET status = 'failed', attempts = 3 WHERE tender_id = ?`).run(id);
      db.prepare(`UPDATE tenders SET doc_fetch_status = 'failed' WHERE id = ?`).run(id);

      scanState.setScanningForTest(true); // keep the kicked worker from running during the assertion
      const res = await request(app).post(`/api/tenders/${id}/retry-documents`);
      expect(res.status).toBe(200);
      expect(res.body.requeued).toBe(1);
      expect(res.body.tender.doc_fetch_status).toBe('pending');
      expect(getJobsForTender(id)[0].attempts).toBe(0);
    });

    it('P1-1: backfills existing direct-document and attachment_urls tenders and queues attachments on duplicate re-scan', async () => {
      db.prepare(
        `
        INSERT INTO tenders (
          id, canonical_id, reference_no, title, organization, portal_id, portal_name, direct_url,
          closing_date, closing_date_formatted, pipeline_status, doc_fetch_status, cached_dossiers, attachment_urls
        ) VALUES
          ('t-legacy-pdf', 't-legacy-pdf', 'REF-LEG-1', 'Supply of Rack Servers Legacy', 'PSEB', 'pseb', 'PSEB', 'https://x.pk/uploads/${UP.path}/legacy.pdf', ?, '25 Nov 2026', 'New Opportunity', 'none', '[]', '[]'),
          ('t-legacy-html', 't-legacy-html', 'REF-LEG-2', 'Supply of Solar Panels Legacy', 'PSEB', 'pseb', 'PSEB', 'https://x.pk/tenders/2', ?, '25 Nov 2026', 'New Opportunity', 'none', '[]', '[]')
      `
      ).run(new Date(Date.now() + 10 * DAY).toISOString(), new Date(Date.now() + 10 * DAY).toISOString());

      // 1. Backfill catches the direct-document row
      const backfilled = backfillExistingTenderDocumentJobs();
      expect(backfilled).toBe(1);
      expect(getJobsForTender('t-legacy-pdf')).toHaveLength(1);
      expect(getTenderById('t-legacy-pdf')?.doc_fetch_status).toBe('pending');

      // 2. Re-scanning the HTML-listing duplicate with attachments attaches & queues them
      const attUrl = `https://x.pk/uploads/${UP.path}/solar-rfp.pdf`;
      await processAndSaveTender(
        {
          referenceNo: 'REF-LEG-2',
          title: 'Supply of Solar Panels Legacy',
          organization: 'PSEB',
          directUrl: 'https://x.pk/tenders/2',
          attachmentUrls: [attUrl],
          closingDate: new Date(Date.now() + 10 * DAY).toISOString()
        },
        portal(),
        tracks
      );

      const updatedHtml = getTenderById('t-legacy-html')!;
      expect(updatedHtml.attachment_urls).toEqual([attUrl]);
      expect(updatedHtml.doc_fetch_status).toBe('pending');
      expect(getJobsForTender('t-legacy-html').map(j => j.url)).toEqual([attUrl]);

      // 3. requeueFailedJobs also enqueues unqueued attachment_urls
      db.prepare(`DELETE FROM document_ingest_jobs WHERE tender_id = 't-legacy-html'`).run();
      db.prepare(`UPDATE tenders SET doc_fetch_status = 'none' WHERE id = 't-legacy-html'`).run();
      expect(requeueFailedJobs('t-legacy-html')).toBe(1);
      expect(getJobsForTender('t-legacy-html')).toHaveLength(1);
    });

    it('P1-4: flags needs_review when a duplicate re-scan reports an earlier calendar-day deadline', async () => {
      const initialClose = new Date(Date.now() + 12 * DAY).toISOString();
      const earlierClose = new Date(Date.now() + 6 * DAY).toISOString();

      await processAndSaveTender(
        {
          referenceNo: 'REF-EARLIER-01',
          title: 'Supply of Enterprise Laptops',
          organization: 'PSEB',
          directUrl: 'https://x.pk/tenders/earlier',
          closingDate: initialClose
        },
        portal(),
        tracks
      );

      const saved = getAllTenders()[0];
      expect(saved.needs_review).toBe(0);

      // Re-scan with an earlier calendar day
      const dupRes = await processAndSaveTender(
        {
          referenceNo: 'REF-EARLIER-01',
          title: 'Supply of Enterprise Laptops',
          organization: 'PSEB',
          directUrl: 'https://x.pk/tenders/earlier',
          closingDate: earlierClose
        },
        portal(),
        tracks
      );

      expect(dupRes.isNew).toBe(false);
      const after = getTenderById(saved.id)!;
      expect(after.closing_date).toBe(initialClose); // does not drag deadline backwards silently
      expect(after.needs_review).toBe(1);
      expect(after.review_reason).toMatch(/^deadline_moved_earlier:/);
    });

    it('P2-4: stages tender during upfront fetch and deletes staging row when B6 rejects', async () => {
      const url = 'https://x.pk/uploads/2026/10/expired-staging.pdf';
      let observedStatusDuringFetch: string | undefined;
      configureCrawlerPorts({
        downloadAndCacheDossier: vi.fn().mockImplementation(async (tenderId: string) => {
          const row = db.prepare('SELECT ingestion_status FROM tenders WHERE id = ?').get(tenderId) as
            { ingestion_status: string } | undefined;
          observedStatusDuringFetch = row?.ingestion_status;
          // Also verify Inbox getAllTenders() hides the staging row while fetch is in flight
          expect(getAllTenders()).toHaveLength(0);
          const dir = path.resolve(DOSSIERS_DIR, tenderId);
          fs.mkdirSync(dir, { recursive: true });
          const buf = noticePdf(-5);
          fs.writeFileSync(path.join(dir, 'expired.pdf'), buf);
          return {
            label: 'Notice',
            localPath: `/api/dossiers/${tenderId}/expired.pdf`,
            originalUrl: url,
            mimeType: 'application/pdf',
            sha256: 'abc',
            sizeBytes: buf.length
          };
        })
      });

      const res = await processAndSaveTender(
        { title: 'Supply of Rack Servers', organization: 'PSEB', directUrl: url },
        portal(),
        tracks
      );
      expect(observedStatusDuringFetch).toBe('staging');
      expect(res.isNew).toBe(false);
      const remaining = (db.prepare('SELECT count(*) as c FROM tenders').get() as { c: number }).c;
      expect(remaining).toBe(0);
    });

    it('P2-6, P2-7, P2-8: extracts new submission phrasings, prunes old daily vision counters, and updates ingest budgets via API', async () => {
      // P2-6
      const d1 = findSubmissionDeadlines('Date of bid submission: 28-11-2026 at 02:30 PM');
      const d2 = findSubmissionDeadlines('Submission of bids: 29-11-2026 by 11:00 AM');
      const d3 = findSubmissionDeadlines('Dropped in the tender box on or before 30-11-2026');
      expect(d1).toHaveLength(1);
      expect(d2).toHaveLength(1);
      expect(d3).toHaveLength(1);

      // P2-7
      setAppSetting('ingest_vision_calls_2025-01-01', '42');
      setAppSetting('ingest_vision_calls_2099-12-31', '5');
      setAppSetting('ai_keyword_calls_2025-01-01', '12');
      setAppSetting('ai_keyword_calls_2099-12-31', '3');
      setAppSetting('ai_keyword_calls_per_day', '30');
      expect(pruneOldDailyVisionCounters(7)).toBeGreaterThanOrEqual(2);
      const oldRow = db.prepare(`SELECT value FROM app_settings WHERE key = 'ingest_vision_calls_2025-01-01'`).get();
      const futureRow = db.prepare(`SELECT value FROM app_settings WHERE key = 'ingest_vision_calls_2099-12-31'`).get();
      const oldKwRow = db.prepare(`SELECT value FROM app_settings WHERE key = 'ai_keyword_calls_2025-01-01'`).get();
      const futureKwRow = db.prepare(`SELECT value FROM app_settings WHERE key = 'ai_keyword_calls_2099-12-31'`).get();
      const kwCapRow = db.prepare(`SELECT value FROM app_settings WHERE key = 'ai_keyword_calls_per_day'`).get();
      expect(oldRow).toBeUndefined();
      expect(futureRow).toBeDefined();
      expect(oldKwRow).toBeUndefined();
      expect(futureKwRow).toBeDefined();
      expect(kwCapRow).toBeDefined();

      // P2-8
      const postRes = await request(app).post('/api/system/ingest-budgets').send({
        upfrontTimeBudgetSec: 180,
        maxFileMb: 30,
        visionCallsPerScan: 15,
        visionCallsPerDay: 80
      });
      expect(postRes.status).toBe(200);
      expect(postRes.body.budgets).toMatchObject({
        upfrontTimeBudgetSec: 180,
        maxFileMb: 30,
        visionCallsPerScan: 15,
        visionCallsPerDay: 80
      });

      const getRes = await request(app).get('/api/system/ingest-budgets');
      expect(getRes.status).toBe(200);
      expect(getRes.body.upfrontTimeBudgetSec).toBe(180);
    });
  });

  describe('Audit Fixes: A1, A5, F4, F2, B8', () => {
    it('A1: undated tender older than 14 days re-scanned keeps stage, notes and dossiers', async () => {
      const url = 'https://x.pk/tenders/undated-laptop-tender';
      const item = { title: 'Procurement of Core Laptops', organization: 'PSEB', directUrl: url };
      const res1 = await processAndSaveTender(item, portal(), tracks);
      expect(res1.isNew).toBe(true);

      const tender = getAllTenders()[0];
      // Simulate age > 14 days, pipeline stage Under Review, custom notes, and a cached dossier
      db.prepare(
        `
        UPDATE tenders_ps
        SET pipeline_status = 'Under Review',
            status_notes = 'Important evaluation notes',
            created_at = datetime('now', '-20 days'),
            cached_dossiers = ?
        WHERE id = ?
      `
      ).run(
        JSON.stringify([
          {
            label: 'Original Doc',
            localPath: '/api/dossiers/1/doc.pdf',
            originalUrl: url,
            mimeType: 'application/pdf',
            sha256: 'abc',
            sizeBytes: 100
          }
        ]),
        tender.id
      );

      // Re-scan of the same item
      const res2 = await processAndSaveTender(item, portal(), tracks);
      expect(res2.isNew).toBe(false);

      const after = getTenderById(tender.id)!;
      expect(after.pipeline_status).toBe('Under Review');
      expect(after.status_notes).toBe('Important evaluation notes');
      expect(after.cached_dossiers).toHaveLength(1);
      expect(after.cached_dossiers[0].label).toBe('Original Doc');
    });

    it('A5: earlier date flags for review, later date logs corrigendum', async () => {
      const url = 'https://x.pk/tenders/dated-server-tender';
      const res1 = await processAndSaveTender(
        {
          title: 'Procurement of Edge Servers',
          organization: 'PSEB',
          directUrl: url,
          closingDate: daysFromNow(10, 10)
        },
        portal(),
        tracks
      );
      expect(res1.isNew).toBe(true);
      const tenderId = getAllTenders()[0].id;

      // Re-scan with later date (extension)
      const res2 = await processAndSaveTender(
        {
          title: 'Procurement of Edge Servers',
          organization: 'PSEB',
          directUrl: url,
          closingDate: daysFromNow(20, 10)
        },
        portal(),
        tracks
      );
      expect(res2.isNew).toBe(false);
      expect(res2.hasCorrigendum).toBe(true);
      // The later date waits in Alerts; accepting it writes it into the tender.
      expect(getTenderById(tenderId)!.closing_date).toBe(daysFromNow(10, 10));
      expect(getTenderById(tenderId)!.has_corrigendum).toBe(1);
      const [proposal] = listAlerts({ status: 'pending', tenderId });
      expect(proposal.change_type).toBe('deadline_extension');
      acceptAlert(proposal.id);
      expect(getTenderById(tenderId)!.closing_date).toBe(daysFromNow(20, 10));

      // Re-scan with earlier date
      const res3 = await processAndSaveTender(
        {
          title: 'Procurement of Edge Servers',
          organization: 'PSEB',
          directUrl: url,
          closingDate: daysFromNow(5, 10)
        },
        portal(),
        tracks
      );
      expect(res3.isNew).toBe(false);
      const flagged = getTenderById(tenderId)!;
      // Stored date should remain unchanged
      expect(flagged.closing_date).toBe(daysFromNow(20, 10));
      expect(flagged.needs_review).toBe(1);
      expect(flagged.review_reason).toContain('earlier');
    });

    it('F4: suppressed tender returns with later future deadline', async () => {
      const url = 'https://x.pk/tenders/suppressed-tender';
      // First scan with past date
      const res1 = await processAndSaveTender(
        {
          title: 'Old Servers RFP 2026',
          organization: 'PSEB',
          directUrl: url,
          closingDate: '2026-10-15T10:00:00.000Z'
        },
        portal(),
        tracks
      );
      expect(res1.isNew).toBe(false);

      // Verify it was suppressed in deleted_tenders
      const deleted = db.prepare('SELECT * FROM deleted_tenders WHERE id LIKE ?').all('%pseb%') as any[];
      expect(deleted.length).toBeGreaterThanOrEqual(1);

      // Now tender returns with an extended future deadline
      const res2 = await processAndSaveTender(
        {
          title: 'Old Servers RFP 2026',
          organization: 'PSEB',
          directUrl: url,
          closingDate: daysFromNow(30, 10)
        },
        portal(),
        tracks
      );
      expect(res2.isNew).toBe(true);
      const unsuppressed = getAllTenders().find(t => t.title.includes('Old Servers'));
      expect(unsuppressed).toBeDefined();
      expect(unsuppressed?.closing_date).toBe(daysFromNow(30, 10));
    });

    it('MATCH-3 / F2: generic title held as awaiting_scope; worker releases on matching PDF and drops on non-matching with reason = no-track-match', async () => {
      // Ensure only IT & Software track is active
      db.prepare(`DELETE FROM domain_tracks`).run();
      db.prepare(
        `
        INSERT INTO domain_tracks (id, name, positive_keywords, negative_keywords, is_active)
        VALUES ('track-it', 'IT & Software', '["servers", "laptops"]', '["cctv"]', 1)
      `
      ).run();

      const matchDocUrl = `https://x.pk/uploads/${UP.path}/Notice-Generic-1.pdf`;
      const noMatchDocUrl = `https://x.pk/uploads/${UP.path}/Notice-Generic-2.pdf`;

      serveDocuments({
        [matchDocUrl]: noticePdf(10, ['Scope of Work: Supply of enterprise rack servers']),
        [noMatchDocUrl]: noticePdf(10, ['Scope of Work: Agricultural livestock feed and cattle fodder'])
      });

      // Item 1: No track match from title, has attachment
      const res1 = await processAndSaveTender(
        {
          title: 'Tender Notice No 101',
          organization: 'PSEB',
          directUrl: 'https://x.pk/tenders/101',
          attachmentUrls: [matchDocUrl]
        },
        portal(),
        tracks
      );
      expect(res1.isNew).toBe(false);
      expect(res1.awaitingScope).toBe(true);

      // Tender is stored as awaiting_scope
      const held = db
        .prepare(`SELECT * FROM tenders_ps AS tenders WHERE ingestion_status = 'awaiting_scope'`)
        .all() as any[];
      expect(held.length).toBe(1);
      const heldId = held[0].id;

      // Item 2: No track match from title, has non-matching attachment
      const res2 = await processAndSaveTender(
        {
          title: 'Tender Notice No 102',
          organization: 'PSEB',
          directUrl: 'https://x.pk/tenders/102',
          attachmentUrls: [noMatchDocUrl]
        },
        portal(),
        tracks
      );
      expect(res2.awaitingScope).toBe(true);

      // Run document queue worker
      await processDocumentQueue(5);

      // Item 1 should have been released to ready and assigned IT & Software track
      const released = getTenderById(heldId);
      expect(released).not.toBeNull();
      expect(released?.ingestion_status).toBe('ready');
      expect(released?.domain_tracks).toContain('IT & Software');

      // Item 2 should have been purged and suppressed with reason = 'no-track-match' (MATCH-3)
      const held2 = db.prepare(`SELECT * FROM tenders_ps AS tenders WHERE title = 'Tender Notice No 102'`).get();
      expect(held2).toBeUndefined();
      const deletedRecord = db
        .prepare(`SELECT reason FROM deleted_tenders WHERE reason = 'no-track-match'`)
        .all() as any[];
      expect(deletedRecord.length).toBeGreaterThan(0);
    });

    it('SCR-1: an unmatched listing with a specific title is filtered out without being held or downloaded', async () => {
      const docUrl = `https://x.pk/uploads/${UP.path}/RFP-Fodder.pdf`;
      const download = vi.fn();
      configureCrawlerPorts({ downloadAndCacheDossier: download });
      const item = {
        title: 'Supply of Agricultural Livestock Feed and Cattle Fodder',
        organization: 'PSEB',
        directUrl: 'https://x.pk/tenders/fodder-201',
        attachmentUrls: [docUrl]
      };

      const res = await processAndSaveTender(item, portal(), tracks);
      expect(res.matched).toBe(false);
      expect(res.awaitingScope).toBeFalsy();
      expect(download).not.toHaveBeenCalled();
      expect(db.prepare(`SELECT COUNT(*) AS c FROM tenders`).get()).toEqual({ c: 0 });
      expect(db.prepare(`SELECT COUNT(*) AS c FROM document_ingest_jobs`).get()).toEqual({ c: 0 });
      // Still visible on the Filtered out list.
      expect(db.prepare(`SELECT COUNT(*) AS c FROM filtered_tenders WHERE title = ?`).get(item.title)).toEqual({
        c: 1
      });

      // A re-scan of the same listing queues nothing either.
      const again = await processAndSaveTender(item, portal(), tracks);
      expect(again.awaitingScope).toBeFalsy();
      expect(db.prepare(`SELECT COUNT(*) AS c FROM document_ingest_jobs`).get()).toEqual({ c: 0 });
    });

    it('SCR-1: a held tender with a specific title queues no new documents on re-scan', async () => {
      db.prepare(
        `INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url, ingestion_status, doc_fetch_status)
         VALUES ('held-specific', 'held-specific', 'Supply of Agricultural Livestock Feed and Cattle Fodder', 'PSEB', 'pseb', 'PSEB', 'https://x.pk/tenders/held', 'awaiting_scope', 'pending')`
      ).run();
      const res = applyRescanToExistingTender(
        getTenderById('held-specific')!,
        {
          title: 'Supply of Agricultural Livestock Feed and Cattle Fodder',
          organization: 'PSEB',
          directUrl: 'https://x.pk/tenders/held',
          attachmentUrls: [`https://x.pk/uploads/${UP.path}/New-Fodder.pdf`]
        },
        portal(),
        [`https://x.pk/uploads/${UP.path}/New-Fodder.pdf`],
        { trustListingDeadline: true }
      );
      expect(res.awaitingScope).toBe(false);
      expect(getJobsForTender('held-specific')).toHaveLength(0);
    });

    it('DOC-9 / B8: timed-out download on old folder does not suppress', async () => {
      // CMS upload folder about 6 months old (older than the 90-day undated limit). The title names the current
      // year so the "only prior years" rule does not decide this case, whatever month the suite runs in.
      const oldFolder = uploadFolder(180).path;
      const url = `https://x.pk/wp-content/uploads/${oldFolder}/rfp.pdf`;
      serveDocuments({ [url]: new Error('ETIMEDOUT: Connection timed out') });

      const res = await processAndSaveTender(
        {
          title: `Procurement of High-End Workstations and Servers ${YEAR}`,
          organization: 'PSEB',
          directUrl: url
        },
        portal(),
        tracks
      );

      // Because download timed out, nothing is known about content, so it should NOT be suppressed
      expect(res.isNew).toBe(true);
      const tender = getAllTenders().find(t => t.direct_url === url);
      expect(tender).toBeDefined();
      expect(tender?.doc_fetch_status).toBe('pending');
      expect(getJobsForTender(tender!.id).length).toBe(1);
      const suppressed = db.prepare('SELECT 1 FROM deleted_tenders WHERE id = ?').get(tender?.id);
      expect(suppressed).toBeUndefined();
    });

    it('finalizes awaiting_scope tender when a remaining job fails permanently (queues 3rd PDF first, else deletes as no-track-match)', async () => {
      db.prepare(`DELETE FROM domain_tracks`).run();
      db.prepare(
        `
        INSERT INTO domain_tracks (id, name, positive_keywords, negative_keywords, is_active)
        VALUES ('track-it', 'IT & Software', '["servers", "laptops"]', '[]', 1)
      `
      ).run();

      const nonMatchPdf = `https://x.pk/uploads/${UP.path}/Notice-Unrelated.pdf`;
      const failingPdf = `https://x.pk/uploads/${UP.path}/Corrupted-Doc.pdf`;
      const thirdMatchPdf = `https://x.pk/uploads/${UP.path}/Third-Annex.pdf`;

      serveDocuments({
        [nonMatchPdf]: noticePdf(10, ['Scope of Work: Agricultural cattle fodder']),
        [failingPdf]: new Error('HTTP 500'),
        [thirdMatchPdf]: noticePdf(10, ['Scope of Work: Supply of rack servers'])
      });

      // 1. With a 3rd unqueued downloadable PDF: failing the 2nd job enqueues the 3rd PDF
      const resWith3 = await processAndSaveTender(
        {
          title: 'Tender Notice No 303',
          organization: 'PSEB',
          directUrl: 'https://x.pk/tenders/303',
          attachmentUrls: [nonMatchPdf, failingPdf, thirdMatchPdf]
        },
        portal(),
        tracks
      );
      expect(resWith3.awaitingScope).toBe(true);
      const idWith3 = (db.prepare(`SELECT id FROM tenders WHERE title = 'Tender Notice No 303'`).get() as any).id;
      db.prepare(`UPDATE document_ingest_jobs SET max_attempts = 1 WHERE tender_id = ? AND url = ?`).run(
        idWith3,
        failingPdf
      );

      await processDocumentQueue(5);
      // After nonMatchPdf succeeded and failingPdf permanently failed, thirdMatchPdf was queued
      const jobsAfterFail = getJobsForTender(idWith3);
      expect(jobsAfterFail.some(j => j.url === thirdMatchPdf && j.status === 'pending')).toBe(true);
      // Next worker run reads thirdMatchPdf and releases tender
      await processDocumentQueue(5);
      expect(getTenderById(idWith3)?.ingestion_status).toBe('ready');

      // 2. With only 2 attachments (1 non-matching PDF + 1 permanently failing PDF): tender is deleted as no-track-match
      const resWith2 = await processAndSaveTender(
        {
          title: 'Tender Notice No 304',
          organization: 'PSEB',
          directUrl: 'https://x.pk/tenders/304',
          attachmentUrls: [nonMatchPdf, failingPdf]
        },
        portal(),
        tracks
      );
      expect(resWith2.awaitingScope).toBe(true);
      const idWith2 = (db.prepare(`SELECT id FROM tenders WHERE title = 'Tender Notice No 304'`).get() as any).id;
      db.prepare(`UPDATE document_ingest_jobs SET max_attempts = 1 WHERE tender_id = ? AND url = ?`).run(
        idWith2,
        failingPdf
      );

      await processDocumentQueue(5);
      expect(getTenderById(idWith2)).toBeNull();
      const supRow = db.prepare(`SELECT reason FROM deleted_tenders WHERE id = ?`).get(idWith2) as
        { reason: string } | undefined;
      expect(supRow?.reason).toBe('no-track-match');
    });

    it('holds processDocumentQueue when degraded/offline, refunds attempts on transient errors, and defers upfront PDFs on degraded scans', async () => {
      // 1. Degraded network pauses background queue without claiming jobs or burning attempts
      defaultNetworkMonitor.configurePorts({
        probeEndpoint: vi.fn().mockResolvedValue({ ok: true, latencyMs: 2100 })
      });
      await processAndSaveTender(
        {
          title: 'Solar Microgrid Equipment Procurement',
          organization: 'Energy Dept',
          closingDate: new Date(Date.now() + 7 * DAY).toISOString(),
          directUrl: 'https://x.pk/tenders/solar-1',
          attachmentUrls: ['https://x.pk/uploads/solar-rfp.pdf']
        },
        portal(),
        tracks
      );

      const pausedReport = await processDocumentQueue(5);
      expect(pausedReport.skipped).toBe('network_unhealthy');
      expect(pausedReport.claimed).toBe(0);

      // 2. Undated tender on degraded network skips blocking upfront download and queues with pending status
      const undatedRes = await processAndSaveTender(
        {
          title: 'Solar Batteries Supply Framework',
          organization: 'Energy Dept',
          directUrl: 'https://x.pk/uploads/solar-batteries.pdf'
        },
        portal(),
        tracks
      );
      expect(undatedRes.isNew).toBe(true);
      const deferredTender = getAllTenders().find(t => t.direct_url === 'https://x.pk/uploads/solar-batteries.pdf');
      expect(deferredTender?.doc_fetch_status).toBe('pending');
      expect(getJobsForTender(deferredTender!.id)).toHaveLength(1);

      // 3. When online again, transient download error calls deferJob (attempts refunded to 0), whereas HTTP 404 calls failJob
      defaultNetworkMonitor.configurePorts({
        probeEndpoint: vi.fn().mockResolvedValue({ ok: true, latencyMs: 40 })
      });
      await checkNetworkHealth({ force: true });
      const transientUrl = 'https://x.pk/uploads/solar-rfp.pdf';
      configureCrawlerPorts({
        downloadAndCacheDossier: vi
          .fn()
          .mockImplementation(async (_tid: string, url: string, _lbl?: string, opts?: any) => {
            if (url === transientUrl) {
              opts?.onError?.(new Error('connect ETIMEDOUT 1.2.3.4:443'), { isTransientNetwork: true });
              return null;
            }
            opts?.onError?.(new Error('HTTP 404 loading file'), { isTransientNetwork: false });
            return null;
          })
      });

      const workerReport = await processDocumentQueue(5);
      expect(workerReport.deferred).toBe(1);
      expect(workerReport.failed).toBe(1);

      const transientTender = getAllTenders().find(t => t.direct_url === 'https://x.pk/tenders/solar-1')!;
      const transientJob = getJobsForTender(transientTender.id)[0];
      const deadJob = getJobsForTender(deferredTender!.id)[0];
      expect(transientJob.attempts).toBe(0);
      expect(transientJob.status).toBe('pending');
      expect(deadJob.attempts).toBe(1);
    });

    it('re-scan skips already-cached cached_dossiers URLs and queues only new attachments', async () => {
      const existingPdf = `https://x.pk/uploads/${UP.path}/already-have.pdf`;
      const newPdf = `https://x.pk/uploads/${UP.path}/corrigendum-new.pdf`;
      const future = new Date(Date.now() + 8 * DAY).toISOString();
      const item = {
        title: 'Supply of Rack Servers',
        organization: 'PSEB',
        directUrl: 'https://x.pk/tenders/rescan-dedup',
        closingDate: future,
        attachmentUrls: [existingPdf]
      };

      await processAndSaveTender(item, portal(), tracks);
      const t = getAllTenders()[0];
      serveDocuments({ [existingPdf]: noticePdf(8) });
      await processDocumentQueue(5);
      expect(getTenderById(t.id)?.doc_fetch_status).toBe('complete');

      // Re-scan with the exact same URL: must NOT re-queue or flip status back to pending
      await processAndSaveTender(item, portal(), tracks);
      expect(getJobsForTender(t.id)).toHaveLength(1);
      expect(getJobsForTender(t.id)[0].status).toBe('done');
      expect(getTenderById(t.id)?.doc_fetch_status).toBe('complete');

      // Re-scan with a newly added attachment: queues only the new URL
      await processAndSaveTender({ ...item, attachmentUrls: [existingPdf, newPdf] }, portal(), tracks);
      const jobs = getJobsForTender(t.id);
      expect(jobs).toHaveLength(2);
      expect(jobs.find(j => j.url === newPdf)?.status).toBe('pending');
    });

    it('queues epms_ppra detail-page discovery, discovers PDFs via worker, and defers transient detail errors', async () => {
      const epmsPortal = PORTAL_DEFINITIONS.find(p => p.id === 'epms_ppra')!;
      const detailUrl = 'https://epms.ppra.gov.pk/public/tenders/tender-details/TS0000099999E';
      const pdfUrl = 'https://epms.ppra.gov.pk/pdf?file=dGVuZGVyL3NvbGFyLWJpZC5wZGY=';

      await processAndSaveTender(
        {
          referenceNo: 'TS0000099999E',
          title: 'Supply of Solar Panels and Inverters',
          organization: 'Federal PPRA',
          directUrl: detailUrl,
          closingDate: new Date(Date.now() + 10 * DAY).toISOString(),
          attachmentUrls: []
        },
        epmsPortal,
        tracks
      );

      const saved = getAllTenders()[0];
      expect(saved.doc_fetch_status).toBe('pending');
      const queued = getJobsForTender(saved.id);
      expect(queued).toHaveLength(1);
      expect(queued[0].label).toBe(DETAIL_DISCOVER_LABEL);

      // 1. Transient error on detail HTML defers without burning attempts
      const htmlSpy = vi.fn().mockRejectedValueOnce(new Error('Connection timed out'));
      const bufSpy = vi.fn().mockResolvedValueOnce(noticePdf(10));
      const restoreDetailPorts = configureCrawlerPorts({
        fetchHtml: htmlSpy,
        fetchFileBuffer: bufSpy
      });
      try {
        const deferredReport = await processDocumentQueue(5);
        expect(deferredReport.deferred).toBe(1);
        expect(getJobsForTender(saved.id)[0].attempts).toBe(0);

        // Reset retry window and succeed on next run
        db.prepare(
          `UPDATE document_ingest_jobs SET next_retry_at = datetime('now', '-1 minute') WHERE tender_id = ?`
        ).run(saved.id);
        htmlSpy.mockResolvedValueOnce(
          `<html><body><a href="/pdf?file=dGVuZGVyL3NvbGFyLWJpZC5wZGY=">Bidding Doc</a></body></html>`
        );

        const okReport = await processDocumentQueue(5);
        expect(okReport.completed).toBe(1);
        const after = getTenderById(saved.id)!;
        expect(after.doc_fetch_status).toBe('complete');
        expect(after.cached_dossiers).toHaveLength(1);
        expect(after.attachment_urls).toContain(pdfUrl);
        expect(bufSpy).toHaveBeenCalledWith(pdfUrl);
      } finally {
        restoreDetailPorts();
      }
    });

    it('processes distinct tenders concurrently while keeping per-tender job order sequential (corrigendum before RFP)', async () => {
      const orderByTender: string[] = [];
      const corrUrl = `https://x.pk/uploads/${UP.path}/Corrigendum-1.pdf`;
      const rfpUrl = `https://x.pk/uploads/${UP.path}/RFP-Servers.pdf`;
      const otherUrl = `https://x.pk/uploads/${UP.path}/Other-Laptops.pdf`;

      await processAndSaveTender(
        {
          title: 'Supply of Rack Servers Cluster',
          organization: 'PSEB',
          directUrl: 'https://x.pk/t/seq-1',
          closingDate: new Date(Date.now() + 5 * DAY).toISOString(),
          attachmentUrls: [rfpUrl, corrUrl]
        },
        portal(),
        tracks
      );
      await processAndSaveTender(
        {
          title: 'Supply of Laptops Batch',
          organization: 'PSEB',
          directUrl: 'https://x.pk/t/seq-2',
          closingDate: new Date(Date.now() + 6 * DAY).toISOString(),
          attachmentUrls: [otherUrl]
        },
        portal(),
        tracks
      );

      configureCrawlerPorts({
        downloadAndCacheDossier: vi.fn().mockImplementation(async (tenderId: string, url: string) => {
          if (url === corrUrl || url === rfpUrl) orderByTender.push(url);
          const dir = path.resolve(DOSSIERS_DIR, tenderId);
          fs.mkdirSync(dir, { recursive: true });
          const name = path.basename(url);
          const buf = noticePdf(6);
          fs.writeFileSync(path.join(dir, name), buf);
          return {
            label: name,
            localPath: `/api/dossiers/${tenderId}/${name}`,
            originalUrl: url,
            mimeType: 'application/pdf',
            sha256: `sha-${name}`,
            sizeBytes: buf.length
          };
        })
      });

      const report = await processDocumentQueue(10, 3);
      expect(report.completed).toBe(3);
      expect(orderByTender).toEqual([corrUrl, rfpUrl]);
    });

    it('drainDocumentQueue drains ready jobs across batches, emits documents_updated, and pauses if a scan starts (OPS-4)', async () => {
      const events: string[] = [];
      const listener = (_s: any, ev?: string) => {
        if (ev) events.push(ev);
      };
      addProgressListener(listener);

      try {
        for (let i = 1; i <= 3; i++) {
          const url = `https://x.pk/uploads/${UP.path}/batch-servers-${i}.pdf`;
          await processAndSaveTender(
            {
              title: `Supply of Rack Servers Batch ${i}`,
              organization: 'PSEB',
              directUrl: `https://x.pk/t/batch-${i}`,
              closingDate: new Date(Date.now() + (i + 2) * DAY).toISOString(),
              attachmentUrls: [url]
            },
            portal(),
            tracks
          );
        }
        serveDocuments({
          [`https://x.pk/uploads/${UP.path}/batch-servers-1.pdf`]: noticePdf(3),
          [`https://x.pk/uploads/${UP.path}/batch-servers-2.pdf`]: noticePdf(4),
          [`https://x.pk/uploads/${UP.path}/batch-servers-3.pdf`]: noticePdf(5)
        });

        const drained = await drainDocumentQueue({ maxBatches: 5, batchSize: 2, concurrency: 2 });
        expect(drained.completed).toBe(3);
        expect(events).toContain('documents_updated');
        expect(scanState.getDocQueue()?.isFetching).toBe(false);
        expect(scanState.getDocQueue()?.readyPending).toBe(0);

        // OPS-4: refuses to start draining while a scan is active
        scanState.setScanningForTest(true);
        const skipped = await drainDocumentQueue();
        expect(skipped.skipped).toBe('scan_running');
      } finally {
        scanState.setScanningForTest(false);
        removeProgressListener(listener);
      }
    });

    it('falls back to SPPRA pdid published documents when listing documentId fails with permanent EPADS Base-64 error and recovers pre-existing failed rows', async () => {
      db.prepare(`DELETE FROM domain_tracks`).run();
      db.prepare(
        `
        INSERT INTO domain_tracks (id, name, positive_keywords, negative_keywords, is_active)
        VALUES ('track-solar', 'Solar & Clean Energy', '["solar", "inverter"]', '[]', 1)
      `
      ).run();

      const sppraPortal = PORTAL_DEFINITIONS.find(p => p.id === 'sppra')!;
      const brokenListingUrl = buildSppraDownloadUrl(768301, 'guid-broken-listing', 'Tender Notice');
      const realPublishedUrl = buildSppraDownloadUrl(8981479, 'guid-real-sbd', 'Standard Bidding Document');
      const solarPdf = noticePdf(14, ['Scope of Work: Supply and installation of 250KW solar energy inverter system']);

      const origFetch = global.fetch;
      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          data: [
            {
              dmS_FileID: 8981479,
              dmS_FileGUID: 'guid-real-sbd',
              documentTemplateName: 'Standard Bidding Document',
              isCorrigendum: 0
            }
          ]
        })
      }) as any;

      configureCrawlerPorts({
        downloadAndCacheDossier: vi
          .fn()
          .mockImplementation(async (tenderId: string, url: string, label?: string, opts?: any) => {
            if (url === brokenListingUrl) {
              const err: Error & { permanent?: boolean } = new Error(
                'SPPRA DMS returned empty file payload for file ID 768301: The input is not a valid Base-64 string'
              );
              err.permanent = true;
              opts?.onError?.(err, { isTransientNetwork: false });
              return null;
            }
            if (url === realPublishedUrl) {
              const dir = path.resolve(DOSSIERS_DIR, tenderId);
              fs.mkdirSync(dir, { recursive: true });
              const fileName = 'SPPRA_SBD.pdf';
              fs.writeFileSync(path.resolve(dir, fileName), solarPdf);
              return {
                label: label || 'Standard Bidding Document',
                localPath: `/api/dossiers/${tenderId}/${fileName}`,
                originalUrl: url,
                mimeType: 'application/pdf',
                sha256: 'sha-sppra-sbd',
                sizeBytes: solarPdf.length
              };
            }
            return null;
          })
      });

      try {
        // 1. Live failure during processDocumentQueue immediately fails attempt 1, fetches pdid docs, and next pass releases awaiting_scope tender
        const holdRes = await processAndSaveTender(
          {
            title: 'Notice Inviting Tender 847200',
            organization: 'Sindh Energy Dept',
            directUrl: 'https://portalsindh.eprocure.gov.pk/#/?tender=EPADS-S-26110847200&pdid=717344',
            closingDate: new Date(Date.now() + 14 * DAY).toISOString(),
            attachmentUrls: [brokenListingUrl]
          },
          sppraPortal,
          tracks
        );
        expect(holdRes.awaitingScope).toBe(true);

        const heldTender = db.prepare(`SELECT id FROM tenders WHERE portal_id = 'sppra'`).get() as { id: string };
        const firstReport = await processDocumentQueue(5);
        expect(firstReport.failed).toBe(1);

        const jobsMid = getJobsForTender(heldTender.id);
        expect(jobsMid.find(j => j.url === brokenListingUrl)?.status).toBe('failed');
        expect(jobsMid.find(j => j.url === realPublishedUrl)?.status).toBe('pending');

        const secondReport = await processDocumentQueue(5);
        expect(secondReport.completed).toBe(1);
        const released = getTenderById(heldTender.id)!;
        expect(released.ingestion_status).toBe('ready');
        expect(released.domain_tracks).toContain('Solar & Clean Energy');

        // 2. Pre-existing failed SPPRA tender is recovered on startup by recoverFailedSppraDocumentJobs
        const preExistingUrl = buildSppraDownloadUrl(768302, 'guid-broken-2', 'Tender Notice');
        await processAndSaveTender(
          {
            title: 'Notice Inviting Tender 847201',
            organization: 'Sindh Works Dept',
            directUrl: 'https://portalsindh.eprocure.gov.pk/#/?tender=EPADS-S-26110847201&pdid=717345',
            closingDate: new Date(Date.now() + 14 * DAY).toISOString(),
            attachmentUrls: [preExistingUrl]
          },
          sppraPortal,
          tracks
        );
        const preTender = db.prepare(`SELECT id FROM tenders WHERE direct_url LIKE '%pdid=717345%'`).get() as {
          id: string;
        };
        db.prepare(
          `UPDATE document_ingest_jobs SET status = 'failed', attempts = 3, last_error = 'SPPRA DMS returned empty file payload for file ID 768302' WHERE tender_id = ?`
        ).run(preTender.id);
        db.prepare(`UPDATE tenders SET doc_fetch_status = 'failed' WHERE id = ?`).run(preTender.id);

        const recovered = await recoverFailedSppraDocumentJobs();
        expect(recovered).toBe(1);
        expect(getJobsForTender(preTender.id).some(j => j.url === realPublishedUrl && j.status === 'pending')).toBe(
          true
        );
      } finally {
        global.fetch = origFetch;
      }
    });

    it('re-checks detail page on corrigendum rescan even when dossiers exist, and downloads only new corrigendum', async () => {
      const epmsPortal = PORTAL_DEFINITIONS.find(p => p.id === 'epms_ppra')!;
      const detailUrl = 'https://epms.ppra.gov.pk/public/tenders/tender-details/99100';
      const origPdfUrl = 'https://epms.ppra.gov.pk/pdf?file=b3JpZy5wZGY=';
      const corrPdfUrl = 'https://epms.ppra.gov.pk/pdf?file=Y29ycmlnZW5kdW0ucGRm';

      await processAndSaveTender(
        {
          title: 'Supply of Rack Servers for Data Center',
          organization: 'Federal Ministry',
          directUrl: detailUrl,
          closingDate: new Date(Date.now() + 8 * DAY).toISOString()
        },
        epmsPortal,
        tracks
      );
      const saved = getAllTenders()[0];

      const htmlSpy = vi
        .fn()
        .mockResolvedValueOnce(`<html><body><a href="/pdf?file=b3JpZy5wZGY=">Notice</a></body></html>`)
        .mockResolvedValueOnce(
          `<html><body><a href="/pdf?file=b3JpZy5wZGY=">Notice</a><a href="/pdf?file=Y29ycmlnZW5kdW0ucGRm">Corrigendum Notice</a></body></html>`
        );
      const bufSpy = vi
        .fn()
        .mockResolvedValueOnce(noticePdf(8, ['Original NIT']))
        .mockResolvedValueOnce(noticePdf(18, ['Corrigendum Extension Notice']));

      const restorePorts = configureCrawlerPorts({ fetchHtml: htmlSpy, fetchFileBuffer: bufSpy });
      try {
        // Initial detail discovery fetches original PDF
        const first = await processDocumentQueue(5);
        expect(first.completed).toBe(1);
        const afterFirst = getTenderById(saved.id)!;
        expect(afterFirst.cached_dossiers).toHaveLength(1);
        expect(getJobsForTender(saved.id)[0].status).toBe('done');

        // Re-scan sees a corrigendum/extension: resets detail job to __detail_refresh__
        const rescan = applyRescanToExistingTender(
          afterFirst,
          {
            title: afterFirst.title,
            organization: afterFirst.organization,
            directUrl: detailUrl,
            closingDate: new Date(Date.now() + 18 * DAY).toISOString(),
            isCorrigendum: true
          },
          epmsPortal,
          [],
          { trustListingDeadline: true }
        );
        expect(rescan.hasCorrigendum).toBe(true);
        const queuedAfter = getJobsForTender(saved.id);
        expect(queuedAfter.some(j => j.label === DETAIL_REFRESH_LABEL && j.status === 'pending')).toBe(true);

        // Worker runs forceRefresh and downloads ONLY the newly added corrigendum PDF
        const second = await processDocumentQueue(5);
        expect(second.completed).toBe(1);
        const afterSecond = getTenderById(saved.id)!;
        expect(afterSecond.cached_dossiers).toHaveLength(2);
        expect(afterSecond.cached_dossiers.map(d => d.originalUrl)).toEqual([origPdfUrl, corrPdfUrl]);
        expect(bufSpy).toHaveBeenCalledTimes(2);
        expect(bufSpy).toHaveBeenLastCalledWith(corrPdfUrl);
      } finally {
        restorePorts();
      }
    });

    it('re-checks detail page for tracked/Watching tenders only after the 24h cooldown', async () => {
      const epmsPortal = PORTAL_DEFINITIONS.find(p => p.id === 'epms_ppra')!;
      const detailUrl = 'https://epms.ppra.gov.pk/public/tenders/tender-details/99200';
      await processAndSaveTender(
        {
          title: 'Supply of Rack Servers Phase 2',
          organization: 'Federal Ministry',
          directUrl: detailUrl,
          closingDate: new Date(Date.now() + 12 * DAY).toISOString()
        },
        epmsPortal,
        tracks
      );
      const saved = getAllTenders()[0];
      db.prepare(`UPDATE tenders_ps SET pipeline_status = 'Under Review' WHERE id = ?`).run(saved.id);
      // Mark initial detail job as done right now
      db.prepare(
        `UPDATE document_ingest_jobs SET status = 'done', next_retry_at = CURRENT_TIMESTAMP WHERE tender_id = ?`
      ).run(saved.id);

      // Re-scan immediately (within 24h): should NOT re-queue detail refresh
      const fresh = getTenderById(saved.id)!;
      applyRescanToExistingTender(
        fresh,
        {
          title: fresh.title,
          organization: fresh.organization,
          directUrl: detailUrl,
          closingDate: fresh.closing_date
        },
        epmsPortal,
        [],
        { trustListingDeadline: true }
      );
      expect(getJobsForTender(saved.id)[0].status).toBe('done');

      // Backdate job completion past 24h and re-scan: should queue __detail_refresh__
      db.prepare(
        `UPDATE document_ingest_jobs SET next_retry_at = datetime('now', '-25 hours') WHERE tender_id = ?`
      ).run(saved.id);
      applyRescanToExistingTender(
        getTenderById(saved.id)!,
        {
          title: fresh.title,
          organization: fresh.organization,
          directUrl: detailUrl,
          closingDate: fresh.closing_date
        },
        epmsPortal,
        [],
        { trustListingDeadline: true }
      );
      const refreshed = getJobsForTender(saved.id)[0];
      expect(refreshed.status).toBe('pending');
      expect(refreshed.label).toBe(DETAIL_REFRESH_LABEL);
    });
  });
});
