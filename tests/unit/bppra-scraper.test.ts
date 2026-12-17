import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { daysFromNow } from '../setup/dates.js';
import https from 'https';
import { EventEmitter } from 'events';
import {
  normalizeBppraUrl,
  extractBppraBidId,
  extractBppraReportTarget,
  parseBppraNitApiResponse,
  parseBppraRfpApiResponse,
  parseBppraPqnApiResponse,
  fetchBppraDetailMetadata,
  scrapeBppraPortal
} from '../../src/server/scrapers/bppraScraper.js';
import { bppraAdapter } from '../../src/server/scrapers/adapters/bppraAdapter.js';
import { defaultPlaywrightManager } from '../../src/server/scrapers/playwrightEngine.js';
import { parsePortalHtml } from '../../src/server/scrapers/portalParsers.js';
import { PORTAL_DEFINITIONS } from '../../src/server/domain/portalList.js';
import { isDetailPageDiscoveryUrl } from '../../src/server/db/repositories/ingestJobsRepo.js';
import { db, initDatabase, getAllTenders, setAppSetting } from '../../src/server/db/index.js';
import { processAndSaveTender } from '../../src/server/scrapers/ingestPipeline.js';
import { fetchDocumentsForTender } from '../../src/server/scrapers/tenderAnalysis.js';
import { configureCrawlerPorts, getCrawlerPorts } from '../../src/server/scrapers/crawlerDeps.js';
import { clientDossiers } from '../../src/server/services/bidFolderCopy.js';

