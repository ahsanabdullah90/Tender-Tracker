import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';
import { parsePortalHtml } from '../../src/server/scrapers/portalParsers.js';
import { isPlaceholderPunjabTitle } from '../../src/server/scrapers/adapters/punjabEprocAdapter.js';
import { isPastYearUpload, parseKpTevtaWpPost } from '../../src/server/scrapers/adapters/kptevtaAdapter.js';
import { parseUngmDetailHtml } from '../../src/server/scrapers/adapters/ungmParsing.js';
import { retryTimeoutMs } from '../../src/server/scrapers/portalScrape.js';
import { PORTAL_DEFINITIONS } from '../../src/server/domain/portalList.js';

// D-7c: saved pages only, no live portal. Dates in the saved GIZ page are fixed on purpose.
const fixture = (id: string, file: string) =>
  fs.readFileSync(path.resolve(__dirname, '../fixtures/portals', id, file), 'utf8');

describe('retry after a portal timeout waits longer (D7-7)', () => {
  it('doubles the first wait and never goes below 45 s', () => {
    expect(retryTimeoutMs()).toBe(50000);
    expect(retryTimeoutMs(10000)).toBe(45000);
    expect(retryTimeoutMs(45000)).toBe(90000);
  });
});

describe('blocked pages are blocked, empty pages are empty (D7-11)', () => {
  const psda = PORTAL_DEFINITIONS.find(p => p.id === 'psda')!;

  it('records a firewall "Web Page Blocked" page as blocked, not as "no tenders"', () => {
    const html = '<html><body><h1>Web Page Blocked!</h1><p>Attack ID: 20000012</p></body></html>';
    const result = parsePortalHtml(html, psda);
    expect(result.wafBlocked).toBe(true);
    expect(result.items).toHaveLength(0);
  });

  it('reads the real PSDA page ("Tenders: No Opening") as empty, not blocked', () => {
    const html =
      '<html><head><title>Tenders | Punjab Skills Development Authority</title></head><body><nav>Home Tenders</nav><main><h1>Tenders</h1><p>No Opening</p></main></body></html>';
    const result = parsePortalHtml(html, psda);
    expect(result.wafBlocked).toBeUndefined();
    expect(result.items).toHaveLength(0);
  });
});

describe('Punjab eProc weak titles and fields (D7-8)', () => {
  const portal = PORTAL_DEFINITIONS.find(p => p.id === 'punjab_eproc')!;
  const row = (name: string, type: string, dept: string) =>
    `<tr class="rgRow"><td>Tender</td><td>${name}</td><td>${type}</td><td>10/12/2026</td><td>30/12/2026</td><td>${dept}</td><td>Active</td></tr>`;
  const page = (rows: string) =>
    `<form id="aspnetForm"><table class="rgMasterTable"><tbody>${rows}</tbody></table></form>`; // explicit-now: saved-shape page

  it('names a placeholder title after its department', () => {
    expect(isPlaceholderPunjabTitle('E-Tender Notice')).toBe(true);
    expect(isPlaceholderPunjabTitle('Executive Engineer')).toBe(true);
    expect(isPlaceholderPunjabTitle('Mr. Noman Baig')).toBe(true);
    expect(isPlaceholderPunjabTitle('Construction of boundary wall at Govt School Wari')).toBe(false);
    const items = parsePortalHtml(
      page(
        row('E-Tender Notice', 'Works', 'Highways Division Lahore') +
          row('Executive Engineer', 'Works', 'Buildings Division Multan')
      ),
      portal
    ).items;
    expect(items.map(i => i.title)).toEqual([
      'Tender Notice — Highways Division Lahore',
      'Tender Notice — Buildings Division Multan'
    ]);
  });

  it('keeps a real subject, and reads the reference from the name cell', () => {
    const items = parsePortalHtml(
      page(row('Supply of solar panels (Ref: PHED-WS-2026-14) Estimated cost Rs. 4.5 million', 'Goods', 'PHED Lahore')),
      portal
    ).items;
    expect(items[0].title).toContain('Supply of solar panels');
    expect(items[0].referenceNo).toBe('PHED-WS-2026-14');
    expect(items[0].estimatedValue).toBeTruthy();
  });
});

