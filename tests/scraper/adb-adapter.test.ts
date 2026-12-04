import { describe, expect, it, vi } from 'vitest';
import { getPortalAdapter, parseWithAdapters } from '../../src/server/scrapers/adapters/registry.js';
import { isAdbDetailDiscoveryUrl, isDetailPageDiscoveryUrl } from '../../src/server/domain/detailDiscovery.js';
import {
  adbAdapter,
  isAdbFirmNotice,
  parseAdbDetailHtml,
  parseAdbListingHtml
} from '../../src/server/scrapers/adapters/adbAdapter.js';
import { ADB_PAKISTAN_ACTIVE_TENDERS_URL, PORTAL_DEFINITIONS } from '../../src/server/domain/portalList.js';

describe('Upgrade 3.3: Asian Development Bank (adb) Pakistan Adapter', () => {
  it('registers canonical adb portal in PORTAL_DEFINITIONS and adapter registry', () => {
    const portal = PORTAL_DEFINITIONS.find(p => p.id === 'adb');
    expect(portal).toBeDefined();
    expect(portal?.category).toBe('Multilateral');
    expect(portal?.fileCode).toBe('ADB');
    expect(portal?.tier).toBe('playwright');
    expect(portal?.accessMode).toBe('cloudflare');
    expect(portal?.tendersUrl).toBe(ADB_PAKISTAN_ACTIVE_TENDERS_URL);
    expect(portal?.pagination?.param).toBe('searchstax[page]');
    expect(getPortalAdapter('adb')).toBe(adbAdapter);

    expect(isAdbDetailDiscoveryUrl('https://www.adb.org/projects/tenders/49042-005-pak-ifb-1', 'adb')).toBe(true);
    expect(isDetailPageDiscoveryUrl('https://www.adb.org/projects/tenders/49042-005-pak-ifb-1', 'adb')).toBe(true);
    expect(isAdbDetailDiscoveryUrl('https://www.adb.org/projects/tenders/country/pakistan', 'adb')).toBe(false);
  });

  it('filters out individual consultants, contract awards, GPNs, archived notices, and non-Pakistan notices', () => {
    expect(
      isAdbFirmNotice({
        title: 'Supply and Installation of 132kV Grid Substation in Lahore',
        country: 'Pakistan',
        noticeType: 'Invitation for Bids',
        status: 'Active'
      })
    ).toBe(true);

    expect(
      isAdbFirmNotice({
        title: 'National Individual Consultant - Power Sector Economist',
        country: 'Pakistan',
        noticeType: 'Consulting Services Recruitment Notice',
        status: 'Active'
      })
    ).toBe(false);

    expect(
      isAdbFirmNotice({
        title: 'Water Sector Specialist',
        country: 'Pakistan',
        noticeType: 'Individual',
        status: 'Active'
      })
    ).toBe(false);

    expect(
      isAdbFirmNotice({
        title: 'Supply of Transformers',
        country: 'Pakistan',
        noticeType: 'Invitation for Bids',
        status: 'Archived'
      })
    ).toBe(false);

    expect(
      isAdbFirmNotice({
        title: 'Supply of Transformers',
        country: 'Pakistan',
        noticeType: 'Contracts Awarded',
        status: 'Awarded'
      })
    ).toBe(false);

    expect(
      isAdbFirmNotice({
        title: 'Road Upgrading Project',
        country: 'Uzbekistan',
        noticeType: 'Invitation for Bids',
        status: 'Active'
      })
    ).toBe(false);
  });

  it('parses ADB HTML tender tables and enriches detail pages with BidBrief and attachments', async () => {
    const listingHtml = `
      <html>
        <body>
          <table>
            <tbody>
              <tr>
                <td><a href="/projects/tenders/52010-001-pak-solar">Turnkey EPC for 50MW Solar Park in Punjab</a></td>
                <td class="views-field-field-country">Pakistan</td>
                <td class="views-field-field-tender-type">Invitation for Bids</td>
                <td class="views-field-field-loan-number">Loan 4210-PAK</td>
                <td class="views-field-field-deadline">28 Dec 2026</td>
                <td><a href="/sites/default/files/tender-docs/ifb-52010.pdf">IFB PDF</a></td>
              </tr>
              <tr>
                <td><a href="/projects/tenders/52010-002-pak-ind">Individual Consultant - Safeguards Specialist</a></td>
                <td class="views-field-field-country">Pakistan</td>
                <td class="views-field-field-tender-type">CSRN - Individual</td>
                <td class="views-field-field-deadline">30 Dec 2026</td>
              </tr>
              <tr>
                <td><a href="/projects/tenders/52010-003-pak-award">Solar Grid Package Award</a></td>
                <td class="views-field-field-country">Pakistan</td>
                <td class="views-field-field-tender-type">Contracts Awarded</td>
                <td class="views-field-field-deadline">01 Nov 2026</td>
              </tr>
            </tbody>
          </table>
        </body>
      </html>
    `;

    const portal = PORTAL_DEFINITIONS.find(p => p.id === 'adb')!;
    const res = parseAdbListingHtml(listingHtml, portal);
    expect(res.items).toHaveLength(1);
    expect(res.items[0].title).toBe('Turnkey EPC for 50MW Solar Park in Punjab');
    expect(res.items[0].directUrl).toBe('https://www.adb.org/projects/tenders/52010-001-pak-solar');
    expect(res.items[0].referenceNo).toBe('4210-PAK');
    expect(res.items[0].location).toBe('Punjab, Pakistan');
    expect(res.items[0].closingDate).toContain('2026-12-28');
    expect(res.items[0].attachmentUrls).toEqual(['https://www.adb.org/sites/default/files/tender-docs/ifb-52010.pdf']);

    const detailHtml = `
      <main>
        <div class="field">Executing Agency: National Transmission and Despatch Company (NTDC)</div>
        <div class="field">Procurement Method: International Competitive Bidding</div>
        <div class="field">Deadline: 28 Dec 2026</div>
        <div class="field">Scope: Design, supply, and commissioning of 50MW solar PV plant.</div>
        <a href="/sites/default/files/tender-docs/bidding-doc.pdf">Download Bidding Document</a>
      </main>
    `;

    const parsedDetail = parseAdbDetailHtml(detailHtml);
    expect(parsedDetail.issuingOrg).toBe('National Transmission and Despatch Company (NTDC)');
    expect(parsedDetail.bidBrief.bidMethod).toBe('International Competitive Bidding');
    expect(parsedDetail.attachmentUrls).toEqual([
      'https://www.adb.org/sites/default/files/tender-docs/bidding-doc.pdf'
    ]);

    const enriched = await adbAdapter.enrichDetail!({
      tender: {
        id: 'adb-t-1',
        canonical_id: 'adb-t-1',
        portal_id: 'adb',
        portal_name: portal.name,
        title: 'Turnkey EPC for 50MW Solar Park in Punjab',
        organization: 'ADB',
        direct_url: 'https://www.adb.org/projects/tenders/52010-001-pak-solar',
        secondary_sources: [],
        domain_tracks: [],
        matched_keywords: [],
        match_score: 0,
        publish_date: null,
        closing_date: null,
        closing_date_formatted: 'Not Available',
        estimated_value: null,
        location: null,
        description: '',
        reference_no: null,
        cached_dossiers: [],
        has_corrigendum: 0,
        pipeline_status: 'New Opportunity',
        status_notes: '',
        is_bookmarked: 0,
        viewed: 0,
        created_at: '2026-12-01',
        updated_at: '2026-12-01'
      },
      portal,
      existingDossierCount: 0,
      forceRefresh: false,
      fetchHtml: vi.fn().mockResolvedValue(detailHtml)
    });

    expect(enriched?.handled).toBe(true);
    expect(enriched?.fieldUpdates?.organization).toBe('National Transmission and Despatch Company (NTDC)');
    expect(enriched?.fieldUpdates?.closing_date).toContain('2026-12-28');
    expect(enriched?.discoveredUrls).toHaveLength(1);
  });

  it('parses SearchStax tender result cards for Pakistan firm notices and detects unmounted/empty SPA states', () => {
    const portal = PORTAL_DEFINITIONS.find(p => p.id === 'adb')!;
    const searchStaxHtml = `
      <html>
        <body>
          <div id="site-search" class="searchstax-site-search" data-content="tenders">
            <div class="search-feedback-container">Showing 1 - 4 of 4 results</div>
            <div class="searchstax-search-results">
              <div class="searchstax-search-result searchstax-tender-result">
                <div class="searchstax-search-details-container">
                  <div class="searchstax-search-result-description mt-0">
                    <span class="searchstax-search-result-common d-block"><strong>Status:</strong> <span class="status-active">Active</span></span>
                    <span class="searchstax-search-result-common d-block"><strong>Deadline:</strong> 17 Jan 2027</span>
                  </div>
                  <div class="searchstax-search-result-title-container">
                    <a href="https://selfservice.adb.org/OA_HTML/adb/xxcrs/jsp/ADBCmsCsrnDerHomepage.jsp?csrnKey=C1B619" class="searchstax-search-result-title">60009-001: Project Management and Construction Supervision Consultant</a>
                  </div>
                  <div class="searchstax-search-result-description">
                    <span class="searchstax-search-result-common d-block"><strong>Country/Economy:</strong> Pakistan</span>
                    <span class="searchstax-search-result-common d-block"><strong>Sector:</strong> Transport</span>
                    <span class="searchstax-search-result-common"><strong>Posting Date:</strong> <span>19 Sep 2026</span></span>
                  </div>
                  <div class="searchstax-search-result-table mb-0">
                    <span class="searchstax-search-result-common"><strong>Notice Type:</strong><span>Firm</span></span>
                  </div>
                </div>
              </div>

              <div class="searchstax-search-result searchstax-tender-result">
                <div class="searchstax-search-details-container">
                  <div class="searchstax-search-result-description mt-0">
                    <span class="searchstax-search-result-common d-block"><strong>Status:</strong> <span class="status-active">Active</span></span>
                    <span class="searchstax-search-result-common d-block"><strong>Deadline:</strong> 25 Jan 2027</span>
                  </div>
                  <div class="searchstax-search-result-title-container">
                    <a href="https://www.adb.org/sites/default/files/tenders/ifb-e-058049-001-pak.pdf" class="searchstax-search-result-title">58049-001: Procurement of Grid Equipment for Sindh</a>
                  </div>
                  <div class="searchstax-search-result-description">
                    <span class="searchstax-search-result-common d-block"><strong>Country/Economy:</strong> Pakistan</span>
                    <span class="searchstax-search-result-common d-block"><strong>Sector:</strong> Energy</span>
                    <span class="searchstax-search-result-common"><strong>Posting Date:</strong> <span>20 Nov 2026</span></span>
                  </div>
                  <div class="searchstax-search-result-table mb-0">
                    <span class="searchstax-search-result-common"><strong>Notice Type:</strong><span>Invitation for Bids</span></span>
                    <span class="searchstax-search-result-common"><strong>Approval Number:</strong><span>Loan 4497</span></span>
                  </div>
                </div>
              </div>

              <div class="searchstax-search-result searchstax-tender-result">
                <div class="searchstax-search-details-container">
                  <div class="searchstax-search-result-description mt-0">
                    <span class="searchstax-search-result-common d-block"><strong>Status:</strong> <span class="status-active">Active</span></span>
                    <span class="searchstax-search-result-common d-block"><strong>Deadline:</strong> 15 Feb 2027</span>
                  </div>
                  <div class="searchstax-search-result-title-container">
                    <a href="https://www.adb.org/sites/default/files/tenders/ifb-e-060019-g0001-0.pdf" class="searchstax-search-result-title">60019-001: Fiscal Resilience Program</a>
                  </div>
                  <div class="searchstax-search-result-description">
                    <span class="searchstax-search-result-common d-block"><strong>Country/Economy:</strong> Samoa</span>
                    <span class="searchstax-search-result-common"><strong>Posting Date:</strong> <span>20 Nov 2026</span></span>
                  </div>
                  <div class="searchstax-search-result-table mb-0">
                    <span class="searchstax-search-result-common"><strong>Notice Type:</strong><span>Invitation for Bids</span></span>
                  </div>
                </div>
              </div>

              <div class="searchstax-search-result searchstax-tender-result">
                <div class="searchstax-search-details-container">
                  <div class="searchstax-search-result-description mt-0">
                    <span class="searchstax-search-result-common d-block"><strong>Status:</strong> <span class="status-active">Active</span></span>
                    <span class="searchstax-search-result-common d-block"><strong>Deadline:</strong> 28 Jan 2027</span>
                  </div>
                  <div class="searchstax-search-result-title-container">
                    <a href="https://selfservice.adb.org/OA_HTML/adb/xxcrs/jsp/ADBCmsCsrnDerHomepage.jsp?csrnKey=IND123" class="searchstax-search-result-title">60010-001: Individual Safeguards Advisor</a>
                  </div>
                  <div class="searchstax-search-result-description">
                    <span class="searchstax-search-result-common d-block"><strong>Country/Economy:</strong> Pakistan</span>
                  </div>
                  <div class="searchstax-search-result-table mb-0">
                    <span class="searchstax-search-result-common"><strong>Notice Type:</strong><span>Individual</span></span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </body>
      </html>
    `;

    const parsed = parseAdbListingHtml(searchStaxHtml, portal);
    expect(parsed.items).toHaveLength(2);
    expect(parsed.items[0].title).toBe('60009-001: Project Management and Construction Supervision Consultant');
    expect(parsed.items[0].referenceNo).toBe('60009-001');
    expect(parsed.items[0].directUrl).toContain('selfservice.adb.org');
    expect(parsed.items[0].publishDate).toContain('2026-09-19');
    expect(parsed.items[0].closingDate).toContain('2027-01-17');
    expect(parsed.items[0].location).toBe('Pakistan');

    expect(parsed.items[1].title).toBe('58049-001: Procurement of Grid Equipment for Sindh');
    expect(parsed.items[1].directUrl).toBe('https://www.adb.org/sites/default/files/tenders/ifb-e-058049-001-pak.pdf');
    expect(parsed.items[1].attachmentUrls).toEqual([
      'https://www.adb.org/sites/default/files/tenders/ifb-e-058049-001-pak.pdf'
    ]);
    expect(parsed.items[1].location).toBe('Sindh, Pakistan');
    expect(parsed.items[1].closingDate).toContain('2027-01-25');

    // Unmounted SearchStax SPA shell (Cloudflare blocked searchstax assets) triggers HITL
    const unmountedShell = `
      <html>
        <body>
          <nav><a href="/projects/tenders">Tenders</a></nav>
          <div id="site-search" class="searchstax-site-search" data-content="tenders"></div>
        </body>
      </html>
    `;
    expect(parseWithAdapters(unmountedShell, portal)).toEqual({ items: [], hitlRequired: true });

    // Mounted SearchStax page with zero Pakistan firm results stops cleanly instead of falling back to genericAdapter
    const mountedEmpty = `
      <html>
        <body>
          <nav><a href="/documents/procurement-guidelines.pdf">Procurement Guidelines</a></nav>
          <div id="site-search" class="searchstax-site-search" data-content="tenders">
            <div class="search-feedback-container">Showing 0 results</div>
            <div class="searchstax-search-results"></div>
          </div>
        </body>
      </html>
    `;
    expect(parseWithAdapters(mountedEmpty, portal)).toEqual({ items: [], hitlRequired: false });
  });

  it('distinguishes hard Cloudflare WAF blocks from interactive Turnstile/JS challenges', () => {
    const portal = PORTAL_DEFINITIONS.find(p => p.id === 'adb')!;
    const hardWafHtml = `
      <html>
        <head><title>Attention Required! | Cloudflare</title></head>
        <body>
          <h1>Sorry, you have been blocked</h1>
          <p>Why have I been blocked? This website is using a security service to protect itself from online attacks.</p>
        </body>
      </html>
    `;
    expect(parseWithAdapters(hardWafHtml, portal)).toEqual({ items: [], hitlRequired: false, wafBlocked: true });

    const interactiveChallengeHtml = `
      <html>
        <head><title>Just a moment...</title></head>
        <body>
          <div id="cf-browser-verification">Checking if the site connection is secure</div>
        </body>
      </html>
    `;
    expect(parseWithAdapters(interactiveChallengeHtml, portal)).toEqual({ items: [], hitlRequired: true });
  });
});
