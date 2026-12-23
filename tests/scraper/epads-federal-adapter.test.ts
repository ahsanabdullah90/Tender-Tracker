import fs from 'node:fs';
import path from 'node:path';
import * as cheerio from 'cheerio';
import { describe, it, expect } from 'vitest';
import { PORTAL_DEFINITIONS, isStatutoryPortalId } from '../../src/server/domain/portalList.js';
import { epadsFederalIdFromUrl, toEpadsFederalReference } from '../../src/server/domain/epadsReference.js';
import { isStrongNormalizedReference, normalizeReferenceNo } from '../../src/server/domain/referenceNo.js';
import { getPortalAdapter, parseWithAdapters } from '../../src/server/scrapers/adapters/registry.js';
import {
  extractEpadsNoticeDeadline,
  extractEpadsSbdDocuments,
  extractEpadsSbdUrl
} from '../../src/server/scrapers/adapters/epadsFederalAdapter.js';
import {
  collapseDoubledOrganization,
  parseEpadsFederalListing
} from '../../src/server/scrapers/adapters/epadsFederalParsing.js';
import { detectListingPageCount } from '../../src/server/scrapers/scraperUtils.js';
import type { Tender } from '../../src/shared/types.js';

const dir = path.join(process.cwd(), 'tests', 'fixtures', 'portals', 'epads_federal');
const read = (f: string) => fs.readFileSync(path.join(dir, f), 'utf8');
const portal = PORTAL_DEFINITIONS.find(p => p.id === 'epads_federal')!;

describe('epads_federal portal definition', () => {
  it('is a statutory public HTTP portal paged with ?page= and no known-page early stop', () => {
    expect(portal.accessMode).toBe('public');
    expect(portal.tier).toBe('http');
    expect(portal.pagination?.param).toBe('page');
    expect(portal.pagination?.stopAfterClosedPages).toBeGreaterThan(0);
    expect(portal.pagination?.maxPages).toBeGreaterThanOrEqual(15);
    expect(isStatutoryPortalId('epads_federal')).toBe(true);
    expect(getPortalAdapter('epads_federal').portalIds).toContain('epads_federal');
  });

  it('is listed right after EPMS so the EPMS record stays canonical when both carry a tender', () => {
    const ids = PORTAL_DEFINITIONS.map(p => p.id);
    expect(ids.indexOf('epads_federal')).toBe(ids.indexOf('epms_ppra') + 1);
  });
});

describe('EPADS federal reference numbers', () => {
  it('maps P, FP and lower-case forms to one FED-P reference and rejects other shapes', () => {
    expect(toEpadsFederalReference('P244386')).toBe('FED-P244386');
    expect(toEpadsFederalReference(' FP208530 ')).toBe('FED-P208530');
    expect(toEpadsFederalReference('fp208530')).toBe('FED-P208530');
    expect(toEpadsFederalReference('TS0000082762E')).toBeNull();
    expect(toEpadsFederalReference('208530')).toBeNull();
    expect(toEpadsFederalReference(null)).toBeNull();
  });

  it('normalises to a strong reference the deduplicator trusts across portals', () => {
    const norm = normalizeReferenceNo('FED-P244386');
    expect(norm).toBe('fedp244386');
    expect(isStrongNormalizedReference(norm!)).toBe(true);
  });

  it('reads the public id from an EPADS federal URL', () => {
    expect(epadsFederalIdFromUrl('https://epads.gov.pk/opportunities/federal/procurements/191568')).toBe('191568');
    expect(epadsFederalIdFromUrl('https://epads.gov.pk/opportunities/sindh/procurements/191568')).toBeNull();
  });
});

