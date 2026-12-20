import * as cheerio from 'cheerio';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isUngmDetailDiscoveryUrl } from '../../src/server/domain/detailDiscovery.js';
import { PORTAL_DEFINITIONS } from '../../src/server/domain/portalList.js';
import { fetchFileBuffer, isUngmDownloadUrl } from '../../src/server/services/dossierManager.js';
import {
  extractUngmPakistanCountryId,
  extractUngmVerificationToken,
  formatUngmDateFilter,
  isUngmBoilerplateDocument,
  isUngmFirmNotice,
  parseUngmDeadline,
  parseUngmDetailHtml,
  parseUngmSearchRows
} from '../../src/server/scrapers/adapters/ungmParsing.js';

const ungmPortal = PORTAL_DEFINITIONS.find(p => p.id === 'ungm')!;

describe('ungmAdapter & ungmParsing', () => {
  it('extracts Pakistan country ID and verification token from /Public/Notice HTML', () => {
    const html = `
      <form>
        <input name="__RequestVerificationToken" type="hidden" value="tok_abc123" />
        <select id="Countries">
          <option value="2293">Afghanistan</option>
          <option value="2447" data-relevancy-booster="2">Pakistan</option>
        </select>
      </form>
    `;
    expect(extractUngmPakistanCountryId(html)).toBe('2447');
    expect(extractUngmVerificationToken(html)).toBe('tok_abc123');
    expect(extractUngmPakistanCountryId('<html></html>')).toBe('2447');
  });

  it('parses UNGM deadlines with GMT offsets into UTC ISO timestamps', () => {
    expect(parseUngmDeadline('16-Dec-2026 08:00 (GMT 1.00)')).toBe('2026-12-16T07:00:00.000Z');
    expect(parseUngmDeadline('18-Dec-2026 14:00 (GMT -4.00)')).toBe('2026-12-18T18:00:00.000Z');
    expect(parseUngmDeadline('20-Dec-2026 12:00 (GMT 5.00)')).toBe('2026-12-20T07:00:00.000Z');
    expect(parseUngmDeadline('21-Dec-2026 11:30 (GMT 5.50)')).toBe('2026-12-21T06:00:00.000Z');
    expect(parseUngmDeadline('22-Dec-2026 09:00 (GMT 0.00)')).toBe('2026-12-22T09:00:00.000Z');
    // Date-only fallback delegates to parseDateString (14:00 PKT -> 09:00 UTC)
    expect(parseUngmDeadline('25-Dec-2026')).toBe('2026-12-25T09:00:00.000Z');
  });

  it('reads the ILO notice 326099 deadline to the right day: 04:00 (GMT 1.00) is 03:00 UTC and 08:00 PKT the same day (U-1)', () => {
    // The page first showed 19-Dec and was extended to 20-Dec; each reads to its own day, never a day later.
    expect(parseUngmDeadline('19-Dec-2026 04:00 (GMT 1.00)')).toBe('2026-12-19T03:00:00.000Z');
    expect(parseUngmDeadline('Deadline on: 20-Dec-2026 04:00 (GMT 1.00) Expires within 24 hours')).toBe(
      '2026-12-20T03:00:00.000Z'
    );
  });

  it('parses 8-cell UNGM Search rows without title-date hijacking and filters IC / UNDP', () => {
    const html = `
      <div role="row" data-noticeid="325731" class="tableRow dataRow notice-table">
        <div role="cell" class="tableCell resultOptions">
          <a class="save-notice-button" href="javascript:void(0)">Save</a>
        </div>
        <div role="cell" class="tableCell resultTitle">
          <a href="/Public/Notice/325731"><span class="ungm-title">RFQ for Banquet and Catering Services for 28-30 Dec 2026</span></a>
          <a href="/Public/Notice/325731" title="Open in a new window">Open in a new window</a>
        </div>
        <div role="cell" class="tableCell resultInfo1 deadline">16-Dec-2026 08:00 (GMT 1.00) 1.0277089</div>
        <div role="cell" class="tableCell">15-Dec-2026</div>
        <div role="cell" class="tableCell resultAgency">ILO</div>
        <div role="cell" class="tableCell">Request for quotation</div>
        <div role="cell" class="tableCell resultInfo1">rfx_15547_ROAP</div>
        <div role="cell" class="tableCell">Pakistan</div>
      </div>
      <div role="row" data-noticeid="325732" class="tableRow dataRow notice-table">
        <div role="cell" class="tableCell resultOptions"></div>
        <div role="cell" class="tableCell resultTitle">
          <a href="/Public/Notice/325732"><span class="ungm-title">National Consultant for Climate Policy</span></a>
        </div>
        <div role="cell" class="tableCell resultInfo1 deadline">22-Dec-2026 17:00 (GMT 5.00)</div>
        <div role="cell" class="tableCell">15-Dec-2026</div>
        <div role="cell" class="tableCell resultAgency">FAO</div>
        <div role="cell" class="tableCell">Call for individual consultants</div>
        <div role="cell" class="tableCell resultInfo1">FAO-IC-2026-09</div>
        <div role="cell" class="tableCell">Pakistan</div>
      </div>
      <div role="row" data-noticeid="325733" class="tableRow dataRow notice-table">
        <div role="cell" class="tableCell resultOptions"></div>
        <div role="cell" class="tableCell resultTitle">
          <a href="/Public/Notice/325733"><span class="ungm-title">Solar Microgrid Installation in Balochistan</span></a>
        </div>
        <div role="cell" class="tableCell resultInfo1 deadline">28-Dec-2026 12:00 (GMT 5.00)</div>
        <div role="cell" class="tableCell">14-Dec-2026</div>
        <div role="cell" class="tableCell resultAgency">UNDP</div>
        <div role="cell" class="tableCell">Request for proposal</div>
        <div role="cell" class="tableCell resultInfo1">UNDP-PAK-00999</div>
        <div role="cell" class="tableCell">Pakistan</div>
      </div>
    `;

    const $ = cheerio.load(html);
    const filtered = parseUngmSearchRows($, ungmPortal, { skipUndp: true });
    expect(filtered).toHaveLength(1);
    expect(filtered[0]).toMatchObject({
      title: 'RFQ for Banquet and Catering Services for 28-30 Dec 2026',
      referenceNo: 'rfx_15547_ROAP',
      organization: 'ILO (United Nations Global Marketplace (UNGM))',
      directUrl: 'https://www.ungm.org/Public/Notice/325731',
      closingDate: '2026-12-16T07:00:00.000Z',
      publishDate: '2026-12-15T09:00:00.000Z',
      location: 'Pakistan'
    });

    const withUndp = parseUngmSearchRows($, ungmPortal, { skipUndp: false });
    expect(withUndp).toHaveLength(2);
    expect(withUndp[1].organization).toContain('UNDP');
  });

  it('filters boilerplate user guides from detail page attachments and validates detail URLs', () => {
    const detailHtml = `
      <main id="noticeDetail">
        <p>Retrofitting and rehabilitation of 18 school buildings in Swat, Pakistan.</p>
        <a href="/Public/Notice/DownloadDocument?noticeId=325731&documentId=1">Annex 1-A ILO e-Sourcing - Supplier User Guide_English.pdf</a>
        <a href="/Public/Notice/DownloadDocument?noticeId=325731&documentId=2">Guía del usuario de la plataforma de e-Sourcing</a>
        <a href="/Public/Notice/DownloadDocument?noticeId=325731&documentId=3">Guide de l'utilisateur fournisseur</a>
        <a href="/Public/Notice/DownloadDocument?noticeId=325731&documentId=4">01 Form AM10-7_Procurement Notice_292.pdf</a>
      </main>
    `;

    const parsed = parseUngmDetailHtml(detailHtml, ungmPortal);
    expect(parsed.description).toContain('Retrofitting and rehabilitation of 18 school buildings');
    expect(parsed.attachmentUrls).toEqual([
      'https://www.ungm.org/Public/Notice/DownloadDocument?noticeId=325731&documentId=4'
    ]);

    expect(isUngmBoilerplateDocument('Supplier User Guide')).toBe(true);
    expect(isUngmBoilerplateDocument('UNGM_Bidders_Instructions_EN-FR-ES__2026.pdf')).toBe(true);
    expect(isUngmBoilerplateDocument('Bidders Instructions')).toBe(true);
    expect(formatUngmDateFilter(new Date('2026-12-15T09:00:00.000Z'))).toBe('15-Dec-2026');
    expect(isUngmFirmNotice('Call for individual consultants', 'Advisor')).toBe(false);
    expect(isUngmFirmNotice('Request for proposal', 'Solar Microgrid')).toBe(true);

    expect(isUngmDetailDiscoveryUrl('https://www.ungm.org/Public/Notice/325731', 'ungm')).toBe(true);
    expect(
      isUngmDetailDiscoveryUrl(
        'https://www.ungm.org/Public/Notice/DownloadDocument?noticeId=325731&documentId=4',
        'ungm'
      )
    ).toBe(false);
  });

  describe('UNGM dossier download transport', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('matches only UNGM DownloadDocument URLs', () => {
      expect(
        isUngmDownloadUrl('https://www.ungm.org/Public/Notice/DownloadDocument?noticeId=325738&documentId=2162376')
      ).toBe(true);
      expect(isUngmDownloadUrl('https://www.ungm.org/Public/Notice/325738')).toBe(false);
      expect(isUngmDownloadUrl('https://example.com/Public/Notice/DownloadDocument?noticeId=1&documentId=2')).toBe(
        false
      );
    });

    it('retries transient ETIMEDOUT failures and rejects HTML payloads', async () => {
      const pdfBytes = Buffer.from('%PDF-1.4 sample UNGM RFP content');
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockRejectedValueOnce(new Error('connect ETIMEDOUT 34.111.113.42:443'))
        .mockResolvedValueOnce(
          new Response(pdfBytes, {
            status: 200,
            headers: {
              'content-type': 'application/pdf',
              'content-disposition': 'attachment; filename="notice.pdf"'
            }
          })
        );

      const url = 'https://www.ungm.org/Public/Notice/DownloadDocument?noticeId=325738&documentId=2162376';
      const buf = await fetchFileBuffer(url);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(buf.toString('utf8')).toContain('%PDF-1.4');
      expect(buf.contentType).toBe('application/pdf');
      expect(buf.contentDisposition).toContain('notice.pdf');

      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response('<html><body>Login required</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' }
        })
      );
      await expect(fetchFileBuffer(url)).rejects.toThrow(/HTML/i);
    });
  });
});
