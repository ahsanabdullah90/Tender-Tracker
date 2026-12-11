import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  kptevtaAdapter,
  KPTEVTA_WP_API_URL,
  parseKpTevtaWpPost,
  scrapeKpTevtaPortal
} from '../../src/server/scrapers/adapters/kptevtaAdapter.js';
import { initDatabase } from '../../src/server/db/index.js';
import { getPortalAdapter } from '../../src/server/scrapers/adapters/registry.js';
import { PORTAL_DEFINITIONS } from '../../src/server/domain/portalList.js';
import { isKpTevtaDetailDiscoveryUrl } from '../../src/server/domain/detailDiscovery.js';

describe('KP-TEVTA portal adapter & pagination', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
    initDatabase();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('registers kptevta canonically in PORTAL_DEFINITIONS and registry', () => {
    const def = PORTAL_DEFINITIONS.find(p => p.id === 'kptevta');
    expect(def, 'PORTAL_DEFINITIONS[kptevta]').toBeDefined();
    expect(def!.category).toBe('Tech & Skills');
    expect(def!.tier).toBe('http');
    expect(def!.accessMode).toBe('public');
    expect(def!.fileCode).toMatch(/^[A-Z0-9]{2,8}$/);
    expect(getPortalAdapter('kptevta').portalIds).toContain('kptevta');
    expect(def!.pagination).toEqual({
      kind: 'api',
      maxPages: 3,
      quickMaxPages: 2,
      deepMaxPages: 5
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
});