describe('Balochistan BPPRA upgraded scraper & :9446 API integration', () => {
  const bppraPortal = PORTAL_DEFINITIONS.find(p => p.id === 'bppra')!;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('normalizes double slashes in :9446 report URLs and extracts bid IDs including malformed query strings', () => {
    expect(
      normalizeBppraUrl('https://bpptwo.vdc.services:9446//Reports/Works/BiddingDocumentWorks.html?id=106231')
    ).toBe('https://bpptwo.vdc.services:9446/Reports/Works/BiddingDocumentWorks.html?id=106231');

    expect(
      extractBppraBidId('https://bpptwo.vdc.services:9446//Reports/Works/BiddingDocumentWorks.html?id=106231')
    ).toBe(106231);
    expect(
      extractBppraBidId('https://bpptwo.vdc.services:9446/Reports/GoodsProcurement/BiddingDocument.html?id=106325')
    ).toBe(106325);
    expect(
      extractBppraBidId('https://bpptwo.vdc.services:9446/Reports/GoodsProcurement/NITDocument.html?id=106231')
    ).toBe(106231);
    expect(
      extractBppraBidId(
        'https://bpptwo.vdc.services:9446/Reports/GoodsProcurement/RFPNITDocument.html?id=1164Nitflaf=true'
      )
    ).toBe(1164);
    expect(extractBppraBidId('https://bpptwo.vdc.services:5451/Tenders')).toBeNull();
  });

  it('parses BPPRA Works NIT JSON into deterministic BidBrief, FTS5 text, and BOQ PDF URL', () => {
    const meta = parseBppraNitApiResponse({
      BiddingData: JSON.stringify([
        {
          Bidding_ID: 106231,
          TSENumber: 'TSE-2627111226773',
          TenderName: 'Construction of Village Road Bridge on Out Fall Drain',
          AgencyName: 'Executive Engineer Drainage Irrigation Division Dera Allah Yar',
          BiddingPlace: 'Irrigation Colony Dera Allah Yar',
          ApprovedBudget: 40000000,
          TenderDocFee: 1500,
          BidSecurityPercentage: 3,
          BidPaymentType: 'Cash Deposit,Green Challan',
          Method: 'Single Stage Two Envelope Bidding Procedure',
          EVALUATIONTYPE: 'Package wise',
          Criteria: 'Least Cost Selection',
          AttachDocument: '888c2540-7d5c-4cfc-a323-1611eea8a1a8.pdf',
          IsCorrigendum: 0
        }
      ]),
      EligibilityCriteria: JSON.stringify([
        {
          EligibilityFactor: 'Active Tax Payer',
          FactorDescription: 'Presence in Active Tax Payer List',
          RequiredDocument: 'Attach Copy of NTN',
          IncomeTaxCheck: 1
        },
        {
          EligibilityFactor: 'BRA Registration',
          FactorDescription: 'Balochistan Revenue Authority Registration is required',
          RequiredDocument: 'BRA Certificate',
          BRARegistrationcheck: 1
        },
        {
          EligibilityFactor: 'PEC Registration',
          FactorDescription: 'Valid C-4 PEC License',
          PECCheck: 1,
          SpecializedCode: 'CE-01'
        }
      ]),
      TenderItems: '[]',
      CorrigendumData: 'null'
    });

    expect(meta).not.toBeNull();
    expect(meta!.bidId).toBe(106231);
    expect(meta!.bidBrief.tenderFee).toBe('PKR 1,500');
    expect(meta!.bidBrief.bidSecurityAmount).toBe('3% (Cash Deposit, Green Challan)');
    expect(meta!.bidBrief.bidMethod).toBe(
      'Single Stage Two Envelope Bidding Procedure • Package wise • Least Cost Selection'
    );
    expect(meta!.bidBrief.requiredRegistrations).toEqual([
      'NTN / Active Tax Payer (ATL)',
      'BRA Registration',
      'PEC (CE-01)'
    ]);
    expect(meta!.boqPdfUrl).toBe(
      'https://bpptwo.vdc.services:9446/Images/BOQManual/888c2540-7d5c-4cfc-a323-1611eea8a1a8.pdf'
    );
    expect(meta!.extractedText).toContain('TSE-2627111226773');
    expect(meta!.extractedText).toContain('BRA Certificate');
    expect(meta!.isCorrigendum).toBe(false);
  });

  it('parses BPPRA Goods NIT JSON with TenderItems deliverables, experience, and corrigendum flag', () => {
    const meta = parseBppraNitApiResponse({
      BiddingData: JSON.stringify([
        {
          Bidding_ID: 106325,
          TSENumber: 'TSE-2627111225531',
          TenderName: 'Procurement of Disposables for Dialysis Centres',
          AgencyName: 'Health Department Quetta',
          BidSecurityPercentage: 2,
          Method: 'Single Stage Two Envelope Bidding Procedure',
          EVALUATIONTYPE: 'Item wise',
          Criteria: 'Least Cost Selection',
          IsCorrigendum: 1
        }
      ]),
      EligibilityCriteria: JSON.stringify([
        {
          EligibilityFactor: 'Experience',
          FactorDescription: '3 Assignments of Similar Nature in Previous 3 Years',
          RequiredDocument: 'Supply orders'
        },
        {
          EligibilityFactor: 'Financial Capacity',
          FactorDescription: 'Turnover of at least 30,000,000 PKR'
        }
      ]),
      TenderItems: JSON.stringify([
        { ItemName: 'Dialyzer Hollow Fiber', Quantity: 12000, ItemDetail: 'High flux adult dialyzer' },
        { ItemName: 'Blood Tubing Set', Quantity: 12000 }
      ]),
      CorrigendumData: JSON.stringify([{ CorrigendumId: 1 }])
    });

    expect(meta).not.toBeNull();
    expect(meta!.bidBrief.deliverablesSummary).toEqual([
      'Dialyzer Hollow Fiber (Qty: 12000)',
      'Blood Tubing Set (Qty: 12000)'
    ]);
    expect(meta!.bidBrief.requiredExperience).toContain('3 Assignments of Similar Nature');
    expect(meta!.bidBrief.requiredExperience).toContain('Turnover of at least 30,000,000 PKR');
    expect(meta!.boqPdfUrl).toBeNull();
    expect(meta!.isCorrigendum).toBe(true);
    expect(meta!.extractedText).toContain('High flux adult dialyzer');
  });

  it('parses BPPRA table rows with District location, Corrigendum flag, normalized //Reports/ URLs, and skips Closed/Awarded rows', () => {
    const html = `
      <table><tbody>
        <tr class="tender-row-main">
          <td class="td-sr-cell" rowspan="3">1</td>
          <td class="td-title-cell" rowspan="3">
            <div class="td-title-docs">
              <div class="td-title-top"><a class="td-title-link"><b>TSE-2627111226773</b><br>Solar Water Pumping Station at Gandakha</a></div>
              <div class="td-doc-links">
                <a class="td-doc-link" href="https://bpptwo.vdc.services:9446//Reports/Works/BiddingDocumentWorks.html?id=106231">Bidding Document</a>
                <a class="td-doc-link" href="https://bpptwo.vdc.services:9446/Reports/GoodsProcurement/NITDocument.html?id=106231">NIT Document</a>
                <a class="td-doc-link" href="https://bpptwo.vdc.services:9446/Images/BOQManual/solar-boq.pdf">BOQ Document</a>
              </div>
              <div class="td-title-footer">
                <span class="badge" title="Corrigendum">Corrigendum (11/20/2026 4:41:10 PM)</span>
                <span class="badge" title="Open">Open</span>
              </div>
            </div>
          </td>
          <td>Director General Energy<br><b>Department:</b> Energy Department<br><b>District:</b> Jafarabad</td>
          <td>Power Supply Solar and Energy Works</td>
          <td>Rs. 40,000,000 Approved</td>
        </tr>
        <tr class="tender-row-dates"><td colspan="3">Date</td></tr>
        <tr class="tender-row-dates">
          <td><b>Publish:</b> <span>20-Nov-2026</span> <b>Dead Line:</b> <span>07-Dec-2026 9:30 AM</span></td>
          <td></td><td></td>
        </tr>
        <tr class="tender-row-main">
          <td class="td-sr-cell" rowspan="3">2</td>
          <td class="td-title-cell" rowspan="3">
            <div class="td-title-docs">
              <div class="td-title-top"><a class="td-title-link"><b>TSE-2627000000001</b><br>Already Awarded Road Contract</a></div>
              <div class="td-title-footer"><span class="badge" title="Awarded">Awarded</span></div>
            </div>
          </td>
          <td>C&amp;W Quetta<br><b>District:</b> Quetta</td>
          <td>Road Works</td>
          <td>Rs. 10,000,000 Approved</td>
        </tr>
      </tbody></table>
    `;

    const parsed = parsePortalHtml(html, bppraPortal);
    expect(parsed.items).toHaveLength(1);
    const item = parsed.items[0];
    expect(item.referenceNo).toBe('TSE-2627111226773');
    expect(item.location).toBe('Jafarabad, Balochistan');
    expect(item.isCorrigendum).toBe(true);
    expect(item.directUrl).toBe('https://bpptwo.vdc.services:9446/Reports/Works/BiddingDocumentWorks.html?id=106231');
    expect(item.attachmentUrls).toContain('https://bpptwo.vdc.services:9446/Images/BOQManual/solar-boq.pdf');
    expect(item.attachmentUrls).toContain(
      'https://bpptwo.vdc.services:9446/Reports/Works/BiddingDocumentWorks.html?id=106231'
    );
  });

  it('marks BPPRA :9446 report URLs as background detail-discovery targets', () => {
    expect(
      isDetailPageDiscoveryUrl(
        'https://bpptwo.vdc.services:9446/Reports/Works/BiddingDocumentWorks.html?id=106231',
        'bppra'
      )
    ).toBe(true);
    expect(
      isDetailPageDiscoveryUrl('https://bpptwo.vdc.services:9446/Reports/PQN/PQNDocumentReport.html?id=102280', 'bppra')
    ).toBe(true);
    expect(isDetailPageDiscoveryUrl('https://bpptwo.vdc.services:9446/Images/BOQManual/file.pdf', 'bppra')).toBe(false);
  });

  it('enriches BPPRA BidBrief, FTS5 extracted_text, and BOQ PDF inside fetchDocumentsForTender without fetchHtml', async () => {
    initDatabase();
    for (const t of ['document_ingest_jobs', 'corrigendum_logs', 'pipeline_audit_logs', 'tenders', 'deleted_tenders']) {
      db.prepare(`DELETE FROM ${t}`).run();
    }
    setAppSetting('gemini_api_key', '');

    const fetchHtmlSpy = vi.fn(getCrawlerPorts().fetchHtml);
    const fetchBufSpy = vi.fn().mockImplementation(async (u: string) => {
      const b = Buffer.from(`%PDF-1.7 BPPRA BOQ from ${u}`);
      (b as any).contentType = 'application/pdf';
      return b;
    });
    const restoreCrawlerPorts = configureCrawlerPorts({
      downloadAndCacheDossier: vi.fn().mockResolvedValue(null),
      fetchHtml: fetchHtmlSpy,
      fetchFileBuffer: fetchBufSpy
    });

    const httpsGetSpy = vi.spyOn(https, 'get').mockImplementation(((_url: any, _opts: any, cb: any) => {
      const res: any = new EventEmitter();
      res.statusCode = 200;
      const req: any = new EventEmitter();
      req.destroy = vi.fn();
      process.nextTick(() => {
        cb(res);
        res.emit(
          'data',
          Buffer.from(
            JSON.stringify({
              BiddingData: JSON.stringify([
                {
                  Bidding_ID: 106231,
                  TSENumber: 'TSE-2627111226773',
                  TenderName: 'Solar Energy System in Quetta',
                  AgencyName: 'Energy Dept Quetta',
                  TenderDocFee: 2000,
                  BidSecurityPercentage: 2,
                  Method: 'Single Stage Two Envelope Bidding Procedure',
                  AttachDocument: 'boq-106231.pdf',
                  IsCorrigendum: 0
                }
              ]),
              EligibilityCriteria: JSON.stringify([
                { EligibilityFactor: 'PEC Registration', PECCheck: 1, SpecializedCode: 'EE-04' }
              ]),
              TenderItems: '[]',
              CorrigendumData: 'null'
            })
          )
        );
        res.emit('end');
      });
      return req;
    }) as any);

    try {
      await processAndSaveTender(
        {
          title: 'Solar Energy System in Quetta',
          organization: 'Energy Dept Quetta',
          referenceNo: 'TSE-2627111226773',
          location: 'Quetta, Balochistan',
          closingDate: daysFromNow(15, 6),
          directUrl: 'https://bpptwo.vdc.services:9446/Reports/Works/BiddingDocumentWorks.html?id=106231',
          attachmentUrls: ['https://bpptwo.vdc.services:9446/Reports/Works/BiddingDocumentWorks.html?id=106231']
        },
        bppraPortal,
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

      // Verify direct unit call works too
      const meta = await fetchBppraDetailMetadata(106231);
      expect(meta?.bidBrief.tenderFee).toBe('PKR 2,000');

      const res = await fetchDocumentsForTender(saved.id);
      expect(fetchHtmlSpy).not.toHaveBeenCalled();
      expect(res.newlyFetched).toBe(1);
      expect(res.dossiers[0].originalUrl).toBe('https://bpptwo.vdc.services:9446/Images/BOQManual/boq-106231.pdf');
      expect(res.tender?.bid_brief?.tenderFee).toBe('PKR 2,000');
      expect(res.tender?.bid_brief?.requiredRegistrations).toContain('PEC (EE-04)');
    } finally {
      restoreCrawlerPorts();
      httpsGetSpy.mockRestore();
    }
  });

  it('propagates hitlRequired from BPPRA scraper when Cloudflare/WAF blocks the portal (AUD-021)', async () => {
    const restorePw = defaultPlaywrightManager.configurePorts({
      importPlaywright: vi.fn().mockResolvedValue(null)
    });
    const restorePorts = configureCrawlerPorts({
      fetchHtml: vi
        .fn()
        .mockResolvedValue('<html><title>Just a moment...</title><body>cf-browser-verification</body></html>')
    });
    try {
      const res = await scrapeBppraPortal(bppraPortal, { depth: 'quick' });
      expect(res.items).toEqual([]);
      expect(res.hitlRequired).toBe(true);
    } finally {
      restorePorts();
      restorePw();
    }
  });

  it('extractBppraReportTarget classifies NIT, RFP, and PQN/EOI report URLs accurately', () => {
    expect(
      extractBppraReportTarget('https://bpptwo.vdc.services:9446//Reports/Works/BiddingDocumentWorks.html?id=106231')
    ).toEqual({ bidId: 106231, kind: 'nit' });
    expect(
      extractBppraReportTarget(
        'https://bpptwo.vdc.services:9446/Reports/GoodsProcurement/BiddingDocument.html?id=106325'
      )
    ).toEqual({ bidId: 106325, kind: 'nit' });

    expect(extractBppraReportTarget('https://bpptwo.vdc.services:9446/Reports/CS/RFPDocument.html?id=1170')).toEqual({
      bidId: 1170,
      kind: 'rfp'
    });
    expect(
      extractBppraReportTarget(
        'https://bpptwo.vdc.services:9446/Reports/GoodsProcurement/RFPNITDocument.html?id=1164Nitflaf=true'
      )
    ).toEqual({ bidId: 1164, kind: 'rfp' });

    expect(
      extractBppraReportTarget('https://bpptwo.vdc.services:9446/Reports/PQN/PQNDocumentReport.html?id=102280')
    ).toEqual({ bidId: 102280, kind: 'pqn' });
    expect(
      extractBppraReportTarget(
        'https://bpptwo.vdc.services:9446/Reports/GoodsProcurement/NITDocumentCSEOI.html?id=2459&Nitflaf=true'
      )
    ).toEqual({ bidId: 2459, kind: 'pqn' });
  });

  it('parseBppraRfpApiResponse extracts QCBS bidMethod, bidSecurityAmount, eligibility, and corrigendum flags', () => {
    const meta = parseBppraRfpApiResponse({
      Document: JSON.stringify([
        {
          RFP_ID: 1170,
          TSENumber: 'TSE-2627111229234',
          ProcurementTitle: 'Consultancy Services for Quetta Green Digital Corridor',
          ProcurementCategory: 'Consulting Services',
          AgencyName: 'Science And IT Department',
          Address: 'Block No 14, Civil Secretariat, Quetta',
          ApprovedBudget: 150000000,
          TenderDocFee: 5000,
          BidSecurityPercentage: 2,
          Method: 'Single Stage Two Envelope Bidding Procedure',
          QualityWeightage: 70,
          CostWeightage: 30,
          QualifyingMarks: 70,
          InstructionIsChanged: 1
        }
      ]),
      EligibilityCriteria: [
        {
          EligibilityFactor: 'Similar Assignment',
          FactorDescription: '2 Assignments of Similar Nature and Complexity',
          RequiredDocument: 'Copies of work order and completion certificate',
          RelevantCheck: true
        },
        {
          EligibilityFactor: 'BRA Registration',
          FactorDescription: 'Valid Balochistan Revenue Authority Registration',
          BRACheck: true
        }
      ]
    });

    expect(meta).not.toBeNull();
    expect(meta!.bidId).toBe(1170);
    expect(meta!.bidBrief.bidSecurityAmount).toBe('2%');
    expect(meta!.bidBrief.tenderFee).toBe('PKR 5,000');
    expect(meta!.bidBrief.bidMethod).toBe('Single Stage Two Envelope Bidding Procedure • QCBS 70/30 • Min 70 marks');
    expect(meta!.bidBrief.requiredRegistrations).toContain('BRA Registration');
    expect(meta!.bidBrief.requiredExperience).toContain('2 Assignments of Similar Nature and Complexity');
    expect(meta!.bidBrief.deliverablesSummary).toContain('Consultancy Services for Quetta Green Digital Corridor');
    expect(meta!.extractedText).toContain('TSE-2627111229234');
    expect(meta!.extractedText).toContain('Science And IT Department');
    expect(meta!.isCorrigendum).toBe(true);
  });

  it('parseBppraPqnApiResponse unwraps double-encoded Data and extracts BRA/financial capability criteria', () => {
    const meta = parseBppraPqnApiResponse({
      Data: JSON.stringify([
        JSON.stringify([
          {
            ProcPlan_ID: 102280,
            TSENumber: 'TSE-2627111221003',
            ProcurementTitle: 'Micro / Mini Grid Solutions in Balochistan',
            AgencyName: 'BALOCHISTAN ENERGY COMPANY LIMITED (BECL)',
            BidsOpeningPlace: 'BECL Main Office Quetta',
            EstimatedBudget: '4000000000',
            ISEOI: 0,
            Status1: 'Single',
            EligibilityGroup: 'ExperiencedFirmsOnly',
            PlanStatus: 'Bidding Document Preparing',
            IsCorrigendum: 1
          }
        ])
      ]),
      eligibilityList: [
        {
          EligibilityFactor: 'BRA Registration',
          FactorDescription: 'BRA registration required',
          BRACheck: true
        },
        {
          EligibilityFactor: 'Financial Capability',
          FactorDescription: '2,000 Million PKR (JV)',
          FinancialCapabilityCheck: true
        }
      ]
    });

    expect(meta).not.toBeNull();
    expect(meta!.bidId).toBe(102280);
    expect(meta!.bidBrief.bidMethod).toBe('Pre-Qualification • Single • ExperiencedFirmsOnly');
    expect(meta!.bidBrief.requiredRegistrations).toContain('BRA Registration');
    expect(meta!.bidBrief.requiredExperience).toContain('2,000 Million PKR (JV)');
    expect(meta!.isCorrigendum).toBe(true);
    expect(meta!.extractedText).toContain('TSE-2627111221003');
    expect(meta!.extractedText).toContain('2,000 Million PKR (JV)');
  });

  it('fetchBppraDetailMetadata routes rfp and pqn kinds to exact :9446 endpoints and bppraAdapter enriches RFP tenders without fetchHtml', async () => {
    const requestedUrls: string[] = [];
    const httpsGetSpy = vi.spyOn(https, 'get').mockImplementation(((url: any, _opts: any, cb: any) => {
      const urlStr = String(url);
      requestedUrls.push(urlStr);
      const res: any = new EventEmitter();
      res.statusCode = 200;
      res.complete = true;
      const req: any = new EventEmitter();
      req.destroy = vi.fn();

      const payload = urlStr.includes('/api/CSDocument/GetRFPReportLatest/')
        ? {
            Document: JSON.stringify([
              {
                RFP_ID: 1170,
                TSENumber: 'TSE-RFP-1170',
                ProcurementTitle: 'Digital Corridor Consultancy',
                AgencyName: 'Science Dept',
                BidSecurityPercentage: 2,
                Method: 'QCBS',
                QualityWeightage: 80,
                CostWeightage: 20
              }
            ]),
            EligibilityCriteria: []
          }
        : {
            Data: JSON.stringify([
              JSON.stringify([
                {
                  ProcPlan_ID: 102280,
                  TSENumber: 'TSE-PQN-102280',
                  ProcurementTitle: 'Off-Grid Mini Grid PQ',
                  AgencyName: 'BECL',
                  ISEOI: 1
                }
              ])
            ]),
            eligibilityList: []
          };

      process.nextTick(() => {
        cb(res);
        res.emit('data', Buffer.from(JSON.stringify(payload)));
        res.emit('end');
      });
      return req;
    }) as any);

    try {
      const rfpMeta = await fetchBppraDetailMetadata(1170, 5000, 'rfp');
      expect(rfpMeta?.bidId).toBe(1170);
      expect(rfpMeta?.bidBrief.bidMethod).toBe('QCBS • QCBS 80/20');

      const pqnMeta = await fetchBppraDetailMetadata(102280, 5000, 'pqn');
      expect(pqnMeta?.bidId).toBe(102280);
      expect(pqnMeta?.bidBrief.bidMethod).toBe('EOI / Shortlisting');

      expect(requestedUrls).toEqual([
        'https://bpptwo.vdc.services:9446/api/CSDocument/GetRFPReportLatest/1170',
        'https://bpptwo.vdc.services:9446/api/BiddingDocumentWorks/PQGet?PlanID=102280'
      ]);

      const fetchHtmlMock = vi.fn();
      const enrichment = await bppraAdapter.enrichDetail!({
        tender: {
          id: 't-bppra-rfp-1',
          portal_id: 'bppra',
          title: 'Digital Corridor Consultancy',
          organization: 'Science Dept',
          direct_url: 'https://bpptwo.vdc.services:9446/Reports/CS/RFPDocument.html?id=1170',
          attachment_urls: [],
          has_corrigendum: 0,
          bid_brief: null
        } as any,
        portal: bppraPortal,
        existingDossierCount: 0,
        forceRefresh: false,
        fetchHtml: fetchHtmlMock
      });

      expect(fetchHtmlMock).not.toHaveBeenCalled();
      expect(enrichment).not.toBeNull();
      expect(enrichment!.handled).toBe(true);
      expect(enrichment!.checked).toBe(true);
      expect(enrichment!.fieldUpdates?.bid_brief?.bidMethod).toBe('QCBS • QCBS 80/20');
      expect(enrichment!.extractedText).toContain('TSE-RFP-1170');
    } finally {
      httpsGetSpy.mockRestore();
    }
  });

  it('extracts corrigendum attachment URLs from BPPRA CorrigendumData alongside boqPdfUrl', () => {
    const meta = parseBppraNitApiResponse({
      BiddingData: JSON.stringify([
        {
          Bidding_ID: 2020,
          TSENumber: 'TSE-CORR-2020',
          ProcurementTitle: 'Solar Microgrid Works',
          AttachDocument: 'boq-2020.pdf',
          IsCorrigendum: 1
        }
      ]),
      CorrigendumData: JSON.stringify([
        {
          CorrigendumDocument: 'corrigendum-2020.pdf',
          AttachDocument: 'https://bpptwo.vdc.services:9446/Images/BOQManual/addendum-2020.pdf'
        }
      ])
    });

    expect(meta).not.toBeNull();
    expect(meta!.isCorrigendum).toBe(true);
    expect(meta!.boqPdfUrl).toBe('https://bpptwo.vdc.services:9446/Images/BOQManual/boq-2020.pdf');
    expect(meta!.attachmentUrls).toEqual([
      'https://bpptwo.vdc.services:9446/Images/BOQManual/boq-2020.pdf',
      'https://bpptwo.vdc.services:9446/Images/BOQManual/addendum-2020.pdf',
      'https://bpptwo.vdc.services:9446/Images/BOQManual/corrigendum-2020.pdf'
    ]);
  });

  it('extracts attachment URLs from extra BPPRA JSON fields (TORFile, TenderItems, Documents) without double-prefixing Images/', () => {
    const nitMeta = parseBppraNitApiResponse({
      BiddingData: JSON.stringify([
        {
          Bidding_ID: 3030,
          TSENumber: 'TSE-3030',
          TenderName: 'Water Supply Scheme',
          AttachDocument: 'Images/BOQManual/main-boq.pdf',
          NITDocument: 'Uploads/nit-3030.pdf'
        }
      ]),
      TenderItems: JSON.stringify([{ ItemName: 'Pump', FilePath: 'spec-sheet.docx' }]),
      Documents: JSON.stringify([{ DocumentUrl: 'https://bpptwo.vdc.services:9446/Documents/extra.pdf' }])
    });

    expect(nitMeta?.boqPdfUrl).toBe('https://bpptwo.vdc.services:9446/Images/BOQManual/main-boq.pdf');
    expect(nitMeta?.attachmentUrls).toEqual([
      'https://bpptwo.vdc.services:9446/Images/BOQManual/main-boq.pdf',
      'https://bpptwo.vdc.services:9446/Uploads/nit-3030.pdf',
      'https://bpptwo.vdc.services:9446/Images/BOQManual/spec-sheet.docx',
      'https://bpptwo.vdc.services:9446/Documents/extra.pdf'
    ]);

    const rfpMeta = parseBppraRfpApiResponse({
      Document: JSON.stringify([
        {
          RFP_ID: 4040,
          ProcurementTitle: 'IT Consultancy',
          TORFile: 'tor-4040.pdf'
        }
      ])
    });
    expect(rfpMeta?.attachmentUrls).toEqual(['https://bpptwo.vdc.services:9446/Images/BOQManual/tor-4040.pdf']);
  });

  it('caches Portal notice with clientDocument=false and marks doc_fetch_status=complete when BPPRA has no attachments', async () => {
    initDatabase();
    for (const t of ['document_ingest_jobs', 'corrigendum_logs', 'pipeline_audit_logs', 'tenders', 'deleted_tenders']) {
      db.prepare(`DELETE FROM ${t}`).run();
    }
    setAppSetting('gemini_api_key', '');

    const restoreCrawlerPorts = configureCrawlerPorts({
      downloadAndCacheDossier: vi.fn().mockResolvedValue(null),
      fetchHtml: vi.fn(),
      fetchFileBuffer: vi.fn()
    });

    const httpsGetSpy = vi.spyOn(https, 'get').mockImplementation(((_url: any, _opts: any, cb: any) => {
      const res: any = new EventEmitter();
      res.statusCode = 200;
      res.complete = true;
      const req: any = new EventEmitter();
      req.destroy = vi.fn();
      process.nextTick(() => {
        cb(res);
        res.emit(
          'data',
          Buffer.from(
            JSON.stringify({
              BiddingData: JSON.stringify([
                {
                  Bidding_ID: 109901,
                  TSENumber: 'TSE-2627111299901',
                  TenderName: 'Consultancy Without Separate PDF',
                  AgencyName: 'Planning Dept Quetta',
                  Method: 'Single Stage Two Envelope'
                }
              ]),
              EligibilityCriteria: '[]',
              TenderItems: '[]',
              CorrigendumData: 'null'
            })
          )
        );
        res.emit('end');
      });
      return req;
    }) as any);

    try {
      await processAndSaveTender(
        {
          title: 'Consultancy Without Separate PDF',
          organization: 'Planning Dept Quetta',
          referenceNo: 'TSE-2627111299901',
          location: 'Quetta, Balochistan',
          closingDate: daysFromNow(15, 6),
          directUrl: 'https://bpptwo.vdc.services:9446/Reports/Works/BiddingDocumentWorks.html?id=109901',
          attachmentUrls: ['https://bpptwo.vdc.services:9446/Reports/Works/BiddingDocumentWorks.html?id=109901']
        },
        bppraPortal,
        [
          {
            id: 'track-consult',
            name: 'Consultancy',
            positive_keywords: ['consultancy'],
            negative_keywords: [],
            is_active: 1
          }
        ]
      );

      const saved = getAllTenders()[0];
      const res = await fetchDocumentsForTender(saved.id);
      expect(res.hasAttachmentFailures).toBe(false);
      expect(res.dossiers).toHaveLength(1);
      expect(res.dossiers[0].label).toBe('Portal notice');
      expect(res.dossiers[0].clientDocument).toBe(false);
      expect(res.dossiers[0].mimeType).toBe('text/plain');
      expect(res.dossiers[0].sizeBytes).toBeGreaterThan(0);
      expect(res.tender?.doc_fetch_status).toBe('complete');
      expect(clientDossiers(res.tender!)).toEqual([]);
    } finally {
      restoreCrawlerPorts();
      httpsGetSpy.mockRestore();
    }
  });

  it('marks doc_fetch_status=failed when BPPRA lists an attachment that fails to download', async () => {
    initDatabase();
    for (const t of ['document_ingest_jobs', 'corrigendum_logs', 'pipeline_audit_logs', 'tenders', 'deleted_tenders']) {
      db.prepare(`DELETE FROM ${t}`).run();
    }
    setAppSetting('gemini_api_key', '');

    const restoreCrawlerPorts = configureCrawlerPorts({
      downloadAndCacheDossier: vi.fn().mockResolvedValue(null),
      fetchHtml: vi.fn(),
      fetchFileBuffer: vi.fn().mockRejectedValue(new Error('HTTP 404 Not Found'))
    });

    const httpsGetSpy = vi.spyOn(https, 'get').mockImplementation(((_url: any, _opts: any, cb: any) => {
      const res: any = new EventEmitter();
      res.statusCode = 200;
      res.complete = true;
      const req: any = new EventEmitter();
      req.destroy = vi.fn();
      process.nextTick(() => {
        cb(res);
        res.emit(
          'data',
          Buffer.from(
            JSON.stringify({
              BiddingData: JSON.stringify([
                {
                  Bidding_ID: 109902,
                  TSENumber: 'TSE-2627111299902',
                  TenderName: 'Solar Tender With Broken BOQ',
                  AgencyName: 'Energy Dept Quetta',
                  AttachDocument: 'missing-boq.pdf'
                }
              ]),
              EligibilityCriteria: '[]',
              TenderItems: '[]',
              CorrigendumData: 'null'
            })
          )
        );
        res.emit('end');
      });
      return req;
    }) as any);

    try {
      await processAndSaveTender(
        {
          title: 'Solar Tender With Broken BOQ',
          organization: 'Energy Dept Quetta',
          referenceNo: 'TSE-2627111299902',
          location: 'Quetta, Balochistan',
          closingDate: daysFromNow(15, 6),
          directUrl: 'https://bpptwo.vdc.services:9446/Reports/Works/BiddingDocumentWorks.html?id=109902',
          attachmentUrls: ['https://bpptwo.vdc.services:9446/Reports/Works/BiddingDocumentWorks.html?id=109902']
        },
        bppraPortal,
        [
          {
            id: 'track-solar',
            name: 'Solar',
            positive_keywords: ['solar'],
            negative_keywords: [],
            is_active: 1
          }
        ]
      );

      const saved = getAllTenders()[0];
      const res = await fetchDocumentsForTender(saved.id);
      expect(res.hasAttachmentFailures).toBe(true);
      expect(res.dossiers.some(d => d.label === 'Portal notice' && d.clientDocument === false)).toBe(true);
      expect(res.tender?.doc_fetch_status).toBe('failed');
    } finally {
      restoreCrawlerPorts();
      httpsGetSpy.mockRestore();
    }
  });
});
