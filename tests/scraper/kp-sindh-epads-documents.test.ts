import { describe, it, expect, beforeEach } from 'vitest';
import {
  db,
  initDatabase,
  createManualTender,
  getTenderById,
  updateTenderFields,
  refreshTenderDocFetchStatus,
  reconcileStaleTenderDocFetchStatuses,
  backfillExistingTenderDocumentJobs,
  getJobsForTender
} from '../../src/server/db/index.js';
import { hasAutoFetchableDocuments } from '../../src/client/components/inbox/detailHelpers.js';
import type { Tender } from '../../src/shared/types.js';
import { relabelTemplateDossier } from '../../src/server/services/dossierLabel.js';
import { buildSppraDownloadUrl, isSppraTemplateNoticeUrl } from '../../src/server/services/sppraClient.js';
import {
  countRealDossiers,
  dropTemplateNoticeLinks,
  isSppraTemplateNoticeLink,
  isTemplateDossierLabel
} from '../../src/shared/documentUtils.js';

const NOTICE_URL = buildSppraDownloadUrl(768606, 'a1b2c3d4-0000-0000-0000-000000000001', 'Tender Notice');
const REAL_URL = buildSppraDownloadUrl(768607, 'a1b2c3d4-0000-0000-0000-000000000002', 'Standard Bidding Document');

const dossier = (label: string, originalUrl: string, sha: string) => ({
  label,
  localPath: `/api/dossiers/x/${sha}.pdf`,
  originalUrl,
  mimeType: 'application/pdf',
  sha256: sha
});

describe('KP and Sindh EPADS documents: Template labels', () => {
  it('recognises the portal placeholder label, with or without an index', () => {
    expect(isTemplateDossierLabel('Template')).toBe(true);
    expect(isTemplateDossierLabel(' template 2 ')).toBe(true);
    expect(isTemplateDossierLabel('Template of Contract')).toBe(false);
    expect(isTemplateDossierLabel(undefined)).toBe(false);
  });

  it('names a "Template" file after the real file in the download headers', () => {
    expect(relabelTemplateDossier('Template', `attachment; filename="SBD,s 1.7 (M) Purchase of Laptop.pdf"`)).toBe(
      'SBD,s 1.7 (M) Purchase of Laptop'
    );
    expect(relabelTemplateDossier('Template 2', `attachment; filename="Tender_Document_Final.pdf"`)).toBe(
      'Tender Document Final'
    );
  });

  it('falls back to "Bidding Document" when the download carries no usable name', () => {
    expect(relabelTemplateDossier('Template')).toBe('Bidding Document');
    expect(relabelTemplateDossier('Template 3', 'attachment')).toBe('Bidding Document 3');
    expect(relabelTemplateDossier('Template', `attachment; filename=".pdf"`)).toBe('Bidding Document');
  });

  it('leaves every other label alone', () => {
    expect(relabelTemplateDossier('Corrigendum', `attachment; filename="Corr 1.pdf"`)).toBe('Corrigendum');
    expect(relabelTemplateDossier('Standard Bidding Document')).toBe('Standard Bidding Document');
  });
});

