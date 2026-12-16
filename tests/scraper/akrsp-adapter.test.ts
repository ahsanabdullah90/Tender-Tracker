import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PORTAL_DEFINITIONS } from '../../src/server/domain/portalList.js';
import { akrspAdapter, AKRSP_WP_API_URL, scrapeAkrspPortal } from '../../src/server/scrapers/adapters/akrspAdapter.js';
import {
  AKRSP_ORGANIZATION,
  parseAkrspDate,
  parseAkrspDetailHtml,
  parseAkrspWpPost,
  type AkrspWpPost
} from '../../src/server/scrapers/adapters/akrspParsing.js';
import { getPortalAdapter } from '../../src/server/scrapers/adapters/registry.js';

const FIXTURES = join(__dirname, '..', 'fixtures', 'portals', 'akrsp');
const posts = JSON.parse(readFileSync(join(FIXTURES, 'posts.json'), 'utf8')) as AkrspWpPost[];
const detailHtml = readFileSync(join(FIXTURES, 'detail-14456.html'), 'utf8');
const portal = PORTAL_DEFINITIONS.find(p => p.id === 'akrsp')!;
const NOW = Date.parse('2026-12-12T06:00:00Z');

function mockFeed(pages: AkrspWpPost[][]) {
  const fetchMock = vi.fn().mockImplementation(async (url: string) => {
    const page = Number(new URL(url).searchParams.get('page'));
    return new Response(JSON.stringify(pages[page - 1] ?? []), {
      status: 200,
      headers: { 'content-type': 'application/json', 'x-wp-totalpages': String(pages.length) }
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('AKRSP portal adapter', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is a public donor portal registered with its own adapter', () => {
    expect(portal).toBeDefined();
    expect(portal.category).toBe('Multilateral');
    expect(portal.accessMode).toBe('public');
    expect(portal.baseUrl).toBe('https://akrsp.org.pk');
    expect(getPortalAdapter('akrsp')).toBe(akrspAdapter);
  });

  it('reads day-first dates', () => {
    // A date with no time gets the 14:00 PKT default instant, never a bare date (D7-5)
    expect(parseAkrspDate('17/12/2026')).toBe('2026-12-17T09:00:00.000Z');
    expect(parseAkrspDate('7/1/2027')).toBe('2027-01-07T09:00:00.000Z');
    expect(parseAkrspDate('31/13/2026')).toBeNull();
  });

  it('reads the closing date and location from a saved detail page', () => {
    expect(parseAkrspDetailHtml(detailHtml)).toEqual({
      closingDate: '2026-12-17T09:00:00.000Z',
      location: 'AKRSP Regional Programme Office, near Shahi Qilla, Chitral'
    });
  });

  it('maps saved REST posts with title, publish date and bidding documents', () => {
    const mapped = posts.map(p => parseAkrspWpPost(p, portal)).filter(Boolean);
    expect(mapped.length).toBe(posts.length);
    const first = mapped[0]!;
    expect(first.title).toBe('Supply and Delivery of Organic Fertilizer');
    expect(first.organization).toBe(AKRSP_ORGANIZATION);
    expect(first.directUrl).toBe('https://akrsp.org.pk/tender/14456/');
    expect(first.publishDate).toBeTruthy();
    for (const item of mapped) {
      expect(item!.attachmentUrls!.length).toBeGreaterThan(0);
      for (const url of item!.attachmentUrls!) expect(url).toMatch(/^https:\/\/akrsp\.org\.pk\/wp-content\/uploads\//);
    }
  });

  it('never invents a closing date when the body has no deadline line (DL-8)', () => {
    const mapped = parseAkrspWpPost(
      {
        date: '2026-12-01T10:00:00',
        link: 'https://akrsp.org.pk/tender/1/',
        title: { rendered: 'Supply of Solar Panels &amp; Batteries' },
        content: { rendered: '<p>Published 01/12/2026.</p><a href="/wp-content/uploads/2026/12/rfq.pdf">RFQ</a>' }
      },
      portal
    );
    expect(mapped!.title).toBe('Supply of Solar Panels & Batteries');
    expect(mapped!.closingDate).toBeNull();
    expect(mapped!.attachmentUrls).toEqual(['https://akrsp.org.pk/wp-content/uploads/2026/12/rfq.pdf']);
  });

  it('scans the feed, opens each new tender page once and reuses stored dates for known tenders', async () => {
    const fetchMock = mockFeed([posts]);
    const fetchDetail = vi.fn().mockResolvedValue(detailHtml);
    const knownMap = new Map([['https://akrsp.org.pk/tender/14452/', { closing_date: '2026-12-20' }]]);

    const res = await scrapeAkrspPortal(portal, { depth: 'quick', knownMap, nowMs: NOW, fetchDetail });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain(AKRSP_WP_API_URL);
    expect(res.items).toHaveLength(posts.length);
    expect(fetchDetail).toHaveBeenCalledTimes(posts.length - 1);
    expect(fetchDetail).not.toHaveBeenCalledWith('https://akrsp.org.pk/tender/14452/', expect.anything());
    const byUrl = new Map(res.items.map(i => [i.directUrl, i]));
    expect(byUrl.get('https://akrsp.org.pk/tender/14456/')!.closingDate).toBe('2026-12-17T09:00:00.000Z');
    expect(byUrl.get('https://akrsp.org.pk/tender/14456/')!.location).toContain('Chitral');
    expect(byUrl.get('https://akrsp.org.pk/tender/14452/')!.closingDate).toBe('2026-12-20');
  });

  it('skips posts older than 120 days and stops paging there', async () => {
    const old: AkrspWpPost = { ...posts[0], date: '2026-06-01T10:00:00', link: 'https://akrsp.org.pk/tender/old/' };
    const fetchMock = mockFeed([[posts[0], old], [posts[1]]]);
    const res = await scrapeAkrspPortal(portal, {
      depth: 'deep',
      nowMs: NOW,
      fetchDetail: vi.fn().mockResolvedValue(detailHtml)
    });
    expect(res.items.map(i => i.directUrl)).toEqual([posts[0].link]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the item when its detail page fails', async () => {
    mockFeed([[posts[0]]]);
    const res = await scrapeAkrspPortal(portal, {
      nowMs: NOW,
      fetchDetail: vi.fn().mockRejectedValue(new Error('ECONNRESET'))
    });
    expect(res.items).toHaveLength(1);
  });
});
