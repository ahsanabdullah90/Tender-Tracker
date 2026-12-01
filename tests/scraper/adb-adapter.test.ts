import { describe, expect, it, vi } from 'vitest';
import { getPortalAdapter } from '../../src/server/scrapers/adapters/registry.js';
import { isAdbDetailDiscoveryUrl, isDetailPageDiscoveryUrl } from '../../src/server/domain/detailDiscovery.js';
import {
  adbAdapter,
  isAdbFirmNotice,
  parseAdbDetailHtml,
  parseAdbListingHtml
} from '../../src/server/scrapers/adapters/adbAdapter.js';
import { PORTAL_DEFINITIONS } from '../../src/server/domain/portalList.js';

describe('Upgrade 3.3: Asian Development Bank (adb) Pakistan Adapter', () => {
  it('registers canonical adb portal in PORTAL_DEFINITIONS and adapter registry', () => {
    const portal = PORTAL_DEFINITIONS.find(p => p.id === 'adb');
    expect(portal).toBeDefined();
    expect(portal?.category).toBe('Multilateral');
    expect(portal?.fileCode).toBe('ADB');
    expect(portal?.tier).toBe('playwright');
    expect(portal?.accessMode).toBe('cloudflare');
    expect(getPortalAdapter('adb')).toBe(adbAdapter);

    expect(isAdbDetailDiscoveryUrl('https://www.adb.org/projects/tenders/49042-005-pak-ifb-1', 'adb')).toBe(true);
    expect(isDetailPageDiscoveryUrl('https://www.adb.org/projects/tenders/49042-005-pak-ifb-1', 'adb')).toBe(true);
    expect(isAdbDetailDiscoveryUrl('https://www.adb.org/projects/tenders/country/pakistan', 'adb')).toBe(false);
  });

  it('filters out individual consultants, contract awards, GPNs, and non-Pakistan notices', () => {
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
});