describe('KP-TEVTA skips old files (D7-14)', () => {
  const portal = PORTAL_DEFINITIONS.find(p => p.id === 'kptevta')!;
  const NOW = Date.parse('2026-12-16T09:00:00Z'); // explicit-now: fixed clock for the age cut-offs
  const post = (date: string, file: string) => ({
    title: { rendered: 'Construction of boundary wall GPI Wari' },
    link: 'https://kptevta.gov.pk/boundary-wall/',
    date,
    content: { rendered: `<p>Tender</p><a href="https://kptevta.gov.pk/wp-content/uploads/${file}">Download</a>` }
  });

  it('drops a past-year upload but keeps this year and last year', () => {
    expect(isPastYearUpload('https://kptevta.gov.pk/wp-content/uploads/2023/05/x.pdf', 2026)).toBe(true);
    expect(isPastYearUpload('https://kptevta.gov.pk/wp-content/uploads/2025/12/x.pdf', 2026)).toBe(false);
    expect(isPastYearUpload('https://kptevta.gov.pk/wp-content/uploads/2026/11/x.pdf', 2026)).toBe(false);
  });

  it('skips a post older than a year and strips old files from a recent post', () => {
    expect(
      parseKpTevtaWpPost(post('2023-05-10T08:00:00', '2023/05/boundry-wall-gpi-wari.pdf'), portal, NOW)
    ).toBeNull();
    const recent = parseKpTevtaWpPost(post('2026-12-10T08:00:00', '2023/05/old.pdf'), portal, NOW);
    expect(recent?.attachmentUrls).toEqual([]);
    const fresh = parseKpTevtaWpPost(post('2026-12-10T08:00:00', '2026/12/new.pdf'), portal, NOW);
    expect(fresh?.attachmentUrls).toHaveLength(1);
  });
});

describe('UNGM notice documents (D7-15)', () => {
  it('finds download links on the other UNGM routes and Office files', () => {
    const portal = PORTAL_DEFINITIONS.find(p => p.id === 'ungm')!;
    const html =
      '<div id="noticeDetail"><a href="/Public/Notice/DownloadDocument/1">ToR.pdf</a><a href="/Public/Document/22">Annex</a><a href="/files/rfp.docx">RFP</a></div>';
    expect(parseUngmDetailHtml(html, portal).attachmentUrls).toHaveLength(3);
  });
});

describe('GIZ e-tender list (D7-9)', () => {
  const portal = PORTAL_DEFINITIONS.find(p => p.id === 'giz')!;

  it('points at the e-tender list, not the global procurement overview', () => {
    expect(portal.tendersUrl).toBe('https://ausschreibungen.giz.de/Satellite/company/welcome.do');
    expect(portal.baseUrl).toBe('https://ausschreibungen.giz.de');
  });

  it('keeps only open calls ("Ausschreibung") with their deadline and project link', () => {
    const result = parsePortalHtml(fixture('giz', 'page.html'), portal); // explicit-now: saved page from 16 Dec 2026
    expect(result.items.length).toBeGreaterThan(0);
    for (const item of result.items) {
      expect(item.description).toMatch(/Ausschreibung/);
      expect(item.description).not.toMatch(/Vergebener/);
      expect(item.directUrl).toContain('projectForwarding.do?pid=');
      expect(item.referenceNo).toMatch(/^GIZ-\d+$/);
    }
    const first = result.items[0];
    // "12.01.2027 um 12:00 Uhr" German time (UTC+1 in winter) is 11:00 UTC.
    expect(first.closingDate).toBe('2027-01-12T11:00:00.000Z'); // explicit-now: saved page
    expect(first.title).toContain('Expert Pool for Strategic, Legal and Institutional Support');
  });
});
