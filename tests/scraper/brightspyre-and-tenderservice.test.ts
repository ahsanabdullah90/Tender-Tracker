import { describe, it, expect, beforeEach } from 'vitest';
import { db, initDatabase, getTenderById, getAllTenders } from '../../src/server/db/index.js';
import { PORTAL_DEFINITIONS } from '../../src/server/domain/portalList.js';
import { isBrightspyreDetailDiscoveryUrl, isDetailPageDiscoveryUrl } from '../../src/server/domain/detailDiscovery.js';
import { parseWithAdapters, runDetailEnrichment } from '../../src/server/scrapers/adapters/registry.js';
import { isFirmLevelBrightspyreNotice } from '../../src/server/scrapers/adapters/brightspyreAdapter.js';
import { processAndSaveTender } from '../../src/server/scrapers/ingestPipeline.js';
import { getExpiredUnreviewedTenderIds } from '../../src/server/db/repositories/tenderLifecycleRepo.js';
import { DomainTrack } from '../../src/shared/types.js';

describe('Phase 3: BrightSpyre (WS4) & TenderService.pk (WS1)', () => {
  beforeEach(() => {
    initDatabase();
  });

  describe('WS4: BrightSpyre Firm-Level Tender & Consultancy Adapter', () => {
    const brightspyrePortal = PORTAL_DEFINITIONS.find(p => p.id === 'brightspyre')!;

    it('registers brightspyre as an HTTP public Aggregator portal with BSPYRE fileCode', () => {
      expect(brightspyrePortal).toBeDefined();
      expect(brightspyrePortal.tier).toBe('http');
      expect(brightspyrePortal.accessMode).toBe('public');
      expect(brightspyrePortal.fileCode).toBe('BSPYRE');
      expect(brightspyrePortal.tendersUrl).toBe('https://resume.brightspyre.com/jobs?category=604');
    });

    it('filters firm-level tenders/EOIs while rejecting individual STTA and HR jobs', () => {
      expect(
        isFirmLevelBrightspyreNotice({
          title: 'Workshop Venue & Logistics Services (EOI)',
          description: 'BRDS invites expressions of interest from registered firms.',
          occupationalCategory: 'Consultancy',
          employmentType: 'Contractual'
        })
      ).toBe(true);

      expect(
        isFirmLevelBrightspyreNotice({
          title: 'Endline Evaluation Consultancy (Firm / Individual Consultant)',
          description: 'Open to consulting firms or individual consultants.',
          occupationalCategory: 'Consultancy'
        })
      ).toBe(true);

      expect(
        isFirmLevelBrightspyreNotice({
          title: 'STTA Gender Associate',
          description: 'Short-term technical assistant role. Submit your CV.',
          occupationalCategory: 'Consultancy',
          employmentType: 'Contractual'
        })
      ).toBe(false);

      expect(
        isFirmLevelBrightspyreNotice({
          title: 'Finance Officer',
          description: 'Full-time staff position.',
          occupationalCategory: 'Accounts',
          employmentType: 'Full Time'
        })
      ).toBe(false);
    });

    it('parses Schema.org RDFa cards, keeps firm-level EOIs/tenders, and extracts ToR PDFs', () => {
      const html = `
        <html><body>
          <div typeof="JobPosting">
            <a class="title-job" href="/jobs/90123">ITB for Supply of Solar Microgrids</a>
            <span property="hiringOrganization"><span property="name">Relief International</span></span>
            <meta property="datePosted" content="2026-11-20" />
            <meta property="validThrough" content="2026-12-10" />
            <span property="occupationalCategory">Tender</span>
            <span property="employmentType">Tender</span>
            <div property="description">Procurement of solar microgrid kits in KP.</div>
            <ul><li class="tags-default"><a href="#">Peshawar</a></li></ul>
            <a href="https://www.brightspyre.com/uploadtor/90123_job_itb.pdf">Download ToR</a>
          </div>
          <div typeof="JobPosting">
            <a class="title-job" href="/jobs/90124">EOI for Baseline Survey Consulting Firm</a>
            <span property="hiringOrganization"><span property="name">HOPE'87 Pakistan</span></span>
            <meta property="datePosted" content="2026-11-21" />
            <meta property="validThrough" content="2026-12-12" />
            <span property="occupationalCategory">Consultancy</span>
            <div property="description">HOPE'87 invites bids from experienced consulting firms.</div>
            <ul><li class="tags-default"><a href="#">Islamabad</a></li></ul>
          </div>
          <div typeof="JobPosting">
            <a class="title-job" href="/jobs/90125">STTA Provincial Coordinator</a>
            <span property="hiringOrganization"><span property="name">Palladium</span></span>
            <meta property="datePosted" content="2026-11-21" />
            <meta property="validThrough" content="2026-12-05" />
            <span property="occupationalCategory">Consultancy</span>
            <div property="description">Individual consultant only. Submit your updated CV.</div>
          </div>
          <div typeof="JobPosting">
            <a class="title-job" href="/jobs/90126">HR Manager</a>
            <span property="hiringOrganization"><span property="name">CBM</span></span>
            <span property="occupationalCategory">Human Resources</span>
            <span property="employmentType">Full Time</span>
          </div>
        </body></html>
      `;

      const res = parseWithAdapters(html, brightspyrePortal);
      expect(res.items).toHaveLength(2);
      expect(res.items[0].title).toBe('ITB for Supply of Solar Microgrids');
      expect(res.items[0].organization).toBe('Relief International');
      expect(res.items[0].publishDate).toBe('2026-11-20');
      expect(res.items[0].closingDate).toBe('2026-12-10T09:00:00.000Z');
      expect(res.items[0].location).toBe('Peshawar');
      expect(res.items[0].attachmentUrls).toEqual(['https://www.brightspyre.com/uploadtor/90123_job_itb.pdf']);

      expect(res.items[1].title).toBe('EOI for Baseline Survey Consulting Firm');
      expect(res.items[1].organization).toBe("HOPE'87 Pakistan");
    });

    it('enriches BrightSpyre detail pages with ToR text and uploadtor PDF links', async () => {
      const enrichment = await runDetailEnrichment({
        tender: {
          id: 'bsp-1',
          portal_id: 'brightspyre',
          title: 'ITB for Solar Microgrids',
          organization: 'Relief International',
          direct_url: 'https://resume.brightspyre.com/jobs/90123'
        } as any,
        portal: brightspyrePortal,
        existingDossierCount: 0,
        forceRefresh: false,
        fetchHtml: async () => `
          <html><body>
            <div property="description">Detailed Terms of Reference for 50 solar microgrids.</div>
            <a href="/uploadtor/90123_job_tor.pdf">ToR PDF</a>
          </body></html>
        `
      });

      expect(enrichment?.handled).toBe(true);
      expect(enrichment?.checked).toBe(true);
      expect(enrichment?.extractedText).toContain('Detailed Terms of Reference');
      expect(enrichment?.discoveredUrls).toContain('https://www.brightspyre.com/uploadtor/90123_job_tor.pdf');
    });

    it('recognizes both numeric and alphanumeric BrightSpyre detail URLs while rejecting listings and direct files', () => {
      expect(
        isBrightspyreDetailDiscoveryUrl(
          'https://resume.brightspyre.com/jobs/ywnb_IGsUj5BZQwqrUaaDZGpILwr',
          'brightspyre'
        )
      ).toBe(true);
      expect(
        isDetailPageDiscoveryUrl('https://resume.brightspyre.com/jobs/ywnb_IGsUj5BZQwqrUaaDZGpILwr', 'brightspyre')
      ).toBe(true);
      expect(isDetailPageDiscoveryUrl('https://resume.brightspyre.com/jobs/90123', 'brightspyre')).toBe(true);
      expect(isDetailPageDiscoveryUrl('https://resume.brightspyre.com/jobs?category=604', 'brightspyre')).toBe(false);
      expect(isDetailPageDiscoveryUrl('https://resume.brightspyre.com/jobs/search', 'brightspyre')).toBe(false);
      expect(
        isDetailPageDiscoveryUrl(
          'https://www.brightspyre.com/uploadtor/61810_job_Mid-Term%20Evaluation.pdf',
          'brightspyre'
        )
      ).toBe(false);
    });

    it('treats BrightSpyre detail slugs case-insensitively, so upper-case slugs are details and upper-case listing words are not', () => {
      expect(
        isDetailPageDiscoveryUrl('https://resume.brightspyre.com/jobs/YWNB_IGSUJ5BZQWQRUAADZGPILWR', 'brightspyre')
      ).toBe(true);
      expect(isDetailPageDiscoveryUrl('https://resume.brightspyre.com/jobs/AB12CD34/', 'brightspyre')).toBe(true);
      expect(isDetailPageDiscoveryUrl('https://resume.brightspyre.com/jobs/SEARCH', 'brightspyre')).toBe(false);
      expect(isDetailPageDiscoveryUrl('https://resume.brightspyre.com/jobs/Category', 'brightspyre')).toBe(false);
    });
    it('preserves long ToR text past 12k chars, appends #instruction, collects all uploadtor PDFs, and replaces truncated description', async () => {
      const longBody = 'Evaluation scope details. '.repeat(550); // ~14,300 chars (> 12,000)
      const enrichment = await runDetailEnrichment({
        tender: {
          id: 'bsp-slug-1',
          portal_id: 'brightspyre',
          title: 'Terms of Reference Midterm Evaluation Mirpurkhas District, Sindh, Pakistan',
          organization: 'PVDP',
          description: 'Terms of Reference &ndash; Midterm Evaluation ... 3 Mi ....',
          direct_url: 'https://resume.brightspyre.com/jobs/ywnb_IGsUj5BZQwqrUaaDZGpILwr'
        } as any,
        portal: brightspyrePortal,
        existingDossierCount: 0,
        forceRefresh: false,
        fetchHtml: async () => `
          <html><body>
            <a download="download" href="https://www.brightspyre.com/uploadtor/61810_job_Annex%203%20Self-declaration.pdf">Annex 3</a>
            <a download="download" href="https://www.brightspyre.com/uploadtor/61810_job_Mid-Term%20Evaluation%206000249.pdf">ToR PDF</a>
            <div property="description">${longBody} Section 12: Technical offer 70%, Financial offer 30%.</div>
            <div id="instruction" style="display: none;">
              <h3>Apply By:</h3>
              <p>Submit signed PDF offers by email to Tabita.werner@medeor.de and arjunpattel@pvdpsindh.org.</p>
            </div>
          </body></html>
        `
      });

      expect(enrichment?.handled).toBe(true);
      expect(enrichment?.checked).toBe(true);
      expect(enrichment?.discoveredUrls).toEqual([
        'https://www.brightspyre.com/uploadtor/61810_job_Annex%203%20Self-declaration.pdf',
        'https://www.brightspyre.com/uploadtor/61810_job_Mid-Term%20Evaluation%206000249.pdf'
      ]);
      expect(enrichment?.extractedText).toContain('Technical offer 70%, Financial offer 30%.');
      expect(enrichment?.extractedText).toContain('Tabita.werner@medeor.de');
      expect(enrichment?.fieldUpdates?.description).toContain('Evaluation scope details.');
      expect(enrichment?.fieldUpdates?.description).not.toMatch(/3 Mi \.\.\.\.$/);
    });
  });

  describe('WS1: TenderService.pk Connector, Dedup & 21-Day Undated Expiry', () => {
    const tsPortal = PORTAL_DEFINITIONS.find(p => p.id === 'tender_services')!;

    it('parses <font color=grey> scope, HTML-commented agency, and publishDate without storing Ts<id>e as referenceNo', () => {
      const html = `
        <html><body>
          <table>
            <tr>
              <td>
                <a id="jobLink" href="/45678/solar-electrification-schools">Solar & Electrical Works</a>
                <br/><font color="grey">Supply and Installation of Solar PV Systems in 25 Primary Schools</font>
                <!-- <a id="company_sub_link" href="/org/12">School Education Department Punjab</a> -->
              </td>
              <td>
                <a href="/calendar-search.php?date=2026-11-22">22 Nov 2026</a>
              </td>
            </tr>
          </table>
        </body></html>
      `;

      const res = parseWithAdapters(html, tsPortal);
      expect(res.items).toHaveLength(1);
      expect(res.items[0].title).toBe('Supply and Installation of Solar PV Systems in 25 Primary Schools');
      expect(res.items[0].organization).toBe('School Education Department Punjab');
      expect(res.items[0].publishDate).toBe('2026-11-22');
      expect(res.items[0].closingDate).toBeNull();
      expect(res.items[0].referenceNo).toBeUndefined();
      expect(res.items[0].directUrl).toBe('https://tenderservice.pk/45678/solar-electrification-schools');
    });

    it('merges duplicate tender_services notices into existing statutory tenders under secondary_sources', async () => {
      const tracks: DomainTrack[] = [
        {
          id: 't-solar',
          name: 'Solar Energy',
          positive_keywords: ['solar', 'photovoltaic'],
          negative_keywords: [],
          is_active: 1
        }
      ];

      const statutoryPortal = PORTAL_DEFINITIONS.find(p => p.id === 'punjab_eproc')!;
      const res1 = await processAndSaveTender(
        {
          referenceNo: 'SED-SOLAR-2026-01',
          title: 'Supply and Installation of Solar PV Systems in 25 Primary Schools',
          organization: 'School Education Department Punjab',
          directUrl: 'https://eproc.punjab.gov.pk/tender/999',
          closingDate: new Date(Date.now() + 14 * 86400000).toISOString()
        },
        statutoryPortal,
        tracks
      );
      expect(res1.isNew).toBe(true);

      const countBefore = getAllTenders({}).length;

      // Now tender_services scrapes the same undated newspaper notice
      const res2 = await processAndSaveTender(
        {
          title: 'Supply and Installation of Solar PV Systems in 25 Primary Schools',
          organization: 'School Education Department Punjab',
          directUrl: 'https://tenderservice.pk/45678/solar-electrification-schools',
          publishDate: '2026-11-22',
          closingDate: null
        },
        tsPortal,
        tracks
      );

      expect(res2.isNew).toBe(false);
      expect(getAllTenders({}).length).toBe(countBefore);

      const statutory = getAllTenders({}).find(t => t.reference_no === 'SED-SOLAR-2026-01');
      expect(statutory).toBeDefined();
      const full = getTenderById(statutory!.id)!;
      const secondary = Array.isArray(full.secondary_sources) ? full.secondary_sources : [];
      expect(secondary.some((s: any) => s.portalName === 'Tender Services Pakistan')).toBe(true);
    });

    it('expires undated tender_services rows after 21 days from publish_date while keeping tracked/recent ones', () => {
      const oldTsId = 'ts-undated-old-22d';
      const recentTsId = 'ts-undated-recent-10d';
      const oldOtherId = 'other-undated-30d';

      db.prepare(
        `
        INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url, publish_date, closing_date, pipeline_status)
        VALUES (?, ?, 'Old TS Notice', 'Org', 'tender_services', 'Tender Services Pakistan', 'https://tenderservice.pk/1/a', date('now', '-22 days'), NULL, 'New Opportunity')
      `
      ).run(oldTsId, oldTsId);

      db.prepare(
        `
        INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url, publish_date, closing_date, pipeline_status)
        VALUES (?, ?, 'Recent TS Notice', 'Org', 'tender_services', 'Tender Services Pakistan', 'https://tenderservice.pk/2/b', date('now', '-10 days'), NULL, 'New Opportunity')
      `
      ).run(recentTsId, recentTsId);

      db.prepare(
        `
        INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url, publish_date, closing_date, pipeline_status)
        VALUES (?, ?, 'Other Undated 30d', 'Org', 'pid', 'PID', 'https://pid.gov.pk/3', date('now', '-30 days'), NULL, 'New Opportunity')
      `
      ).run(oldOtherId, oldOtherId);

      try {
        const expiredIds = getExpiredUnreviewedTenderIds(2, 500);
        expect(expiredIds).toContain(oldTsId);
        expect(expiredIds).not.toContain(recentTsId);
        expect(expiredIds).not.toContain(oldOtherId);
      } finally {
        db.prepare('DELETE FROM tenders WHERE id IN (?, ?, ?)').run(oldTsId, recentTsId, oldOtherId);
      }
    });

    it('propagates detail fetchHtml errors on brightspyre and tender_services so detail jobs can retry (AUD-020)', async () => {
      await expect(
        runDetailEnrichment({
          tender: {
            id: 'bsp-err-1',
            portal_id: 'brightspyre',
            title: 'ITB Error',
            organization: 'Org',
            direct_url: 'https://resume.brightspyre.com/jobs/1'
          } as any,
          portal: PORTAL_DEFINITIONS.find(p => p.id === 'brightspyre')!,
          existingDossierCount: 0,
          forceRefresh: false,
          fetchHtml: async () => {
            throw new Error('ETIMEDOUT');
          }
        })
      ).rejects.toThrow(/ETIMEDOUT/);

      await expect(
        runDetailEnrichment({
          tender: {
            id: 'ts-err-1',
            portal_id: 'tender_services',
            title: 'TS Error',
            organization: 'Org',
            direct_url: 'https://tenderservice.pk/1/test'
          } as any,
          portal: tsPortal,
          existingDossierCount: 0,
          forceRefresh: false,
          fetchHtml: async () => {
            throw new Error('ECONNRESET');
          }
        })
      ).rejects.toThrow(/ECONNRESET/);
    });
  });
});
