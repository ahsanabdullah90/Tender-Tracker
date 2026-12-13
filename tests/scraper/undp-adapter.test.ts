import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { db, initDatabase, getAllTenders, setAppSetting } from '../../src/server/db/index.js';
import { PORTAL_DEFINITIONS } from '../../src/server/domain/portalList.js';
import { formatClosingDate, parseUndpDateString, parseUndpPublishDate } from '../../src/server/domain/dateParser.js';
import { isDetailPageDiscoveryUrl, isUndpDetailDiscoveryUrl } from '../../src/server/domain/detailDiscovery.js';
import { isDownloadableCandidateUrl, isUndpSharepointDownloadUrl } from '../../src/shared/documentUtils.js';
import { deriveDossierLabel } from '../../src/server/services/dossierManager.js';
import {
  buildUndpSharepointDownloadUrl,
  extractUndpSharepointFileRefs,
  resolveUndpSharepointQuery
} from '../../src/server/services/undpSharepointClient.js';
import { configureCrawlerPorts, resetCrawlerPorts } from '../../src/server/scrapers/crawlerDeps.js';
import { parsePortalHtml } from '../../src/server/scrapers/portalParsers.js';
import { processAndSaveTender } from '../../src/server/scrapers/ingestPipeline.js';
import { scrapePortal } from '../../src/server/scrapers/portalScrape.js';
import { undpAdapter, parseUndpDetailHtml } from '../../src/server/scrapers/adapters/undpAdapter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(__dirname, '..', 'fixtures', 'portals', 'undp');
const undpPortal = PORTAL_DEFINITIONS.find(p => p.id === 'undp')!;

const SAMPLE_DETAIL_HTML = `<!DOCTYPE html>
<html>
<head><title>Procurement Notices - UNDP-PAK-01759 - UNDP-RFP-2026-265; RFP for Digital Skills Training</title></head>
<body>
<main>
  <div class="post-wrapper">
    <h2>UNDP-RFP-2026-265; RFP for Digital Skills Training</h2>
  </div>
  <div class="postMetadata">
    <div class="postMetadata__category"><h6>Procurement Process</h6><p>RFP - Request for proposal</p></div>
    <div class="postMetadata__category"><h6>Office</h6><p>UNDP-PAK - PAKISTAN</p></div>
    <div class="postMetadata__category"><h6>Deadline</h6><p>01-Dec-26 @ 06:00 AM (New York time)</p></div>
    <div class="postMetadata__category"><h6>Published on</h6><p>16-Nov-26 @ 12:00 AM (New York time)</p></div>
    <div class="postMetadata__category"><h6>Reference Number</h6><p>UNDP-PAK-01759</p></div>
    <div class="postMetadata__category"><h6>Contact</h6><p>Procurement Officer - <a href="mailto:pakistan.procurement.info@undp.org">pakistan.procurement.info@undp.org</a></p></div>
  </div>
  <div class="postContent">
    This specific tender is managed via the new supplier portal system of UNDP Quantum. Please login to the
    <a href="https://supplier.quantum.partneragencies.org/">Supplier Portal</a>.
  </div>
  <div class="postContent">
    <h2>Introduction</h2>
    <p>UNDP-RFP-2026-265</p>
    <p>Engagement of a firm/institution to manage the outreach, enrolment, learning oversight, completion and certification of 7,000 youth in digital skills training on the Skill Our Future Digital Learning Platform.</p>
    <p>Pre-Proposal Meeting: The pre-proposal meeting will be held on 19th November 2026 at 2 PM via Microsoft Teams.</p>
    <p>Registration in Quantum: Refer to the attached user guide and supplier webinar link.</p>
    <p>Note: All the local supplier/service providers to submit its financial proposal in PKR Currency and shall be paid in PKR only if contract is awarded.</p>
    <p>All the international suppliers to quote in USD currency only and shall be paid in USD if contract is awarded.</p>
  </div>
  <div class="postContent">
    <h2>Documents :</h2>
    <a href="https://undp.sharepoint.com/sites/Docs-Public/Procurement/Forms/AllItems.aspx?env=Embedded&FilterType1=Text&FilterField1=NegotiationNumber&FilterValue1=UNDP-PAK-01759">Negotiation Document(s)</a>
    <a href="https://undp.sharepoint.com/:f:/s/Docs-Public/Ej0xTIhAuoZGr2MQnl3LcVMBYpIajxUk8mAyieFewxB7nQ?e=oK2ob7">this link</a>
  </div>
  <table class="standard cellborder"></table>
</main>
</body>
</html>`;

