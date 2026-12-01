import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PORTAL_DEFINITIONS } from '../../src/server/domain/portalList.js';
import { isDetailPageDiscoveryUrl } from '../../src/server/domain/detailDiscovery.js';
import {
  extractWorldBankNoticeId,
  isWorldBankFirmNotice,
  parseWorldBankDeadline,
  mapWorldBankRecordToScrapedItem,
  scrapeWorldBankPortal,
  worldbankAdapter,
  WORLDBANK_PAGE_SIZE,
  type WorldBankNoticeRecord
} from '../../src/server/scrapers/adapters/worldbankAdapter.js';
import { getPortalAdapter } from '../../src/server/scrapers/adapters/registry.js';

describe('World Bank Procurement Notices (Pakistan) Adapter (worldbank)', () => {
  const wbPortal = PORTAL_DEFINITIONS.find(p => p.id === 'worldbank')!;
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('registers worldbank in PORTAL_DEFINITIONS and routes through worldbankAdapter + detail discovery', () => {
    expect(wbPortal).toBeDefined();
    expect(wbPortal.fileCode).toBe('WB');
    expect(wbPortal.tier).toBe('http');
    expect(getPortalAdapter('worldbank')).toBe(worldbankAdapter);
    expect(
      extractWorldBankNoticeId('https://projects.worldbank.org/en/projects-operations/procurement-detail/op00484382')
    ).toBe('OP00484382');
    expect(
      isDetailPageDiscoveryUrl(
        'https://projects.worldbank.org/en/projects-operations/procurement-detail/OP00484382',
        'worldbank'
      )
    ).toBe(true);
  });

  it('filters firm notices vs INDV/award/cancelled/foreign entries and parses PKT deadlines accurately', () => {
    expect(
      isWorldBankFirmNotice({
        project_ctry_name: 'Pakistan',
        notice_status: 'Published',
        notice_type: 'Invitation for Bids',
        procurement_method_code: 'RFB'
      })
    ).toBe(true);
    expect(
      isWorldBankFirmNotice({
        project_ctry_name: 'Pakistan',
        procurement_method_code: 'INDV',
        bid_reference_no: 'PK-PROJ-1-CS-INDV'
      })
    ).toBe(false);
    expect(
      isWorldBankFirmNotice({
        project_ctry_name: 'Pakistan',
        procurement_method_name: 'Individual Consultant Selection'
      })
    ).toBe(false);
    expect(isWorldBankFirmNotice({ project_ctry_name: 'Pakistan', notice_type: 'Contract Award' })).toBe(false);
    expect(isWorldBankFirmNotice({ project_ctry_name: 'Pakistan', notice_type: 'General Procurement Notice' })).toBe(
      false
    );
    expect(isWorldBankFirmNotice({ project_ctry_name: 'Pakistan', notice_status: 'Cancelled' })).toBe(false);
    expect(isWorldBankFirmNotice({ project_ctry_name: 'Nigeria', notice_status: 'Published' })).toBe(false);

    expect(parseWorldBankDeadline('2026-12-17T00:00:00Z', '11:30')).toBe(
      new Date('2026-12-17T11:30:00+05:00').toISOString()
    );
    expect(parseWorldBankDeadline('2026-12-17T00:00:00Z', '00:00')).toBe(
      new Date('2026-12-17T17:00:00+05:00').toISOString()
    );
    expect(parseWorldBankDeadline('2026-12-17T00:00:00Z', null)).toBe(
      new Date('2026-12-17T17:00:00+05:00').toISOString()
    );
  });

  it('maps active Pakistan firm record with location, corrigendum flag, and downloadable attachments', () => {
    const nowMs = Date.parse('2026-12-01T00:00:00Z');
    const rec: WorldBankNoticeRecord = {
      id: 'OP00484382',
      notice_type: 'Addendum / Invitation for Bids',
      notice_status: 'Published',
      noticedate: '15-Nov-2026',
      submission_deadline_date: '2026-12-20T00:00:00Z',
      submission_deadline_time: '14:00',
      project_ctry_name: 'Pakistan',
      project_name: 'Strengthening Social Protection Delivery System in Sindh',
      bid_reference_no: 'PK-SPA-573567-NC-RFB',
      bid_description: 'Hiring of Media Communications Firm',
      procurement_group: 'NC',
      procurement_method_code: 'RFB',
      procurement_method_name: 'Request for Bids',
      contact_organization: 'Sindh Social Protection Authority',
      contact_address: 'Phase-6, DHA, Karachi (Sindh)',
      notice_text: '<p>Download bidding document at https://spa.gos.pk/rfp/media-rfp.pdf&nbsp;for full terms.</p>'
    };

    const item = mapWorldBankRecordToScrapedItem(rec, nowMs);
    expect(item).not.toBeNull();
    expect(item!.referenceNo).toBe('PK-SPA-573567-NC-RFB');
    expect(item!.title).toBe('Hiring of Media Communications Firm');
    expect(item!.organization).toBe('Sindh Social Protection Authority');
    expect(item!.location).toBe('Karachi, Pakistan');
    expect(item!.isCorrigendum).toBe(true);
    expect(item!.directUrl).toBe('https://projects.worldbank.org/en/projects-operations/procurement-detail/OP00484382');
    expect(item!.attachmentUrls).toContain('https://spa.gos.pk/rfp/media-rfp.pdf');

    // Already expired row is filtered out
    const expired = mapWorldBankRecordToScrapedItem(
      { ...rec, submission_deadline_date: '2026-11-10T00:00:00Z' },
      nowMs
    );
    expect(expired).toBeNull();
  });

  it('scrapeWorldBankPortal retries transient 503s, stops on all-expired pages, and preserves page 1 on page 2 failure', async () => {
    const futureDate = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10) + 'T00:00:00Z';
    const pastDate = '2020-01-01T00:00:00Z';
    const page1Records: WorldBankNoticeRecord[] = Array.from({ length: WORLDBANK_PAGE_SIZE }, (_, idx) => ({
      id: `OP00900${String(idx).padStart(3, '0')}`,
      notice_type: 'Invitation for Bids',
      notice_status: 'Published',
      submission_deadline_date: futureDate,
      project_ctry_name: 'Pakistan',
      bid_reference_no: `PK-WB-2026-${idx + 10}`,
      bid_description: `Consultancy Package ${idx + 1} for Digital Governance`,
      procurement_method_code: 'QCBS',
      contact_organization: 'Federal Ministry Islamabad'
    }));

    let calls = 0;
    global.fetch = vi.fn().mockImplementation(async (input: any) => {
      calls++;
      const url = String(input);
      if (calls === 1) {
        return { ok: false, status: 503, text: async () => 'Busy' } as any;
      }
      if (url.includes('os=0')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({ total: '100', procnotices: Object.fromEntries(page1Records.map((r, i) => [`k${i}`, r])) })
        } as any;
      }
      // Page 2 has only expired entries
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            total: '100',
            procnotices: {
              old: {
                id: 'OP00100001',
                notice_status: 'Published',
                project_ctry_name: 'Pakistan',
                submission_deadline_date: pastDate,
                bid_description: 'Old Closed Assignment'
              }
            }
          })
      } as any;
    }) as any;

    const res = await scrapeWorldBankPortal(wbPortal, { depth: 'quick' });
    expect(calls).toBe(3); // 1 transient failure + page 1 + page 2 all-expired early stop
    expect(res.pagesScanned).toBe(2);
    expect(res.items).toHaveLength(WORLDBANK_PAGE_SIZE);

    // Partial preservation when page 2 permanently fails
    let p2Calls = 0;
    global.fetch = vi.fn().mockImplementation(async () => {
      p2Calls++;
      if (p2Calls === 1) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ procnotices: page1Records }) } as any;
      }
      return { ok: false, status: 400, text: async () => 'Bad request' } as any;
    }) as any;

    const partialRes = await scrapeWorldBankPortal(wbPortal, { depth: 'quick' });
    expect(partialRes.items).toHaveLength(WORLDBANK_PAGE_SIZE);
    expect(partialRes.pagesScanned).toBe(1);
  });

  it('worldbankAdapter.enrichDetail fetches single-notice detail without calling fetchHtml', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          procnotices: {
            n1: {
              id: 'OP00484382',
              project_name: 'Sindh Social Protection Delivery System',
              bid_description: 'Hiring of Media Communications Firm',
              bid_reference_no: 'PK-SPA-573567-NC-RFB',
              procurement_group: 'NC',
              procurement_method_name: 'Request for Bids',
              contact_organization: 'Sindh Social Protection Authority',
              contact_address: 'Karachi, Sindh',
              notice_text: '<p>Full notice scope and TOR details. Attach https://spa.gos.pk/docs/tor.pdf</p>'
            }
          }
        })
    }) as any;

    const fetchHtmlMock = vi.fn();
    const res = await worldbankAdapter.enrichDetail!({
      tender: {
        id: 't-wb-1',
        portal_id: 'worldbank',
        title: 'Hiring of Media Communications Firm',
        organization: 'Sindh Social Protection Authority',
        direct_url: 'https://projects.worldbank.org/en/projects-operations/procurement-detail/OP00484382',
        description: '',
        attachment_urls: [],
        bid_brief: null
      } as any,
      portal: wbPortal,
      existingDossierCount: 0,
      forceRefresh: false,
      fetchHtml: fetchHtmlMock
    });

    expect(fetchHtmlMock).not.toHaveBeenCalled();
    expect(res?.handled).toBe(true);
    expect(res?.checked).toBe(true);
    expect(res?.fieldUpdates?.bid_brief?.bidMethod).toBe('Request for Bids • NC');
    expect(res?.extractedText).toContain('PK-SPA-573567-NC-RFB');
    expect(res?.discoveredUrls).toContain('https://spa.gos.pk/docs/tor.pdf');
  });
});