describe('EPADS federal listing parser', () => {
  const $ = cheerio.load(read('page.html'));
  const items = parseEpadsFederalListing($, portal);

  it('reads every row with title, organization, dates and the EPADS reference', () => {
    expect(items).toHaveLength(6);
    const culvert = items.find(i => i.title === 'RCC Culvert at Chaman Road G-8-2')!;
    expect(culvert.directUrl).toBe('https://epads.gov.pk/opportunities/federal/procurements/235377');
    expect(culvert.referenceNo).toBe('FED-P235377');
    expect(culvert.organization).toBe('Capital Development Authority (CDA)');
    expect(culvert.closingDate).toBeTruthy();
    expect(culvert.publishDate).toBeTruthy();
    expect(culvert.description).toContain('Works');
    expect(culvert.description).toContain('Grievance raised');
    expect(culvert.isCorrigendum).toBe(false);
  });

  it('uses the full tooltip title, not the truncated cell text', () => {
    const t = items.find(i => i.directUrl.endsWith('/197697'));
    expect(t).toBeDefined();
    expect(t!.title.endsWith('...')).toBe(false);
  });

  it('flags a tender listed under corrigendum', () => {
    const corr = items.find(i => i.directUrl.endsWith('/234792'))!;
    expect(corr.isCorrigendum).toBe(true);
    expect(items.filter(i => i.isCorrigendum)).toHaveLength(1);
  });

  it('notes a prequalification procurement', () => {
    expect(items.find(i => i.directUrl.endsWith('/99583'))!.description).toContain('prequalification');
  });

  it('dispatches through parseWithAdapters and the pager count covers all pages', () => {
    const res = parseWithAdapters(read('page.html'), portal);
    expect(res.items).toHaveLength(6);
    expect(detectListingPageCount(read('page.html'), portal.pagination)).toBe(15);
  });

  it('returns nothing for a page without listing rows', () => {
    const empty = cheerio.load('<html><body><table><tbody></tbody></table></body></html>');
    expect(getPortalAdapter('epads_federal').parseHtml!(empty, portal)).toEqual({ matched: false, items: [] });
  });

  it('collapses a doubled organization label', () => {
    expect(collapseDoubledOrganization('Pakistan Customs (Pakistan Customs)')).toBe('Pakistan Customs');
    expect(collapseDoubledOrganization('Civil Works Divison-I (Chief Engineer (Operation) FESCO HQ Faisalabad)')).toBe(
      'Civil Works Divison-I (Chief Engineer (Operation) FESCO HQ Faisalabad)'
    );
    expect(collapseDoubledOrganization('Karachi Port Trust (KPT) (Karachi Port Trust (KPT))')).toBe(
      'Karachi Port Trust (KPT)'
    );
  });
});

describe('EPADS federal documents', () => {
  it('finds the embedded bidding-document page on a tender page', () => {
    expect(extractEpadsSbdUrl(read('tender.html'))).toBe('https://pa.epads.gov.pk/procurement/works/182201/sbd');
    expect(extractEpadsSbdUrl('<html><body>nothing</body></html>')).toBeNull();
  });

  it('lists the bidding document and annexure PDFs but not the generic forms', () => {
    const urls = extractEpadsSbdDocuments(read('sbd.html'), 'https://pa.epads.gov.pk/procurement/works/182201/sbd');
    expect(urls).toContain('https://pa.epads.gov.pk/procurement/SBD/p191568/bidding-document.pdf?download=true');
    expect(urls.some(u => u.includes('/resources/system/procurement/182201/annexure/'))).toBe(true);
    expect(urls.some(u => u.includes('procurement-forms'))).toBe(false);
  });

  it('ignores links that leave the EPADS domains', () => {
    const html =
      '<a href="https://evil.example/procurement/SBD/p1/bidding-document.pdf">x</a><a href="/procurement/SBD/p2/bidding-document.pdf">y</a>';
    expect(extractEpadsSbdDocuments(html, 'https://pa.epads.gov.pk/x/sbd')).toEqual([
      'https://pa.epads.gov.pk/procurement/SBD/p2/bidding-document.pdf'
    ]);
  });

  it('enrichDetail follows tender page -> SBD page and returns documents plus the notice text', async () => {
    const adapter = getPortalAdapter('epads_federal');
    const fetched: string[] = [];
    const res = await adapter.enrichDetail!({
      tender: { direct_url: 'https://epads.gov.pk/opportunities/federal/procurements/191568' } as Tender,
      portal,
      existingDossierCount: 0,
      forceRefresh: false,
      fetchHtml: async url => {
        fetched.push(url);
        return url.includes('/sbd') ? read('sbd.html') : read('tender.html');
      }
    });
    expect(fetched).toEqual([
      'https://epads.gov.pk/opportunities/federal/procurements/191568',
      'https://pa.epads.gov.pk/procurement/works/182201/sbd'
    ]);
    expect(res?.checked).toBe(true);
    expect(res?.discoveredUrls?.[0]).toContain('bidding-document.pdf');
    expect(res?.detailText).toContain('Procurement Notice (NIT)');
  });

  it('enrichDetail skips tenders that already have documents unless refreshed', async () => {
    const adapter = getPortalAdapter('epads_federal');
    const res = await adapter.enrichDetail!({
      tender: { direct_url: 'https://epads.gov.pk/opportunities/federal/procurements/191568' } as Tender,
      portal,
      existingDossierCount: 3,
      forceRefresh: false,
      fetchHtml: async () => {
        throw new Error('must not fetch');
      }
    });
    expect(res).toEqual({ handled: true, checked: false, discoveredUrls: [] });
  });

  it('collects the bidding document link and the annexure shown in an embed viewer, not the generic forms', () => {
    const base = 'https://pa.epads.gov.pk/procurement/consultancy-services/243584/sbd';
    expect(extractEpadsSbdDocuments(read('sbd-embed.html'), base)).toEqual([
      'https://pa.epads.gov.pk/procurement/SBD/p252951/bidding-document.pdf?download=true',
      'https://pa.epads.gov.pk/resources/system/procurement/243584/annexure/PSQCA_Final_Bidding_Document_format_-_3rd_Party_Review_Final.pdf'
    ]);
  });

  it('keeps the page text as the notice when a tender page has no embedded document page', async () => {
    const adapter = getPortalAdapter('epads_federal');
    const fetched: string[] = [];
    const res = await adapter.enrichDetail!({
      tender: { direct_url: 'https://epads.gov.pk/opportunities/federal/procurements/247590' } as Tender,
      portal,
      existingDossierCount: 0,
      forceRefresh: false,
      fetchHtml: async url => {
        fetched.push(url);
        return read('tender-no-sbd.html');
      }
    });
    expect(fetched).toEqual(['https://epads.gov.pk/opportunities/federal/procurements/247590']);
    expect(res?.checked).toBe(true);
    expect(res?.discoveredUrls).toEqual([]);
    expect(res?.detailText).toContain('ARRANGEMENT OF COMPUTER LAB FACILITIES');
    expect(res?.detailText).not.toContain('Choose Your Jurisdiction');
    expect(res?.extractedText).toBe(res?.detailText);
  });

  it('saves nothing for a tender page that is only an empty shell', async () => {
    const adapter = getPortalAdapter('epads_federal');
    const res = await adapter.enrichDetail!({
      tender: { direct_url: 'https://epads.gov.pk/opportunities/federal/procurements/247590' } as Tender,
      portal,
      existingDossierCount: 0,
      forceRefresh: false,
      fetchHtml: async () => '<html><body><p>Loading</p></body></html>'
    });
    expect(res?.extractedText).toBeUndefined();
    expect(res?.checked).toBe(true);
  });
});

