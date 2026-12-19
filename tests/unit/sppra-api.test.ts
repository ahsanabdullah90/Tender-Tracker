import fs from 'fs';
import path from 'path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { daysFromNow, pktLocal } from '../setup/dates.js';
import {
  buildSppraDownloadUrl,
  parseSppraDownloadUrl,
  isSppraDownloadUrl,
  isSppraTemplateNoticeUrl,
  extractSppraPublishedDocId,
  mapSppraRecordToScrapedTender,
  fetchSppraTendersPage,
  scrapeSppraPortal,
  fetchSppraPublishedDocuments,
  downloadSppraFileBuffer,
  getSppraDispatcher,
  SPPRA_LIST_URL,
  SPPRA_DOCS_URL,
  SPPRA_DOWNLOAD_URL
} from '../../src/server/scrapers/sppraApi.js';
import { KP_EPADS } from '../../src/server/services/sppraClient.js';
import { deriveDossierLabel } from '../../src/server/services/dossierManager.js';
import { PORTAL_DEFINITIONS } from '../../src/server/domain/portalList.js';
import { db, initDatabase, getAllTenders, setAppSetting } from '../../src/server/db/index.js';
import { processAndSaveTender } from '../../src/server/scrapers/ingestPipeline.js';
import { fetchDocumentsForTender } from '../../src/server/scrapers/tenderAnalysis.js';
import { configureCrawlerPorts, getCrawlerPorts } from '../../src/server/scrapers/crawlerDeps.js';

