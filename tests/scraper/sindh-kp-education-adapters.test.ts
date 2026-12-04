import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  kpitbAdapter,
  kptevtaAdapter,
  stevtaAdapter,
  sefAdapter,
  KPTEVTA_WP_API_URL,
  parseKpTevtaWpPost,
  scrapeKpTevtaPortal,
  normalizeAttachmentSlashes
} from '../../src/server/scrapers/adapters/sindhKpEducationAdapters.js';
import { initDatabase } from '../../src/server/db/index.js';
import { getPortalAdapter } from '../../src/server/scrapers/adapters/registry.js';
import { PORTAL_DEFINITIONS } from '../../src/server/domain/portalList.js';
import { isKpTevtaDetailDiscoveryUrl } from '../../src/server/domain/detailDiscovery.js';
import { parsePortalHtml, buildAspNetPostBackBody } from '../../src/server/scrapers/portalParsers.js';
import { scrapePortal, configureCrawlerPorts, resetCrawlerPorts } from '../../src/server/scrapers/crawlerEngine.js';

describe('Sindh & KP education/training portal adapters & pagination', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
    initDatabase();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    resetCrawlerPorts();
  });

  it('registers kpitb, kptevta, stevta, and sef canonically in PORTAL_DEFINITIONS and registry', () => {
    const ids = ['kpitb', 'kptevta', 'stevta', 'sef'] as const;
    for (const id of ids) {
      const def = PORTAL_DEFINITIONS.find(p => p.id === id);
      expect(def, `PORTAL_DEFINITIONS[${id}]`).toBeDefined();
      expect(def!.category).toBe('Tech & Skills');
      expect(def!.tier).toBe('http');
      expect(def!.accessMode).toBe('public');
      expect(def!.fileCode).toMatch(/^[A-Z0-9]{2,8}$/);
      expect(getPortalAdapter(id).portalIds).toContain(id);
    }

    expect(PORTAL_DEFINITIONS.find(p => p.id === 'kpitb')?.pagination).toEqual({
      kind: 'query',
      param: 'page',
      maxPages: 3,
      quickMaxPages: 2,
      deepMaxPages: 4
    });
    expect(PORTAL_DEFINITIONS.find(p => p.id === 'kptevta')?.pagination).toEqual({
      kind: 'api',
      maxPages: 3,
      quickMaxPages: 2,
      deepMaxPages: 5
    });
    expect(PORTAL_DEFINITIONS.find(p => p.id === 'stevta')?.pagination).toEqual({
      kind: 'postback',
      maxPages: 2,
      quickMaxPages: 2,
      deepMaxPages: 3
    });
    expect(PORTAL_DEFINITIONS.find(p => p.id === 'sef')?.pagination).toBeUndefined();
  });

  describe('KPITB adapter & ?page=N pagination', () => {
    const kpitb = PORTAL_DEFINITIONS.find(p => p.id === 'kpitb')!;

    it('parses ordinal publish dates, Bid Submission PKT timestamps, and prioritizes TenderDocument PDFs', () => {
      const html = `
        <ul class="career-list tender">
          <li>
            <div class="heading"><h4>HIRING OF CONSULTANCY FIRM FOR THIRD-PARTY INSTITUTIONAL ASSESSMENT OF KPITB</h4></div>
            <div><p>Published Date:</p><h4>5th Nov, 2026</h4></div>
            <div><p>Bid Submission:</p><h4>November 12, 2026 11:00 AM</h4></div>
            <div><p>Bid Opening:</p><h4>November 12, 2026 11:30 AM</h4></div>
            <div><a href="/TenderAds/1793_ad.pdf">Ad</a><a href="/TenderDocument/1793_rfp.pdf">RFP</a></div>
          </li>
          <li>
            <div class="heading"><h4>Technical Evaluation Report for IT Infrastructure</h4></div>
            <div><p>Published Date:</p><h4>1st Nov, 2026</h4></div>
            <div><a href="/TenderAds/eval.pdf">Eval</a></div>
          </li>
        </ul>
      `;

      const res = parsePortalHtml(html, kpitb);
      expect(res.hitlRequired).toBe(false);
      expect(res.items).toHaveLength(1);
      expect(res.items[0].title).toContain('THIRD-PARTY INSTITUTIONAL ASSESSMENT');
      expect(res.items[0].publishDate?.slice(0, 10)).toBe('2026-11-05');
      expect(res.items[0].closingDate).toBe('2026-11-12T06:00:00.000Z');
      expect(res.items[0].directUrl).toBe('https://kpitb.gov.pk/TenderDocument/1793_rfp.pdf');
      expect(res.items[0].attachmentUrls).toEqual([
        'https://kpitb.gov.pk/TenderDocument/1793_rfp.pdf',
        'https://kpitb.gov.pk/TenderAds/1793_ad.pdf'
      ]);
      expect(typeof kpitbAdapter.parseHtml).toBe('function');
    });

    it('paginates ?page=2 via scrapePortal and stops on empty pages', async () => {
      const page1Html = `
        <ul class="career-list tender">
          <li>
            <div class="heading"><h4>Development of Provincial Digital Skills Portal Phase II</h4></div>
            <div><p>Published Date:</p><h4>1st Dec, 2026</h4></div>
            <div><p>Bid Submission:</p><h4>December 20, 2026 11:00 AM</h4></div>
            <div><a href="/TenderDocument/p1.pdf">RFP</a></div>
          </li>
        </ul>
      `;
      const page2Html = `
        <ul class="career-list tender">
          <li>
            <div class="heading"><h4>Procurement of Cloud Security Audit Services for KPITB</h4></div>
            <div><p>Published Date:</p><h4>28th Nov, 2026</h4></div>
            <div><p>Bid Submission:</p><h4>December 18, 2026 02:00 PM</h4></div>
            <div><a href="/TenderDocument/p2.pdf">RFP</a></div>
          </li>
        </ul>
      `;

      const requestedUrls: string[] = [];
      configureCrawlerPorts({
        fetchHtml: vi.fn(async (url: string) => {
          requestedUrls.push(url);
          return url.includes('page=2') ? page2Html : page1Html;
        }),
        sleep: vi.fn(async () => undefined)
      });

      const res = await scrapePortal(kpitb, { depth: 'quick' });
      expect(requestedUrls).toEqual(['https://kpitb.gov.pk/tender', 'https://kpitb.gov.pk/tender?page=2']);
      expect(res.pagesScanned).toBe(2);
      expect(res.items).toHaveLength(2);
    });
  });

  describe('KP-TEVTA WP REST pagination, advert images & SSR fallback', () => {
    const kptevta = PORTAL_DEFINITIONS.find(p => p.id === 'kptevta')!;

    it('matches only post detail slugs in isKpTevtaDetailDiscoveryUrl', () => {
      expect(
        isKpTevtaDetailDiscoveryUrl('https://kptevta.gov.pk/request-for-proposal-integrated-erp-odoo/', 'kptevta')
      ).toBe(true);
      expect(isKpTevtaDetailDiscoveryUrl('https://kptevta.gov.pk/category/tender/', 'kptevta')).toBe(false);
      expect(isKpTevtaDetailDiscoveryUrl('https://kptevta.gov.pk/tenders/', 'kptevta')).toBe(false);
    });

    it('decodes HTML entities, extracts PDF and advert JPEG URLs, and honors DL-8 no-invented-deadline rule', () => {
      const mapped = parseKpTevtaWpPost(
        {
          id: 7631,
          date: '2026-10-07T16:58:33',
          link: 'https://kptevta.gov.pk/rfp-erp-odoo/',
          title: { rendered: 'Request for Proposal &#8211; Integrated Training ERP' },
          content: {
            rendered:
              '<p><img src="https://kptevta.gov.pk/wp-content/uploads/2026/10/advert.jpeg" /></p>' +
              '<p><a href="https://kptevta.gov.pk/wp-content/uploads/2026/10/rfp-erp.pdf">Download RFP</a></p>'
          }
        },
        kptevta
      );
      expect(mapped).not.toBeNull();
      expect(mapped!.title).toBe('Request for Proposal – Integrated Training ERP');
      expect(mapped!.closingDate).toBeNull();
      expect(mapped!.publishDate).toBeTruthy();
      expect(mapped!.attachmentUrls).toEqual([
        'https://kptevta.gov.pk/wp-content/uploads/2026/10/rfp-erp.pdf',
        'https://kptevta.gov.pk/wp-content/uploads/2026/10/advert.jpeg'
      ]);
    });

    it('honors X-WP-TotalPages and stops when quick-scan reaches posts older than 90 days', async () => {
      const fetchMock = vi.fn().mockImplementation(async (url: string) => {
        const page = Number(new URL(url).searchParams.get('page'));
        if (page === 1) {
          return {
            ok: true,
            status: 200,
            headers: new Headers({ 'x-wp-totalpages': '5' }),
            json: async () =>
              Array.from({ length: 20 }, (_, i) => ({
                id: 800 + i,
                date: '2026-12-01T10:00:00',
                link: `https://kptevta.gov.pk/post-${i}/`,
                title: { rendered: `Hiring of Training Delivery Partner Batch ${i}` },
                content: {
                  rendered: `<a href="https://kptevta.gov.pk/wp-content/uploads/2026/12/rfp-${i}.pdf">PDF</a>`
                }
              }))
          };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'x-wp-totalpages': '5' }),
          json: async () => [
            {
              id: 500,
              date: '2026-06-01T10:00:00',
              link: 'https://kptevta.gov.pk/old-post/',
              title: { rendered: 'Old Procurement of Workshop Tools for Swabi' },
              content: { rendered: '' }
            }
          ]
        };
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const res = await scrapeKpTevtaPortal(kptevta, {
        depth: 'quick',
        nowMs: Date.parse('2026-12-04T05:00:00Z')
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(res.pagesScanned).toBe(2);
      expect(res.items).toHaveLength(21);
      expect(String(fetchMock.mock.calls[0][0])).toContain(KPTEVTA_WP_API_URL);
    });

    it('stops at X-WP-TotalPages and retains page 1 if page 2 fails transiently', async () => {
      let attempt = 0;
      const fetchMock = vi.fn().mockImplementation(async () => {
        attempt++;
        if (attempt === 1) {
          return {
            ok: true,
            status: 200,
            headers: new Headers({ 'x-wp-totalpages': '2' }),
            json: async () =>
              Array.from({ length: 20 }, (_, i) => ({
                id: 900 + i,
                date: '2026-12-02T09:00:00',
                link: `https://kptevta.gov.pk/latest-${i}/`,
                title: { rendered: `Request for Proposal Training Package ${i}` },
                content: { rendered: '' }
              }))
          };
        }
        return { ok: false, status: 503, headers: new Headers(), json: async () => ({}) };
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const res = await scrapeKpTevtaPortal(kptevta, {
        depth: 'deep',
        nowMs: Date.parse('2026-12-04T05:00:00Z')
      });
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(res.pagesScanned).toBe(1);
      expect(res.items).toHaveLength(20);
      expect(typeof kptevtaAdapter.scrapeListings).toBe('function');
    });

    it('retries a transient page-1 fetch failed error once and succeeds on attempt 2', async () => {
      let attempt = 0;
      const fetchMock = vi.fn().mockImplementation(async () => {
        attempt++;
        if (attempt === 1) {
          throw new TypeError('fetch failed');
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'x-wp-totalpages': '1' }),
          json: async () => [
            {
              id: 951,
              date: '2026-12-03T10:00:00',
              link: 'https://kptevta.gov.pk/rfp-lab-equipment/',
              title: { rendered: 'Procurement of Vocational Lab Equipment for Peshawar' },
              content: {
                rendered: '<a href="https://kptevta.gov.pk/wp-content/uploads/2026/12/lab.pdf">PDF</a>'
              }
            }
          ]
        };
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const res = await scrapeKpTevtaPortal(kptevta, {
        depth: 'quick',
        nowMs: Date.parse('2026-12-04T05:00:00Z')
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(res.pagesScanned).toBe(1);
      expect(res.items).toHaveLength(1);
      expect(res.items[0].title).toContain('Vocational Lab Equipment');
    });
  });

  describe('STEVTA adapter & multi-form ASP.NET lnkNext postback pagination', () => {
    const stevta = PORTAL_DEFINITIONS.find(p => p.id === 'stevta')!;

    it('extracts .card notices with publish-only dates (DL-8) and builds lnkNext postback payload from closest form', async () => {
      const stevtaPage1 = `
        <html><body>
          <form id="searchForm" action="./Search.aspx">
            <input type="hidden" name="__VIEWSTATE" value="SEARCH_VS" />
          </form>
          <form id="ctl00" action="./Tenders.aspx">
            <input type="hidden" name="__VIEWSTATE" value="TENDER_VS" />
            <input type="hidden" name="__EVENTVALIDATION" value="TENDER_EV" />
            <select name="ctl00$ContentPlaceHolder1$ddlYear"><option value="2026" selected="selected">2026</option></select>
            <div class="card"><div class="card-body">
              <div class="date-month"><span class="date">28</span><!-- old --><span class="month">July</span><span class="month">2026</span></div>
              <h4 class="title"><a href="javascript:void(0)">NIT</a></h4>
              <div class="excerpt">Outsourcing Services for Visiting Faculty and Training Managers at STEVTA</div>
              <a class="read-more" href="Downloads/1617.pdf">Download</a>
            </div></div>
            <a id="ContentPlaceHolder1_lnkNext" href="javascript:__doPostBack('ctl00$ContentPlaceHolder1$lnkNext','')">Next</a>
          </form>
        </body></html>
      `;
      const stevtaPage2 = `
        <html><body>
          <form id="ctl00" action="./Tenders.aspx">
            <input type="hidden" name="__VIEWSTATE" value="TENDER_VS_2" />
            <div class="card"><div class="card-body">
              <div class="date-month"><span class="date">23</span><span class="month">December</span><span class="month">2025</span></div>
              <h4 class="title"><a href="javascript:void(0)">Invitation of BID</a></h4>
              <div class="excerpt">Procurement of Vocational Workshop Machinery for STEVTA Institutes</div>
              <a class="read-more" href="Downloads/1510.pdf">Download</a>
            </div></div>
            <a id="ContentPlaceHolder1_lnkNext" class="aspNetDisabled" disabled="disabled" href="javascript:__doPostBack('ctl00$ContentPlaceHolder1$lnkNext','')">Next</a>
          </form>
        </body></html>
      `;

      const parsed = parsePortalHtml(stevtaPage1, stevta);
      expect(parsed.items).toHaveLength(1);
      expect(parsed.items[0].title).toContain('Outsourcing Services for Visiting Faculty');
      expect(parsed.items[0].closingDate).toBeNull();
      expect(parsed.items[0].publishDate).toBe('2026-07-27T19:00:00.000Z');
      expect(parsed.items[0].directUrl).toBe('https://stevta.gos.pk/Downloads/1617.pdf');

      const body = buildAspNetPostBackBody(stevtaPage1, 2);
      expect(body).not.toBeNull();
      const params = new URLSearchParams(body!);
      expect(params.get('__VIEWSTATE')).toBe('TENDER_VS');
      expect(params.get('__EVENTVALIDATION')).toBe('TENDER_EV');
      expect(params.get('__EVENTTARGET')).toBe('ctl00$ContentPlaceHolder1$lnkNext');
      expect(params.get('ctl00$ContentPlaceHolder1$ddlYear')).toBe('2026');
      expect(buildAspNetPostBackBody(stevtaPage2, 3)).toBeNull();

      const postFormSpy = vi.fn(async () => ({ html: stevtaPage2, finalUrl: stevta.tendersUrl }));
      configureCrawlerPorts({
        fetchHtml: vi.fn(async () => stevtaPage1),
        postForm: postFormSpy,
        sleep: vi.fn(async () => undefined)
      });

      const crawled = await scrapePortal(stevta, { depth: 'quick' });
      expect(postFormSpy).toHaveBeenCalledTimes(1);
      expect(crawled.pagesScanned).toBe(2);
      expect(crawled.items).toHaveLength(2);
      expect(typeof stevtaAdapter.parseHtml).toBe('function');
    });
  });

  describe('SEF adapter', () => {
    const sef = PORTAL_DEFINITIONS.find(p => p.id === 'sef')!;

    it('keeps open rows, skips rows with Bid Report / Contract links, and normalizes double slashes', () => {
      const html = `
        <table id="example">
          <thead><tr><th>S No</th><th>Title</th><th>Tender Opening Date</th><th>Bid Document</th><th>Bid Report</th><th>Contract Report</th><th>Contract</th></tr></thead>
          <tbody>
            <tr>
              <td>1</td>
              <td>Hiring of Chartered Accountant Firm for Audit (SEF/NP/26-27/01)</td>
              <td>18-08-2026</td>
              <td><a href="https://sef.org.pk/public/files//1785_img.png">Img</a><a href="https://sef.org.pk/public/files//1785_doc.pdf">PDF</a></td>
              <td><a href=""></a></td><td></td><td></td>
            </tr>
            <tr>
              <td>2</td>
              <td>Procurement of Stationery Items (Awarded)</td>
              <td>27-04-2026</td>
              <td><a href="https://sef.org.pk/public/files/doc.pdf">PDF</a></td>
              <td><a href="https://sef.org.pk/public/files//report.pdf">Report</a></td>
              <td></td>
              <td><a href="https://sef.org.pk/public/files//contract.pdf">Contract</a></td>
            </tr>
          </tbody>
        </table>
      `;

      expect(normalizeAttachmentSlashes('https://sef.org.pk/public/files//1785_doc.pdf')).toBe(
        'https://sef.org.pk/public/files/1785_doc.pdf'
      );
      const res = parsePortalHtml(html, sef);
      expect(res.items).toHaveLength(1);
      expect(res.items[0].referenceNo).toBe('SEF/NP/26-27/01');
      expect(res.items[0].closingDate).toBe('2026-08-18T09:00:00.000Z');
      expect(res.items[0].directUrl).toBe('https://sef.org.pk/public/files/1785_doc.pdf');
      expect(res.items[0].attachmentUrls).toEqual([
        'https://sef.org.pk/public/files/1785_doc.pdf',
        'https://sef.org.pk/public/files/1785_img.png'
      ]);
      expect(typeof sefAdapter.parseHtml).toBe('function');
    });
  });
});