describe('UNDP Procurement Notices Adapter & Timezone Conversion', () => {
  beforeEach(() => {
    initDatabase();
    for (const t of ['document_ingest_jobs', 'corrigendum_logs', 'pipeline_audit_logs', 'tenders', 'deleted_tenders']) {
      db.prepare(`DELETE FROM ${t}`).run();
    }
    setAppSetting('gemini_api_key', '');
    configureCrawlerPorts({ fetchHtml: vi.fn() });
  });

  afterEach(() => {
    resetCrawlerPorts();
    vi.useRealTimers();
  });

  it('registers undp as a canonical public Multilateral HTTP portal', () => {
    expect(undpPortal).toBeDefined();
    expect(undpPortal.category).toBe('Multilateral');
    expect(undpPortal.tier).toBe('http');
    expect(undpPortal.baseUrl).toBe('https://procurement-notices.undp.org');
    expect(undpPortal.tendersUrl).toBe('https://procurement-notices.undp.org/index.cfm');
    expect(undpPortal.fileCode).toBe('UNDP');
  });

  it('converts America/New_York EST and EDT deadlines accurately to UTC/PKT and keeps publish dates exact', () => {
    // Winter EST (UTC-5): 06:00 AM NY -> 11:00 UTC -> 04:00 PM PKT
    const estIso = parseUndpDateString('01-Dec-26 @ 06:00 AM (New York time)');
    expect(estIso).toBe('2026-12-01T11:00:00.000Z');
    expect(formatClosingDate(estIso)).toBe('01 Dec 2026, 04:00 PM PKT');

    // Summer EDT (UTC-4): 06:00 AM NY -> 10:00 UTC -> 03:00 PM PKT
    const edtIso = parseUndpDateString('15-Jul-26 @ 06:00 AM (New York time)');
    expect(edtIso).toBe('2026-07-15T10:00:00.000Z');
    expect(formatClosingDate(edtIso)).toBe('15 Jul 2026, 03:00 PM PKT');

    // Legacy view_notice.cfm date-only string falls back safely
    expect(parseUndpDateString('15-Jan-27')).toBe('2027-01-15T09:00:00.000Z');

    // Concatenated text fallback without <br> whitespace
    expect(parseUndpDateString('01-Dec-2606:00 AM (New York time)')).toBe('2026-12-01T11:00:00.000Z');

    // Publish date extraction
    expect(parseUndpPublishDate('16-Nov-26 @ 12:00 AM (New York time)')).toBe('2026-11-16T09:00:00.000Z');
  });

  it('filters UNDP listings to Pakistan firm tenders, excludes IC and non-Pakistan rows, and canonicalizes URLs', () => {
    const html = fs.readFileSync(path.join(FIXTURES_DIR, 'page.html'), 'utf8');
    const result = parsePortalHtml(html, undpPortal);

    expect(result.hitlRequired).toBe(false);
    expect(result.items).toHaveLength(4);
    expect(result.items.map(i => i.referenceNo)).toEqual([
      'UNDP-PAK-01764',
      'UNDP-PAK-01762',
      'UNDP-PAK-01759',
      'UNDP-PAK-01760'
    ]);

    const digitalSkills = result.items.find(i => i.referenceNo === 'UNDP-PAK-01759')!;
    expect(digitalSkills.directUrl).toBe('https://procurement-notices.undp.org/view_negotiation.cfm?nego_id=51781');
    expect(digitalSkills.closingDate).toBe('2026-12-01T11:00:00.000Z');
    expect(digitalSkills.publishDate).toBe('2026-11-16T09:00:00.000Z');
    expect(digitalSkills.location).toBe('Pakistan');
    expect(digitalSkills.description).toContain('UNDP-RFP-2026-265');
  });

  it('returns stopOnEmpty when index.cfm contains only foreign or IC rows and keeps HQ Pakistan rows + amendments', () => {
    const html = `
      <div class="vacanciesTable">
        <a href="https://procurement-notices.undp.org/view_negotiation.cfm?nego_id=90001" class="vacanciesTableLink vacanciesTable__row region_RAF country_4">
          <div class="vacanciesTable__cell"><span>Solar Microgrid Supply in Zambia</span></div>
          <div class="vacanciesTable__cell"><span>UNDP-ZMB-00265</span></div>
          <div class="vacanciesTable__cell"><span>UNDP-ZMB/ZAMBIA</span></div>
          <div class="vacanciesTable__cell"><span>RFP - Request for proposal</span></div>
          <div class="vacanciesTable__cell"><span><nobr>10-Dec-26<br>06:00 AM (New York time)</nobr></span></div>
          <div class="vacanciesTable__cell"><span>20-Nov-26</span></div>
        </a>
        <a href="https://procurement-notices.undp.org/view_negotiation.cfm?nego_id=90002" class="vacanciesTableLink vacanciesTable__row region_RAS country_7">
          <div class="vacanciesTable__cell"><span>Individual Consultant for Climate Policy</span></div>
          <div class="vacanciesTable__cell"><span>UNDP-PAK-01799</span></div>
          <div class="vacanciesTable__cell"><span>UNDP-PAK/PAKISTAN</span></div>
          <div class="vacanciesTable__cell"><span>IC - Individual contractor</span></div>
          <div class="vacanciesTable__cell"><span><nobr>12-Dec-26<br>06:00 AM (New York time)</nobr></span></div>
          <div class="vacanciesTable__cell"><span>20-Nov-26</span></div>
        </a>
      </div>
    `;
    const parsedEmpty = parsePortalHtml(html, undpPortal);
    expect(parsedEmpty.items).toHaveLength(0);

    // HQ notice targeting Pakistan + Quantum ",1" amendment suffix
    const hqAndAmendmentHtml = `
      <div class="vacanciesTable">
        <a href="https://procurement-notices.undp.org/view_negotiation.cfm?nego_id=90003" class="vacanciesTableLink vacanciesTable__row region_RAS country_4">
          <div class="vacanciesTable__cell"><span>UNDP-RFP-2026-265; Digital Skills Evaluation in Pakistan</span></div>
          <div class="vacanciesTable__cell"><span>UNDP-PAK-01759,1</span></div>
          <div class="vacanciesTable__cell"><span>UNDP-HQ/GLOBAL</span></div>
          <div class="vacanciesTable__cell"><span>RFP - Request for proposal</span></div>
          <div class="vacanciesTable__cell"><span><nobr>05-Dec-26<br>06:00 AM (New York time)</nobr></span></div>
          <div class="vacanciesTable__cell"><span>22-Nov-26</span></div>
        </a>
      </div>
    `;
    const parsedHq = parsePortalHtml(hqAndAmendmentHtml, undpPortal);
    expect(parsedHq.items).toHaveLength(1);
    expect(parsedHq.items[0].referenceNo).toBe('UNDP-PAK-01759');
    expect(parsedHq.items[0].isCorrigendum).toBe(true);
    expect(parsedHq.items[0].description).toContain('Amendment Rev 1');
  });

  it('extracts scope, Pre-Proposal meeting, currency rules, and BidBrief from view_negotiation.cfm without leaking Quantum boilerplate or SharePoint viewer HTML URLs', async () => {
    const parsed = parseUndpDetailHtml(SAMPLE_DETAIL_HTML, undpPortal)!;
    expect(parsed).toBeDefined();
    expect(parsed.referenceNo).toBe('UNDP-PAK-01759');
    expect(parsed.secondaryRef).toBe('UNDP-RFP-2026-265');
    expect(parsed.closingDate).toBe('2026-12-01T11:00:00.000Z');
    expect(parsed.description).toContain('7,000 youth in digital skills training');
    expect(parsed.description).toContain('19th November 2026');
    expect(parsed.description).not.toContain('new supplier portal system of UNDP Quantum');
    expect(parsed.bidBrief.requiredRegistrations).toEqual(['UNDP Quantum Supplier Portal']);
    expect(parsed.bidBrief.bidMethod).toBe('RFP - Request for proposal (UNDP Quantum)');
    expect(parsed.directAttachments).toEqual([]);
    expect(parsed.sharepointAllItemsUrl).toContain('AllItems.aspx');

    // Enrich via adapter
    const enrich = await undpAdapter.enrichDetail!({
      tender: {
        id: 'tender-undp-test',
        canonical_id: 'tender-undp-test',
        reference_no: 'UNDP-PAK-01759',
        title: 'UNDP-RFP-2026-265; RFP for Digital Skills Training',
        organization: 'United Nations Development Programme (UNDP Pakistan)',
        portal_id: 'undp',
        portal_name: 'UNDP Procurement Notices (Pakistan)',
        direct_url: 'https://procurement-notices.undp.org/view_negotiation.cfm?nego_id=51781',
        secondary_sources: [],
        domain_tracks: ['Vocational Training (TVET)'],
        matched_keywords: ['digital skills'],
        match_score: 85,
        publish_date: '2026-11-16',
        closing_date: '2026-12-01T11:00:00.000Z',
        closing_date_formatted: '01 Dec 2026, 04:00 PM PKT',
        estimated_value: null,
        location: 'Pakistan',
        description: 'RFP - Request for proposal · UNDP Pakistan',
        cached_dossiers: [],
        has_corrigendum: 0,
        pipeline_status: 'New Opportunity',
        status_notes: '',
        is_bookmarked: 0,
        viewed: 0,
        created_at: '2026-11-26T00:00:00.000Z',
        updated_at: '2026-11-26T00:00:00.000Z'
      },
      portal: undpPortal,
      existingDossierCount: 0,
      forceRefresh: false,
      fetchHtml: vi.fn().mockResolvedValue(SAMPLE_DETAIL_HTML)
    });

    expect(enrich?.handled).toBe(true);
    expect(enrich?.fieldUpdates?.description).toContain('7,000 youth in digital skills training');
    expect(enrich?.fieldUpdates?.bid_brief?.deliverablesSummary.join(' ')).toContain('PKR Currency');
    expect(enrich?.discoveredUrls).toEqual([]);
  });

  it('skips detail HTML fetches during scrapeListings for unchanged known URLs and enriches new Pakistan notices', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-26T12:00:00+05:00'));

    const listHtml = fs.readFileSync(path.join(FIXTURES_DIR, 'page.html'), 'utf8');
    const fetchSpy = vi.fn(async (url: string) => {
      if (url.includes('index.cfm')) return listHtml;
      if (url.includes('nego_id=51781')) return SAMPLE_DETAIL_HTML;
      return '<html><body><div class="postContent"><h2>Introduction</h2><p>Firm scope details for Pakistan.</p></div></body></html>';
    });
    configureCrawlerPorts({ fetchHtml: fetchSpy });

    const firstScan = await scrapePortal(undpPortal, { depth: 'quick' });
    expect(firstScan.items).toHaveLength(4);
    const skillTender = firstScan.items.find(i => i.referenceNo === 'UNDP-PAK-01759')!;
    expect(skillTender.description).toContain('7,000 youth in digital skills training');
    // 1 listing fetch + 4 new Pakistan detail fetches
    expect(fetchSpy).toHaveBeenCalledTimes(5);

    // Save them to DB so quick rescan skips known unchanged URLs
    const track = [
      {
        id: 'track-skills',
        name: 'Education',
        positive_keywords: ['digital skills', 'coaching', 'communication', 'furniture'],
        negative_keywords: [],
        is_active: 1
      }
    ];
    for (const item of firstScan.items) {
      await processAndSaveTender(item, undpPortal, track);
    }
    expect(getAllTenders()).toHaveLength(4);

    fetchSpy.mockClear();
    const secondScan = await scrapePortal(undpPortal, { depth: 'quick' });
    expect(secondScan.items).toHaveLength(4);
    // Only 1 request (index.cfm); detail pages skipped because URL + closing_date unchanged
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Verify case-insensitive knownMap lookup skips detail fetch even when directUrl casing differs
    const mixedCaseHtml = listHtml.replace(
      /view_negotiation\.cfm\?nego_id=52112/g,
      'VIEW_NEGOTIATION.CFM?nego_id=52112'
    );
    fetchSpy.mockImplementation(async (url: string) => {
      if (url.includes('index.cfm')) return mixedCaseHtml;
      return '<html><body></body></html>';
    });
    fetchSpy.mockClear();
    const mixedCaseResult = await undpAdapter.scrapeListings!(undpPortal, {
      depth: 'quick',
      degradedMode: false,
      usingRealTransport: false,
      getKnownMap: () =>
        new Map([
          [
            'https://procurement-notices.undp.org/view_negotiation.cfm?nego_id=52112',
            { closing_date: '2026-12-09T11:00:00.000Z', has_corrigendum: 0 }
          ],
          [
            'https://procurement-notices.undp.org/view_negotiation.cfm?nego_id=52088',
            { closing_date: '2026-12-16T11:00:00.000Z', has_corrigendum: 0 }
          ],
          [
            'https://procurement-notices.undp.org/view_negotiation.cfm?nego_id=51781',
            { closing_date: '2026-12-01T11:00:00.000Z', has_corrigendum: 0 }
          ],
          [
            'https://procurement-notices.undp.org/view_negotiation.cfm?nego_id=51767',
            { closing_date: '2026-11-30T11:00:00.000Z', has_corrigendum: 0 }
          ]
        ])
    });
    expect(mixedCaseResult?.items).toHaveLength(4);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('recognizes UNDP detail discovery URLs and SharePoint direct download URLs without allowing AllItems.aspx viewer links', () => {
    expect(
      isUndpDetailDiscoveryUrl('https://procurement-notices.undp.org/view_negotiation.cfm?nego_id=51781', 'undp')
    ).toBe(true);
    expect(
      isDetailPageDiscoveryUrl('https://procurement-notices.undp.org/view_notice.cfm?notice_id=98835', 'undp')
    ).toBe(true);
    expect(isDetailPageDiscoveryUrl('https://procurement-notices.undp.org/index.cfm', 'undp')).toBe(false);

    const viewerUrl =
      'https://undp.sharepoint.com/sites/Docs-Public/Procurement/Forms/AllItems.aspx?FilterValue1=UNDP-PAK-01759';
    expect(isUndpSharepointDownloadUrl(viewerUrl)).toBe(false);
    expect(isDownloadableCandidateUrl(viewerUrl)).toBe(false);

    const dlUrl = buildUndpSharepointDownloadUrl(
      '/sites/Docs-Public/Procurement/Sourcing/UNDP_RFP_2026_265_Annex1.pdf'
    );
    expect(isUndpSharepointDownloadUrl(dlUrl)).toBe(true);
    expect(isDownloadableCandidateUrl(dlUrl)).toBe(true);
    expect(deriveDossierLabel(dlUrl)).toBe('UNDP RFP 2026 265 Annex1');
  });

  it('reads SharePoint file rows from the top-level Row array that RenderListDataAsStream returns', () => {
    // Shape captured from the live Docs-Public list on 2026-12-10 (fields trimmed).
    const live = {
      Row: [
        { FSObjType: '1', FileRef: '/sites/Docs-Public/Procurement/Sourcing/UNDP-PAK-01719' },
        { FSObjType: '0', FileRef: '/sites/Docs-Public/Procurement/Sourcing/207689135_General Instructions.pdf' },
        { FSObjType: '0', FileRef: '/sites/Docs-Public/Procurement/Sourcing/207705576_RFP.docx' },
        { FSObjType: '0', FileRef: '/sites/Docs-Public/Procurement/Sourcing/TokenAcquired.txt' },
        { FSObjType: '0', FileRef: '/sites/Docs-Public/Procurement/Sourcing/207705576_RFP.docx' }
      ],
      FirstRow: 1,
      LastRow: 5
    };
    expect(extractUndpSharepointFileRefs(live)).toEqual([
      '/sites/Docs-Public/Procurement/Sourcing/207689135_General Instructions.pdf',
      '/sites/Docs-Public/Procurement/Sourcing/207705576_RFP.docx'
    ]);
    const wrapped = { ListData: { Row: [{ FSObjType: '0', FileRef: '/x/a.pdf' }] } };
    expect(extractUndpSharepointFileRefs(wrapped)).toEqual(['/x/a.pdf']);
    expect(extractUndpSharepointFileRefs({ d: { RenderListDataAsStream: { Row: [] } } })).toEqual([]);
    expect(extractUndpSharepointFileRefs(null)).toEqual([]);
  });

  it('queries an amended notice under its suffixed negotiation number from the notice link', () => {
    const allItemsUrl =
      'https://undp.sharepoint.com/sites/Docs-Public/Procurement/Forms/AllItems.aspx?FilterField1=NegotiationNumber&FilterValue1=UNDP-PAK-01762,1';
    expect(resolveUndpSharepointQuery({ allItemsUrl, negotiationNumber: 'UNDP-PAK-01762' })).toEqual({
      negotiationNumber: 'UNDP-PAK-01762,1',
      filterField: 'NegotiationNumber',
      listDecodedPath: '/sites/Docs-Public/Procurement'
    });
    expect(resolveUndpSharepointQuery({ negotiationNumber: 'UNDP-PAK-01759' }).negotiationNumber).toBe(
      'UNDP-PAK-01759'
    );
  });
});