describe('Sindh SPPRA EPADS API module', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('builds and parses synthetic SPPRA DMS download URLs and labels', () => {
    const url = buildSppraDownloadUrl(8970327, 'f940bd9f-9738-453d-9c1d-45a9a0938215', 'Standard Bidding Document');
    expect(isSppraDownloadUrl(url)).toBe(true);
    expect(parseSppraDownloadUrl(url)).toEqual({
      fileId: 8970327,
      guid: 'f940bd9f-9738-453d-9c1d-45a9a0938215',
      label: 'Standard Bidding Document'
    });
    expect(deriveDossierLabel(url)).toBe('Standard Bidding Document');
    expect(isSppraDownloadUrl('https://example.com/file.pdf')).toBe(false);
    expect(parseSppraDownloadUrl(`${SPPRA_DOWNLOAD_URL}?id=0&guid=abc`)).toBeNull();
  });

  it('extracts publishedDocumentID (pdid) from SPPRA direct_url', () => {
    expect(
      extractSppraPublishedDocId('https://portalsindh.eprocure.gov.pk/#/?tender=EPADS-S-26110847166&pdid=717150')
    ).toBe(717150);
    expect(extractSppraPublishedDocId('https://portalsindh.eprocure.gov.pk/#/')).toBeNull();
    expect(extractSppraPublishedDocId(null)).toBeNull();
  });

  it('maps active SPPRA JSON records and skips closed/cancelled ones', () => {
    const active = mapSppraRecordToScrapedTender({
      publishedDocumentID: 717150,
      name: 'Design, Supply & Installation of 250KW Solar Energy System at ICCBS',
      tenderNumbers: 'EPADS-S-26110847166',
      departmentName: 'ICCBS University of Karachi',
      statusName: 'In-Progress',
      location: 'Karachi west',
      publishDate: '2026-11-20T17:55:11.523',
      lastSubmissionDate: '2026-12-22T11:30:00',
      estimatedCost: '33500000',
      documentId: 768090,
      documentGUID: 'a84f62fc-4fb6-4e8e-887c-fcbae3871d39'
    });

    expect(active).not.toBeNull();
    expect(active!.referenceNo).toBe('EPADS-S-26110847166');
    expect(active!.organization).toBe('ICCBS University of Karachi');
    expect(active!.location).toBe('Karachi west, Sindh');
    expect(active!.directUrl).toBe('https://portalsindh.eprocure.gov.pk/#/?tender=EPADS-S-26110847166&pdid=717150');
    expect(active!.closingDate).toBe('2026-12-22T06:30:00.000Z');
    expect(active!.description).toContain('PKR 33.50M');
    // documentId is the shared template ID, not the tender's file: no listing attachment.
    expect(active!.attachmentUrls).toBeUndefined();

    expect(
      mapSppraRecordToScrapedTender({
        publishedDocumentID: 1,
        name: 'Cancelled Road Works Tender',
        statusName: 'Cancelled'
      })
    ).toBeNull();
    expect(
      mapSppraRecordToScrapedTender({
        publishedDocumentID: 2,
        name: 'Completed Building Tender',
        statusName: 'Completed'
      })
    ).toBeNull();
  });

  it('ignores the template documentId on a captured live listing record (2026-12-11)', () => {
    const record = JSON.parse(
      fs.readFileSync(path.join(__dirname, '../fixtures/portals/sppra/listing-record.json'), 'utf8')
    );
    expect(record.documentId).toBe(record.tR_DocumentTemplateID);
    const mapped = mapSppraRecordToScrapedTender(record);
    expect(mapped!.referenceNo).toBe('EPADS-S-26120847718');
    expect(mapped!.directUrl).toContain('pdid=717666');
    expect(mapped!.attachmentUrls).toBeUndefined();
  });

  it('flags only the old listing "Tender Notice" links as template links', () => {
    expect(isSppraTemplateNoticeUrl(buildSppraDownloadUrl(768648, 'ae8ebf4f-2393', 'Tender Notice'))).toBe(true);
    expect(isSppraTemplateNoticeUrl(buildSppraDownloadUrl(9006712, '34838510-93e5', 'Standard Bidding Document'))).toBe(
      false
    );
    expect(isSppraTemplateNoticeUrl('https://example.com/Tender Notice.pdf')).toBe(false);
  });

  it('configures SPPRA catalog pagination for 12 quick pages and 20 deep pages', () => {
    const spPortal = PORTAL_DEFINITIONS.find(p => p.id === 'sppra');
    expect(spPortal?.pagination).toMatchObject({
      kind: 'api',
      maxPages: 12,
      quickMaxPages: 12,
      deepMaxPages: 20
    });
  });

  it('continues past known unchanged pages when closing dates remain open to capture shorter-deadline tenders', async () => {
    const spPortal = PORTAL_DEFINITIONS.find(p => p.id === 'sppra')!;
    const nowMs = Date.parse('2026-12-04T05:00:00Z');
    const makeRec = (n: number, lastSubmissionDate: string) => ({
      publishedDocumentID: 700000 + n,
      name: `Sindh Solarization Tender Package ${n}`,
      tenderNumbers: `EPADS-S-2611000${n}`,
      departmentName: 'Sindh Energy Dept',
      statusName: 'In-Progress',
      location: 'Hyderabad',
      lastSubmissionDate
    });

    const fetchMock = vi.fn().mockImplementation(async (_url: string, init: any) => {
      const body = JSON.parse(init.body);
      const page = Number(body.pagination.pageNumber);
      const records =
        page === 1
          ? Array.from({ length: 50 }, (_, i) => makeRec(i + 1, '2026-12-30T11:00:00'))
          : page === 2
            ? Array.from({ length: 50 }, (_, i) => makeRec(50 + i + 1, '2026-12-25T11:00:00'))
            : Array.from({ length: 20 }, (_, i) => makeRec(100 + i + 1, '2026-12-18T11:00:00'));
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: { totalRecords: 120, records }, success: true })
      };
    });
    global.fetch = fetchMock as any;

    // Known map marks all page-2 items as already known & unchanged; must NOT early-stop because
    // SPPRA sorts by closing date DESC and newly published 15-day tenders sit on later pages.
    const knownMap = new Map<string, { closing_date?: string | null; title?: string | null }>();
    for (let n = 51; n <= 100; n++) {
      knownMap.set(
        `https://portalsindh.eprocure.gov.pk/#/?tender=EPADS-S-2611000${n}&pdid=${700000 + n}`.toLowerCase(),
        {
          closing_date: '2026-12-25T06:00:00.000Z',
          title: `Sindh Solarization Tender Package ${n}`
        }
      );
    }

    const res = await scrapeSppraPortal(
      { ...spPortal, pagination: { kind: 'api', maxPages: 4, quickMaxPages: 4, deepMaxPages: 6 } },
      { depth: 'quick', knownMap, nowMs }
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(res.pagesScanned).toBe(3);
    expect(res.items).toHaveLength(120);
  });

  it('filters expired records on boundary pages and stops once a page has only expired dated records', async () => {
    const spPortal = PORTAL_DEFINITIONS.find(p => p.id === 'sppra')!;
    const nowMs = Date.parse('2026-12-04T05:00:00Z');
    const makeRec = (n: number, lastSubmissionDate: string) => ({
      publishedDocumentID: 705000 + n,
      name: `Sindh Drainage Tender Package ${n}`,
      tenderNumbers: `EPADS-S-2612000${n}`,
      departmentName: 'Sindh Irrigation Dept',
      statusName: 'In-Progress',
      location: 'Sukkur',
      lastSubmissionDate
    });

    const fetchMock = vi.fn().mockImplementation(async (_url: string, init: any) => {
      const body = JSON.parse(init.body);
      const page = Number(body.pagination.pageNumber);
      if (page === 1) {
        // Boundary page: 30 open (>= 2026-12-04 PKT) + 20 expired (< 2026-12-04 PKT)
        const open = Array.from({ length: 30 }, (_, i) => makeRec(i + 1, '2026-12-04T11:00:00'));
        const expired = Array.from({ length: 20 }, (_, i) => makeRec(30 + i + 1, '2026-12-03T11:00:00'));
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: { totalRecords: 200, records: [...open, ...expired] }, success: true })
        };
      }
      if (page === 2) {
        // Purely expired tail page -> must stop immediately without requesting page 3
        const expiredOnly = Array.from({ length: 50 }, (_, i) => makeRec(50 + i + 1, '2026-12-02T11:00:00'));
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: { totalRecords: 200, records: expiredOnly }, success: true })
        };
      }
      throw new Error(`Unexpected fetch for page ${page}`);
    });
    global.fetch = fetchMock as any;

    const res = await scrapeSppraPortal(
      { ...spPortal, pagination: { kind: 'api', maxPages: 12, quickMaxPages: 12, deepMaxPages: 20 } },
      { depth: 'quick', nowMs }
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(res.pagesScanned).toBe(2);
    expect(res.items).toHaveLength(30);
    expect(res.items.every(item => item.closingDate?.startsWith('2026-12-04'))).toBe(true);
    expect(res.pagesAvailable).toBe(2);
  });

  it('reads KP EPADS backwards from the last page with the KPK office header until a page has no open tender', async () => {
    const kpPortal = PORTAL_DEFINITIONS.find(p => p.id === 'kppra')!;
    const nowMs = Date.parse('2026-12-11T05:00:00Z');
    const makeRec = (n: number, lastSubmissionDate: string) => ({
      publishedDocumentID: 639000 + n,
      name: `KP Hospital Works Package ${n}`,
      tenderNumbers: `EPADS-K-261200${n}`,
      departmentName: 'KP Health Department',
      statusName: 'In-Progress',
      location: 'Karak',
      lastSubmissionDate
    });
    const pagesSeen: number[] = [];
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init: any) => {
      expect(init.headers.officedetail ?? init.headers.OfficeDetail).toBe('KPK-PPRA-Dev');
      const body = JSON.parse(init.body);
      expect(body.loggedInUserOfficeID).toBe(31603);
      const page = Number(body.pagination.pageNumber);
      pagesSeen.push(page);
      const open = (n: number) => Array.from({ length: n }, (_, i) => makeRec(page * 100 + i, '2026-12-20T11:00:00'));
      const closed = (n: number) =>
        Array.from({ length: n }, (_, i) => makeRec(page * 100 + 50 + i, '2025-01-02T11:00:00'));
      const records =
        page === 10 ? open(20) : page === 9 ? open(50) : page === 8 ? [...closed(40), ...open(10)] : closed(50);
      return { ok: true, status: 200, json: async () => ({ data: { totalRecords: 470, records }, success: true }) };
    });
    global.fetch = fetchMock as any;

    const res = await scrapeSppraPortal(kpPortal, { depth: 'quick', nowMs, env: KP_EPADS });
    expect(pagesSeen).toEqual([1, 10, 9, 8, 7]);
    expect(res.pagesScanned).toBe(4);
    expect(res.pagesAvailable).toBe(4);
    expect(res.items).toHaveLength(80);
    expect(res.items[0].location).toBe('Karak, Khyber Pakhtunkhwa');
    expect(res.items[0].organization).toBe('KP Health Department');
    expect(res.items[0].directUrl).toContain('https://portalkp.eprocure.gov.pk/#/?');
  });

  it('fetches PA Published Documents and labels corrigenda accurately', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        data: [
          {
            dmS_FileID: 8970327,
            dmS_FileGUID: 'guid-sbd-1',
            documentTemplateName: 'Standard Bidding Document',
            isCorrigendum: 0
          },
          {
            dmS_FileID: 8970328,
            dmS_FileGUID: 'guid-corr-2',
            documentTemplateName: 'Addendum',
            isCorrigendum: 1
          }
        ]
      })
    }) as any;

    const urls = await fetchSppraPublishedDocuments(717150);
    expect(urls).toHaveLength(2);
    expect(parseSppraDownloadUrl(urls[0])?.label).toBe('Standard Bidding Document');
    expect(parseSppraDownloadUrl(urls[1])?.label).toBe('Corrigendum');
  });

  it('downloads and base64-decodes SPPRA DMS PDF buffers with headers and enforces size limits', async () => {
    const samplePdf = Buffer.from('%PDF-1.6\nSindh SPPRA Sample Bidding Document\n%%EOF', 'utf8');
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          fileName: 'CED 145 Doc.pdf',
          contentType: 'application/pdf',
          bytes: samplePdf.toString('base64')
        }
      })
    }) as any;

    const url = buildSppraDownloadUrl(8970327, 'guid-1', 'Standard Bidding Document');
    const buf = await downloadSppraFileBuffer(url);
    expect(buf.toString('utf8')).toContain('%PDF-1.6');
    expect((buf as any).contentType).toBe('application/pdf');
    expect((buf as any).contentDisposition).toBe('attachment; filename="CED 145 Doc.pdf"');

    await expect(downloadSppraFileBuffer(url, { maxBytes: 10 })).rejects.toThrow(/File too large/);
  });

  it('discovers PA Published Documents via pdid inside fetchDocumentsForTender without calling fetchHtml', async () => {
    initDatabase();
    for (const t of ['document_ingest_jobs', 'corrigendum_logs', 'pipeline_audit_logs', 'tenders', 'deleted_tenders']) {
      db.prepare(`DELETE FROM ${t}`).run();
    }
    setAppSetting('gemini_api_key', '');

    const spPortal = PORTAL_DEFINITIONS.find(p => p.id === 'sppra')!;
    const nitUrl = buildSppraDownloadUrl(768090, 'guid-nit', 'Tender Notice');
    const sbdUrl = buildSppraDownloadUrl(8970327, 'guid-sbd', 'Standard Bidding Document');

    const fetchHtmlSpy = vi.fn(getCrawlerPorts().fetchHtml);
    const fetchBufSpy = vi.fn().mockImplementation(async (u: string) => {
      const b = Buffer.from(`%PDF-1.4 synthetic SPPRA PDF for ${u}`);
      (b as any).contentType = 'application/pdf';
      return b;
    });
    const restoreCrawlerPorts = configureCrawlerPorts({
      downloadAndCacheDossier: vi.fn().mockResolvedValue(null),
      fetchHtml: fetchHtmlSpy,
      fetchFileBuffer: fetchBufSpy
    });
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        data: [
          {
            dmS_FileID: 8970327,
            dmS_FileGUID: 'guid-sbd',
            documentTemplateName: 'Standard Bidding Document',
            isCorrigendum: 0
          }
        ]
      })
    }) as any;

    try {
      await processAndSaveTender(
        {
          title: 'Design and Installation of 250KW Solar Energy System at ICCBS',
          organization: 'ICCBS University of Karachi',
          referenceNo: 'EPADS-S-26110847166',
          location: 'Karachi west, Sindh',
          closingDate: daysFromNow(10, 6),
          directUrl: 'https://portalsindh.eprocure.gov.pk/#/?tender=EPADS-S-26110847166&pdid=717150',
          attachmentUrls: [nitUrl]
        },
        spPortal,
        [
          {
            id: 'track-solar',
            name: 'Solarization',
            positive_keywords: ['solar'],
            negative_keywords: [],
            is_active: 1
          }
        ]
      );

      const saved = getAllTenders()[0];
      expect(saved).toBeDefined();

      const res = await fetchDocumentsForTender(saved.id);
      expect(fetchHtmlSpy).not.toHaveBeenCalled();
      expect(res.newlyFetched).toBe(2);
      // Both files were downloaded, but the old shared "Tender Notice" link is dropped once the real file is stored (KP-2b).
      expect(res.dossiers.map(d => d.originalUrl)).toEqual([sbdUrl]);
      expect(getAllTenders()[0].cached_dossiers?.map(d => d.originalUrl)).toEqual([sbdUrl]);
      expect(nitUrl).not.toEqual(sbdUrl);
    } finally {
      restoreCrawlerPorts();
    }
  });

  it('passes active TLS-tolerant dispatcher across list, published docs, and DMS download calls', async () => {
    const samplePdf = Buffer.from('%PDF-1.6\nSPPRA TLS Dispatcher Test\n%%EOF', 'utf8');
    const expectedDispatcher = getSppraDispatcher();
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url === SPPRA_LIST_URL) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: { totalRecords: 0, records: [] } })
        };
      }
      if (url === SPPRA_DOCS_URL) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: [] })
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            fileName: 'nit.pdf',
            contentType: 'application/pdf',
            bytes: samplePdf.toString('base64')
          }
        })
      };
    });
    global.fetch = fetchMock as any;

    await fetchSppraTendersPage(1, 50, 5000, { retryDelaysMs: [0] });
    await fetchSppraPublishedDocuments(717150, 5000, { retryDelaysMs: [0] });
    await downloadSppraFileBuffer(buildSppraDownloadUrl(101, 'guid-tls', 'Tender Notice'), {
      retryDelaysMs: [0]
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    for (const [, init] of fetchMock.mock.calls) {
      expect(init.dispatcher).toBe(expectedDispatcher);
    }
  });

  it('rotates dispatcher on transient HTTP 500 WSO2 auth failures, drains error bodies, and rejects 4xx without rotating', async () => {
    let attempts = 0;
    const drainText = vi
      .fn()
      .mockResolvedValue(
        '{"code":"900900","message":"Unclassified Authentication Failure","description":"peer not authenticated"}'
      );
    const retryMock = vi.fn().mockImplementation(async () => {
      attempts++;
      if (attempts <= 3) {
        return {
          ok: false,
          status: 500,
          text: drainText
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            totalRecords: 1,
            records: [
              {
                publishedDocumentID: 717150,
                name: 'Procurement of Lab Equipment for University of Sindh',
                tenderNumbers: 'EPADS-S-26119999999',
                departmentName: 'University of Sindh',
                statusName: 'In-Progress',
                lastSubmissionDate: pktLocal(12, 11, 30)
              }
            ]
          }
        })
      };
    });
    global.fetch = retryMock as any;

    const spPortal = PORTAL_DEFINITIONS.find(p => p.id === 'sppra')!;
    const res = await scrapeSppraPortal(
      { ...spPortal, pagination: { kind: 'api', maxPages: 1, quickMaxPages: 1, deepMaxPages: 1 } },
      { depth: 'quick', maxAttempts: 6, retryDelaysMs: [0, 0, 0, 0, 0] }
    );
    expect(retryMock).toHaveBeenCalledTimes(4);
    expect(drainText).toHaveBeenCalledTimes(3);
    const seenDispatchers = retryMock.mock.calls.map(([, init]) => init.dispatcher);
    expect(new Set(seenDispatchers).size).toBe(4);
    expect(getSppraDispatcher()).toBe(seenDispatchers[3]);
    expect(res.pagesScanned).toBe(1);
    expect(res.items).toHaveLength(1);

    const before400Dispatcher = getSppraDispatcher();
    const clientErrorMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      text: vi.fn().mockResolvedValue('Bad Request')
    });
    global.fetch = clientErrorMock as any;

    await expect(fetchSppraTendersPage(1, 50, 5000, { maxAttempts: 6, retryDelaysMs: [0] })).rejects.toThrow(
      'SPPRA API HTTP 400 on page 1'
    );
    expect(clientErrorMock).toHaveBeenCalledTimes(1);
    expect(getSppraDispatcher()).toBe(before400Dispatcher);
  });

  it('preserves already-scraped pages if page 2 exhausts retries, but throws when page 1 fails', async () => {
    const spPortal = PORTAL_DEFINITIONS.find(p => p.id === 'sppra')!;
    const makeRec = (n: number) => ({
      publishedDocumentID: 710000 + n,
      name: `Sindh Water Supply Scheme Package ${n}`,
      tenderNumbers: `EPADS-S-2611100${n}`,
      departmentName: 'Public Health Engineering Dept',
      statusName: 'In-Progress',
      lastSubmissionDate: pktLocal(14, 11)
    });

    const partialMock = vi.fn().mockImplementation(async (_url: string, init: any) => {
      const body = JSON.parse(init.body);
      const page = Number(body.pagination.pageNumber);
      if (page === 1) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              totalRecords: 100,
              records: Array.from({ length: 50 }, (_, i) => makeRec(i + 1))
            }
          })
        };
      }
      return {
        ok: false,
        status: 500,
        text: async () => '{"code":"900900"}'
      };
    });
    global.fetch = partialMock as any;

    const partialRes = await scrapeSppraPortal(
      { ...spPortal, pagination: { kind: 'api', maxPages: 2, quickMaxPages: 2, deepMaxPages: 2 } },
      { depth: 'quick', maxAttempts: 3, retryDelaysMs: [0, 0] }
    );
    expect(partialRes.pagesScanned).toBe(1);
    expect(partialRes.items).toHaveLength(50);
    // 1 call for page 1 + 3 retry attempts for page 2
    expect(partialMock).toHaveBeenCalledTimes(4);

    const page1FailMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      text: async () => '{"code":"900900"}'
    });
    global.fetch = page1FailMock as any;

    await expect(
      scrapeSppraPortal(
        { ...spPortal, pagination: { kind: 'api', maxPages: 2, quickMaxPages: 2, deepMaxPages: 2 } },
        { depth: 'quick', maxAttempts: 3, retryDelaysMs: [0, 0] }
      )
    ).rejects.toThrow('SPPRA API HTTP 500 on page 1');
    expect(page1FailMock).toHaveBeenCalledTimes(3);
  });

  it('retries transient HTTP 500 on downloadSppraFileBuffer and stops immediately on abort', async () => {
    const samplePdf = Buffer.from('%PDF-1.6\nRetry Download Success\n%%EOF', 'utf8');
    let dlCalls = 0;
    const dlMock = vi.fn().mockImplementation(async () => {
      dlCalls++;
      if (dlCalls < 3) {
        return {
          ok: false,
          status: 500,
          text: async () => '{"code":"900900"}'
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            fileName: 'RetryDoc.pdf',
            contentType: 'application/pdf',
            bytes: samplePdf.toString('base64')
          }
        })
      };
    });
    global.fetch = dlMock as any;

    const url = buildSppraDownloadUrl(555, 'guid-retry', 'Tender Notice');
    const buf = await downloadSppraFileBuffer(url, { maxAttempts: 5, retryDelaysMs: [0, 0] });
    expect(dlMock).toHaveBeenCalledTimes(3);
    expect(buf.toString('utf8')).toContain('Retry Download Success');

    const controller = new AbortController();
    const abortFetchMock = vi.fn().mockImplementation(async () => {
      controller.abort();
      throw new DOMException('The operation was aborted', 'AbortError');
    });
    global.fetch = abortFetchMock as any;

    await expect(
      downloadSppraFileBuffer(url, { signal: controller.signal, maxAttempts: 5, retryDelaysMs: [100] })
    ).rejects.toThrow('File download aborted');
    expect(abortFetchMock).toHaveBeenCalledTimes(1);
  });

  it('marks EPADS Base-64/responseCode 03 empty payload errors as permanent while leaving generic empty payloads retryable', async () => {
    const badUrl = buildSppraDownloadUrl(768301, 'guid-bad', 'Tender Notice');

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      // Captured live DMS answer for a template file ID (2026-12-11).
      json: async () =>
        JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/portals/sppra/dms-template-error.json'), 'utf8'))
    }) as any;

    let permErr: (Error & { permanent?: boolean }) | null = null;
    try {
      await downloadSppraFileBuffer(badUrl, { maxAttempts: 1 });
    } catch (e: any) {
      permErr = e;
    }
    expect(permErr).not.toBeNull();
    expect(permErr!.message).toContain('SPPRA DMS returned empty file payload for file ID 768301');
    expect(permErr!.message).toContain('not a valid Base-64 string');
    expect(permErr!.permanent).toBe(true);

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        data: { bytes: '' },
        success: true
      })
    }) as any;

    let transientErr: (Error & { permanent?: boolean }) | null = null;
    try {
      await downloadSppraFileBuffer(badUrl, { maxAttempts: 1 });
    } catch (e: any) {
      transientErr = e;
    }
    expect(transientErr).not.toBeNull();
    expect(transientErr!.permanent).toBeUndefined();

    // AUD-022: HTML body masquerading as a document must be rejected
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          bytes: Buffer.from('<!DOCTYPE html><html><body>Login required</body></html>').toString('base64'),
          contentType: 'application/pdf'
        },
        success: true
      })
    }) as any;

    await expect(downloadSppraFileBuffer(badUrl, { maxAttempts: 1 })).rejects.toThrow(/HTML or empty/i);
  });

  it('AUD-062: rejects non-HTTPS or spoofed suffix hosts in parseSppraDownloadUrl', () => {
    const valid = buildSppraDownloadUrl(9012, 'guid-ok', 'Notice.pdf');
    expect(parseSppraDownloadUrl(valid)).toEqual({
      fileId: 9012,
      guid: 'guid-ok',
      label: 'Notice.pdf'
    });

    expect(parseSppraDownloadUrl(valid.replace('https://', 'http://'))).toBeNull();
    const spoofed = new URL(valid);
    spoofed.hostname = 'evil-eprocure.gov.pk';
    expect(parseSppraDownloadUrl(spoofed.toString())).toBeNull();
  });
});