describe('KP and Sindh EPADS documents: old "Tender Notice" link is not a file', () => {
  it('flags only the synthetic "Tender Notice" download link', () => {
    expect(isSppraTemplateNoticeLink(NOTICE_URL)).toBe(true);
    expect(isSppraTemplateNoticeUrl(NOTICE_URL)).toBe(true);
    expect(isSppraTemplateNoticeLink(REAL_URL)).toBe(false);
    expect(isSppraTemplateNoticeLink('https://example.com/downloadportalfilebyguid?name=Tender%20Notice')).toBe(false);
    expect(isSppraTemplateNoticeLink(undefined)).toBe(false);
  });

  it('drops the old Tender Notice link once a real file is stored, and only then', () => {
    const withReal = [dossier('Tender Notice', NOTICE_URL, 'n6'), dossier('Bidding Document', REAL_URL, 'r6')];
    expect(dropTemplateNoticeLinks(withReal)).toBe(1);
    expect(withReal.map(d => d.label)).toEqual(['Bidding Document']);
    const noticeOnly = [dossier('Tender Notice', NOTICE_URL, 'n7')];
    expect(dropTemplateNoticeLinks(noticeOnly)).toBe(0);
    expect(noticeOnly.length).toBe(1);
  });

  it("counts only the tender's own files", () => {
    expect(countRealDossiers([{ originalUrl: NOTICE_URL }])).toBe(0);
    expect(countRealDossiers([{ originalUrl: NOTICE_URL }, { originalUrl: REAL_URL }])).toBe(1);
    expect(countRealDossiers([])).toBe(0);
  });

  describe('document status', () => {
    beforeEach(() => {
      initDatabase();
      db.prepare('DELETE FROM document_ingest_jobs').run();
      db.prepare('DELETE FROM corrigendum_logs').run();
      db.prepare('DELETE FROM pipeline_audit_logs').run();
      db.prepare('DELETE FROM tenders').run();
    });

    const tenderWith = (title: string, dossiers: ReturnType<typeof dossier>[]) => {
      const t = createManualTender({
        title,
        organization: 'KPPRA',
        closing_date: new Date(Date.now() + 10 * 86400000).toISOString()
      });
      updateTenderFields(t.id, { cached_dossiers: dossiers });
      db.prepare(`UPDATE tenders SET doc_fetch_status = 'complete' WHERE id = ?`).run(t.id);
      return t.id;
    };

    it('does not mark a tender complete when its only file is the old Tender Notice link', () => {
      const id = tenderWith('Notice only', [dossier('Tender Notice', NOTICE_URL, 'n1')]);
      expect(refreshTenderDocFetchStatus(id)).toBe('none');
      expect(getTenderById(id)?.doc_fetch_status).toBe('none');
    });

    it('keeps a tender complete when it has its own file next to the old link', () => {
      const id = tenderWith('Notice and file', [
        dossier('Tender Notice', NOTICE_URL, 'n2'),
        dossier('Standard Bidding Document', REAL_URL, 'r2')
      ]);
      expect(refreshTenderDocFetchStatus(id)).toBe('complete');
    });

    it('the start-up reconcile resets a notice-only "complete" tender and leaves a real one', () => {
      const noticeOnly = tenderWith('Notice only 2', [dossier('Tender Notice', NOTICE_URL, 'n3')]);
      const real = tenderWith('Real file', [dossier('Standard Bidding Document', REAL_URL, 'r3')]);
      const reset: string[] = [];
      reconcileStaleTenderDocFetchStatuses(reset);
      expect(getTenderById(noticeOnly)?.doc_fetch_status).toBe('none');
      expect(reset).toContain(noticeOnly);
      expect(getTenderById(real)?.doc_fetch_status).toBe('complete');
      expect(reset).not.toContain(real);
    });

    it('the start-up backfill queues a detail fetch for a notice-only tender, but not one with its own file', () => {
      const KP_PAGE = 'https://portalkp.eprocure.gov.pk/#/?tender=EPADS-K-26120804234&pdid=639287';
      const noticeOnly = tenderWith('KP notice only', [dossier('Tender Notice', NOTICE_URL, 'n4')]);
      const real = tenderWith('KP real file', [dossier('Standard Bidding Document', REAL_URL, 'r4')]);
      for (const id of [noticeOnly, real]) {
        db.prepare(
          `UPDATE tenders_ps SET portal_id = 'kppra', direct_url = ?, pipeline_status = 'New Opportunity', doc_fetch_status = 'none' WHERE id = ?`
        ).run(KP_PAGE, id);
      }
      expect(backfillExistingTenderDocumentJobs()).toBe(1);
      expect(getJobsForTender(noticeOnly).length).toBe(1);
      expect(getJobsForTender(real).length).toBe(0);
    });

    it('the Detail pane auto-fetches a notice-only KP tender but not one with its own file', () => {
      const base = {
        pipeline_status: 'New Opportunity',
        doc_fetch_status: 'none',
        portal_id: 'kppra',
        direct_url: 'https://portalkp.eprocure.gov.pk/#/?tender=EPADS-K-1&pdid=639287',
        attachment_urls: []
      };
      const noticeOnly = {
        ...base,
        cached_dossiers: [dossier('Tender Notice', NOTICE_URL, 'n5')]
      } as unknown as Tender;
      const real = {
        ...base,
        cached_dossiers: [dossier('Standard Bidding Document', REAL_URL, 'r5')]
      } as unknown as Tender;
      expect(hasAutoFetchableDocuments(noticeOnly)).toBe(true);
      expect(hasAutoFetchableDocuments(real)).toBe(false);
    });
  });
});