describe('EPMS rows copied from EPADS', () => {
  const epms = PORTAL_DEFINITIONS.find(p => p.id === 'epms_ppra')!;
  const row = (inquiry: string) => `<html><body><table><tbody><tr>
    <td data-label="Status"><span class="badge">Published</span></td>
    <td data-label="Tender No"><strong>TS0000082762E</strong></td>
    <td data-label="Tender Details"><a href="/public/tenders/tender-details/TS0000082762E">d</a>
      <strong>SUPPLY, INSTALLATION AND COMMISSIONING OF ELEVATOR FOR G+4 FLOORS AT NFA</strong>
      <div><small class="badge">Civil Goods</small><small class="badge">${inquiry}</small></div></td>
    <td data-label="Advertised">Dec 16, 2026</td>
    <td data-label="Closing"><strong>Jan 05, 2027</strong><small>10:00 AM</small></td>
  </tr></tbody></table></body></html>`;

  it('uses the EPADS number as the reference so both portals merge, and keeps the EPMS number in the description', () => {
    const res = parseWithAdapters(row('P244386'), epms);
    expect(res.items).toHaveLength(1);
    expect(res.items[0].referenceNo).toBe('FED-P244386');
    expect(res.items[0].description).toContain('EPMS: TS0000082762E');
  });

  it('keeps the EPMS number for tenders that did not come from EPADS', () => {
    const res = parseWithAdapters(row('LHR/TE/E/017/2026'), epms);
    expect(res.items[0].referenceNo).toBe('TS0000082762E');
  });
});

describe('EPADS federal NIT explicit deadline & PQ PDF extraction', () => {
  it('extracts explicit-time submission deadline from NIT text', () => {
    const nit =
      '6. The application, prepared in accordance with the instructions in the Pre-qualification Documents, ' +
      'must be submitted through EPADS v2.0 on or before Friday, January 22, 2027 02:00 PM.'; // explicit-now
    const parsed = extractEpadsNoticeDeadline(nit);
    expect(parsed).toEqual({
      iso: '2027-01-22T09:00:00.000Z', // explicit-now
      formatted: '22 Jan 2027, 02:00 PM PKT' // explicit-now
    });
  });

  it('captures pre-qualification PDF links while skipping generic procurement-forms', () => {
    const html = `<html><body>
      <a href="/procurement/procurement-forms/generic.pdf">Generic</a>
      <a href="/procurement/PQ/p241683/prequalification-document.pdf">PQ Document</a>
    </body></html>`;
    expect(extractEpadsSbdDocuments(html, 'https://pa.epads.gov.pk/procurement/consultancy/241683/sbd')).toEqual([
      'https://pa.epads.gov.pk/procurement/PQ/p241683/prequalification-document.pdf'
    ]);
  });
});
