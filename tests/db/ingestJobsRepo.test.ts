import { describe, it, expect, beforeEach } from 'vitest';
import {
  db,
  initDatabase,
  createManualTender,
  deleteTenders,
  getAllTenders,
  getTenderById,
  getPortalTenderSummary,
  getExpiredUnreviewedTenderIds,
  getKpiStats,
  setTenderIngestionStatus,
  releaseStaleStagingTenders,
  enqueueDocumentJobs,
  claimDueJobs,
  completeJob,
  failJob,
  releaseExpiredLeases,
  requeueFailedJobs,
  getJobSummaryForTender,
  getJobsForTender,
  deriveDocFetchStatus,
  refreshTenderDocFetchStatus,
  documentJobPriority,
  JOB_PRIORITY,
  DETAIL_DISCOVER_LABEL,
  isDetailPageDiscoveryUrl,
  markDocumentJobsDoneForUrls,
  pruneAlreadyCachedPendingJobs,
  getDocumentQueueCounts,
  getFailedSppraTendersNeedingPublishedDocDiscovery,
  backfillExistingTenderDocumentJobs,
  reconcileStaleTenderDocFetchStatuses,
  updateTenderFields
} from '../../src/server/db/index.js';
import { findCanonicalMatch } from '../../src/server/services/deduplicator.js';

const minutesFromNow = (iso: string) => (new Date(iso.replace(' ', 'T') + 'Z').getTime() - Date.now()) / 60000;

describe('Phase 1: ingestion schema, document job queue and staging visibility', () => {
  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM document_ingest_jobs').run();
    db.prepare('DELETE FROM corrigendum_logs').run();
    db.prepare('DELETE FROM pipeline_audit_logs').run();
    db.prepare('DELETE FROM tenders').run();
  });

  const newTender = (title = 'Supply of Rack Servers') =>
    createManualTender({
      title,
      organization: 'PSEB',
      closing_date: new Date(Date.now() + 10 * 86400000).toISOString()
    });

  describe('1.1 schema migration', () => {
    it('is idempotent and adds the provenance columns and job table', () => {
      expect(() => {
        initDatabase();
        initDatabase();
      }).not.toThrow();
      const cols = db.prepare('PRAGMA table_info(tenders)').all() as { name: string; dflt_value: string | null }[];
      const byName = Object.fromEntries(cols.map(c => [c.name, c]));
      for (const c of [
        'ingestion_status',
        'deadline_source',
        'deadline_confidence',
        'doc_fetch_status',
        'needs_review',
        'review_reason'
      ]) {
        expect(byName[c], c).toBeDefined();
      }
      expect(byName.ingestion_status.dflt_value).toBe("'ready'");
      expect(byName.doc_fetch_status.dflt_value).toBe("'none'");

      const jobCols = (db.prepare('PRAGMA table_info(document_ingest_jobs)').all() as { name: string }[]).map(
        c => c.name
      );
      expect(jobCols).toEqual(
        expect.arrayContaining(['tender_id', 'url', 'priority', 'attempts', 'status', 'lease_until', 'next_retry_at'])
      );
    });

    it('new tenders default to ready / none / not flagged', () => {
      const t = getTenderById(newTender().id)!;
      expect(t.ingestion_status).toBe('ready');
      expect(t.doc_fetch_status).toBe('none');
      expect(t.needs_review).toBe(0);
    });
  });

  describe('1.2 ingestJobsRepo', () => {
    it('assigns priority: corrigendum, then primary documents, then other files', () => {
      expect(documentJobPriority('https://x.gov.pk/uploads/Corrigendum-No-2.pdf')).toBe(JOB_PRIORITY.corrigendum);
      expect(documentJobPriority('Addendum%201.pdf')).toBe(JOB_PRIORITY.corrigendum);
      expect(documentJobPriority('https://x.gov.pk/RFP-Cloud.pdf')).toBe(JOB_PRIORITY.primary);
      expect(documentJobPriority('Tender Notice')).toBe(JOB_PRIORITY.primary);
      expect(documentJobPriority('https://x.gov.pk/BOQ-annex.xlsx')).toBe(JOB_PRIORITY.other);
    });

    it('enqueue is idempotent per (tender, url) and requires an existing tender', () => {
      const t = newTender();
      expect(enqueueDocumentJobs(t.id, [{ url: 'https://x/a.pdf' }, { url: 'https://x/b.pdf' }])).toBe(2);
      expect(enqueueDocumentJobs(t.id, [{ url: 'https://x/a.pdf' }, { url: '' }])).toBe(0);
      expect(getJobsForTender(t.id)).toHaveLength(2);
      expect(() => enqueueDocumentJobs('no-such-tender', [{ url: 'https://x/c.pdf' }])).toThrow();
    });

    it('claims due jobs by priority, counts the attempt, and never hands out the same job twice', () => {
      const t = newTender();
      enqueueDocumentJobs(t.id, [
        { url: 'https://x/boq.xlsx' },
        { url: 'https://x/RFP.pdf' },
        { url: 'https://x/corrigendum.pdf' }
      ]);

      const first = claimDueJobs(2, 10);
      expect(first.map(j => j.url)).toEqual(['https://x/corrigendum.pdf', 'https://x/RFP.pdf']);
      expect(first.every(j => j.status === 'processing' && j.attempts === 1)).toBe(true);
      expect(minutesFromNow(first[0].lease_until!)).toBeGreaterThan(9);

      const second = claimDueJobs(5, 10);
      expect(second.map(j => j.url)).toEqual(['https://x/boq.xlsx']);
      expect(claimDueJobs(5, 10)).toHaveLength(0);
    });

    it('does not claim jobs whose retry time is in the future', () => {
      const t = newTender();
      enqueueDocumentJobs(t.id, [{ url: 'https://x/a.pdf' }]);
      db.prepare(`UPDATE document_ingest_jobs SET next_retry_at = datetime('now', '+5 minutes')`).run();
      expect(claimDueJobs(5)).toHaveLength(0);
    });

    it('backs off 2 → 10 minutes between failures, then retries daily for an open tender (DR-3)', () => {
      const t = newTender();
      enqueueDocumentJobs(t.id, [{ url: 'https://x/a.pdf' }]);
      const [job] = claimDueJobs(1);

      expect(failJob(job.id, 'ETIMEDOUT')).toBe('pending');
      let row = getJobsForTender(t.id)[0];
      expect(row.last_error).toBe('ETIMEDOUT');
      expect(minutesFromNow(row.next_retry_at)).toBeGreaterThan(1.5);
      expect(minutesFromNow(row.next_retry_at)).toBeLessThan(2.5);

      db.prepare(`UPDATE document_ingest_jobs SET next_retry_at = datetime('now', '-1 minute')`).run();
      claimDueJobs(1);
      expect(failJob(job.id, 'ECONNRESET')).toBe('pending');
      row = getJobsForTender(t.id)[0];
      expect(minutesFromNow(row.next_retry_at)).toBeGreaterThan(9);

      db.prepare(`UPDATE document_ingest_jobs SET next_retry_at = datetime('now', '-1 minute')`).run();
      claimDueJobs(1);
      // The third quick failure on an open tender does not end the job: it is tried again tomorrow.
      expect(failJob(job.id, '404')).toBe('pending');
      row = getJobsForTender(t.id)[0];
      expect(row.status).toBe('pending');
      expect(minutesFromNow(row.next_retry_at)).toBeGreaterThan(23 * 60);
      expect(minutesFromNow(row.next_retry_at)).toBeLessThan(25 * 60);
      expect(row.max_attempts).toBe(row.attempts + 1);
      expect(failJob('job-missing', 'x')).toBeNull();
    });

    describe('daily retries after the quick ones (DR-3)', () => {
      const useUpAttempts = (url: string) => {
        const t = newTender();
        enqueueDocumentJobs(t.id, [{ url }]);
        db.prepare('UPDATE document_ingest_jobs SET attempts = 2').run();
        const [job] = claimDueJobs(1);
        expect(job.attempts).toBe(3);
        return { t, job };
      };

      it('keeps retrying once a day and stops after 5 days', () => {
        const { t, job } = useUpAttempts('https://x/a.pdf');
        expect(failJob(job.id, 'ETIMEDOUT')).toBe('pending');
        // A day later it fails again: tried again the next day.
        db.prepare(
          `UPDATE document_ingest_jobs SET next_retry_at = datetime('now', '-1 minute'), created_at = datetime('now', '-2 days')`
        ).run();
        const [again] = claimDueJobs(1);
        expect(again.attempts).toBe(4);
        expect(failJob(again.id, 'ETIMEDOUT')).toBe('pending');
        // Past 5 days old: the next failure is final.
        db.prepare(
          `UPDATE document_ingest_jobs SET next_retry_at = datetime('now', '-1 minute'), created_at = datetime('now', '-6 days')`
        ).run();
        const [last] = claimDueJobs(1);
        expect(failJob(last.id, 'ETIMEDOUT')).toBe('failed');
        expect(getJobsForTender(t.id)[0].status).toBe('failed');
      });

      it('gives up when the tender is closed, Passed, or the error is permanent', () => {
        const closed = useUpAttempts('https://x/closed.pdf');
        db.prepare("UPDATE tenders SET closing_date = datetime('now', '-1 day') WHERE id = ?").run(closed.t.id);
        expect(failJob(closed.job.id, 'ETIMEDOUT')).toBe('failed');

        db.prepare('DELETE FROM document_ingest_jobs').run();
        const passed = useUpAttempts('https://x/passed.pdf');
        db.prepare("UPDATE tenders_ps SET pipeline_status = 'Passed' WHERE id = ?").run(passed.t.id);
        expect(failJob(passed.job.id, 'ETIMEDOUT')).toBe('failed');

        db.prepare('DELETE FROM document_ingest_jobs').run();
        const permanent = useUpAttempts('https://x/empty.pdf');
        expect(failJob(permanent.job.id, 'Empty file', { permanent: true })).toBe('failed');
      });

      it('never gives a one-shot job (max attempts below 3) a daily retry', () => {
        const t = newTender();
        enqueueDocumentJobs(t.id, [{ url: 'https://x/once.pdf', maxAttempts: 1 }]);
        const [job] = claimDueJobs(1);
        expect(failJob(job.id, '500')).toBe('failed');
      });

      it('returns a daily job whose worker crashed to the queue, and fails it once the tender is closed', () => {
        const { t } = useUpAttempts('https://x/crash.pdf');
        db.prepare("UPDATE document_ingest_jobs SET lease_until = datetime('now', '-1 minute')").run();
        expect(releaseExpiredLeases()).toBe(1);
        expect(getJobsForTender(t.id)[0].status).toBe('pending');
        db.prepare("UPDATE tenders SET closing_date = datetime('now', '-1 day') WHERE id = ?").run(t.id);
        claimDueJobs(1);
        db.prepare("UPDATE document_ingest_jobs SET lease_until = datetime('now', '-1 minute')").run();
        expect(releaseExpiredLeases()).toBe(1);
        expect(getJobsForTender(t.id)[0].status).toBe('failed');
      });
    });

    it('returns expired leases to the queue, or fails them when out of attempts', () => {
      const t = newTender();
      enqueueDocumentJobs(t.id, [{ url: 'https://x/a.pdf' }, { url: 'https://x/b.pdf', maxAttempts: 1 }]);
      claimDueJobs(5);
      db.prepare(`UPDATE document_ingest_jobs SET lease_until = datetime('now', '-1 minute')`).run();

      expect(releaseExpiredLeases()).toBe(2);
      const byUrl = Object.fromEntries(getJobsForTender(t.id).map(j => [j.url, j]));
      expect(byUrl['https://x/a.pdf'].status).toBe('pending');
      expect(byUrl['https://x/b.pdf'].status).toBe('failed');
      expect(byUrl['https://x/b.pdf'].last_error).toContain('Lease expired');
      // An active lease is left alone
      claimDueJobs(5);
      expect(releaseExpiredLeases()).toBe(0);
    });

    it('requeues failed jobs with fresh attempts for an operator retry', () => {
      const t = newTender();
      enqueueDocumentJobs(t.id, [{ url: 'https://x/a.pdf', maxAttempts: 1 }]);
      const [job] = claimDueJobs(1);
      failJob(job.id, '500');
      expect(requeueFailedJobs(t.id)).toBe(1);
      const row = getJobsForTender(t.id)[0];
      expect(row.status).toBe('pending');
      expect(row.attempts).toBe(0);
      expect(claimDueJobs(1)).toHaveLength(1);
    });

    it('derives doc_fetch_status from job states', () => {
      const t = newTender();
      expect(refreshTenderDocFetchStatus(t.id)).toBe('none');
      enqueueDocumentJobs(t.id, [
        { url: 'https://x/a.pdf', maxAttempts: 1 },
        { url: 'https://x/b.pdf', maxAttempts: 1 }
      ]);
      expect(refreshTenderDocFetchStatus(t.id)).toBe('pending');

      const [a, b] = claimDueJobs(2);
      completeJob(a.id);
      failJob(b.id, 'timeout');
      expect(getJobSummaryForTender(t.id)).toEqual({ pending: 0, processing: 0, done: 1, failed: 1, total: 2 });
      expect(refreshTenderDocFetchStatus(t.id)).toBe('partial');
      expect(getTenderById(t.id)!.doc_fetch_status).toBe('partial');

      expect(deriveDocFetchStatus({ pending: 0, processing: 0, done: 2, failed: 0, total: 2 })).toBe('complete');
      expect(deriveDocFetchStatus({ pending: 0, processing: 0, done: 0, failed: 2, total: 2 })).toBe('failed');
      expect(deriveDocFetchStatus({ pending: 0, processing: 1, done: 1, failed: 0, total: 2 })).toBe('pending');
    });

    it("deletes a tender's jobs with the tender (ON DELETE CASCADE)", () => {
      const t = newTender();
      enqueueDocumentJobs(t.id, [{ url: 'https://x/a.pdf' }]);
      deleteTenders([t.id], 'user');
      expect((db.prepare('SELECT COUNT(*) c FROM document_ingest_jobs').get() as any).c).toBe(0);
    });

    it('inspects both label and URL for priority and claims ready tracked/urgent tenders before awaiting_scope', () => {
      const awaiting = createManualTender({
        title: 'Generic Awaiting Scope',
        organization: 'Punjab',
        closing_date: new Date(Date.now() + 1 * 86400000).toISOString()
      });
      setTenderIngestionStatus(awaiting.id, 'awaiting_scope');

      const readyLater = createManualTender({
        title: 'Ready Later Closing',
        organization: 'Punjab',
        closing_date: new Date(Date.now() + 15 * 86400000).toISOString()
      });
      const readySoon = createManualTender({
        title: 'Ready Urgent Closing',
        organization: 'Punjab',
        closing_date: new Date(Date.now() + 1 * 86400000).toISOString()
      });
      const trackedLater = createManualTender({
        title: 'Tracked Bookmarked',
        organization: 'Punjab',
        closing_date: new Date(Date.now() + 25 * 86400000).toISOString()
      });
      db.prepare(`UPDATE tenders_ps SET is_bookmarked = 1 WHERE id = ?`).run(trackedLater.id);

      enqueueDocumentJobs(awaiting.id, [{ url: 'https://x/Corrigendum.pdf', label: 'Corrigendum' }]);
      enqueueDocumentJobs(readyLater.id, [{ url: 'https://x/BiddingDocuments/258.pdf', label: 'Generic Title_Doc' }]);
      enqueueDocumentJobs(readySoon.id, [{ url: 'https://x/BiddingDocuments/259.pdf', label: 'PEIMA_Doc' }]);
      enqueueDocumentJobs(trackedLater.id, [{ url: 'https://x/annex.pdf', label: 'Annex' }]);

      // URL /BiddingDocuments/ is inspected even when label is generic
      expect(getJobsForTender(readySoon.id)[0].priority).toBe(JOB_PRIORITY.primary);
      expect(getDocumentQueueCounts()).toEqual({
        readyPending: 3,
        readyTenders: 3,
        awaitingScopePending: 1,
        awaitingScopeTenders: 1,
        totalPending: 4,
        processing: 0,
        processingTenders: 0,
        activeTenderIds: []
      });

      const claimed = claimDueJobs(4, 10);
      expect(claimed.map(j => j.tender_id)).toEqual([trackedLater.id, readySoon.id, readyLater.id, awaiting.id]);
    });

    it('prunes already-cached pending jobs, marks jobs done by URL, and backfills epms_ppra/fde detail pages', () => {
      const tCached = newTender('Already Cached Tender');
      const cachedUrl = 'https://eproc.punjab.gov.pk/BiddingDocuments/cached.pdf';
      // A saved file whose text is stored is done; one with no stored text still needs reading.
      db.prepare(`UPDATE tenders SET cached_dossiers = ?, extracted_text = 'Tender notice text' WHERE id = ?`).run(
        JSON.stringify([
          {
            label: 'Doc',
            localPath: '/api/dossiers/x/doc.pdf',
            originalUrl: cachedUrl,
            mimeType: 'application/pdf',
            sha256: 'abc'
          }
        ]),
        tCached.id
      );
      enqueueDocumentJobs(tCached.id, [{ url: cachedUrl }, { url: 'https://eproc.punjab.gov.pk/Tenders/second.pdf' }]);
      refreshTenderDocFetchStatus(tCached.id);

      expect(pruneAlreadyCachedPendingJobs()).toBe(1);
      const jobsAfterPrune = getJobsForTender(tCached.id);
      expect(jobsAfterPrune.find(j => j.url === cachedUrl)?.status).toBe('done');
      expect(jobsAfterPrune.find(j => j.url.endsWith('second.pdf'))?.status).toBe('pending');

      // markDocumentJobsDoneForUrls reconciles remaining URL & detail discovery
      enqueueDocumentJobs(tCached.id, [
        { url: 'https://epms.ppra.gov.pk/public/tenders/tender-details/TS1', label: DETAIL_DISCOVER_LABEL }
      ]);
      expect(
        markDocumentJobsDoneForUrls(tCached.id, ['https://eproc.punjab.gov.pk/Tenders/second.pdf'], {
          includeDetailDiscover: true
        })
      ).toBe(2);
      expect(refreshTenderDocFetchStatus(tCached.id)).toBe('complete');

      // Backfill detects dedicated epms_ppra & fde detail URLs while ignoring generic links
      expect(
        isDetailPageDiscoveryUrl('https://epms.ppra.gov.pk/public/tenders/tender-details/TS001', 'epms_ppra')
      ).toBe(true);
      expect(isDetailPageDiscoveryUrl('https://fde.gov.pk/download/printing-textbooks/', 'fde')).toBe(true);
      expect(isDetailPageDiscoveryUrl('https://fde.gov.pk/download-category/tender/', 'fde')).toBe(false);
      expect(isDetailPageDiscoveryUrl('https://x.pk/tenders/2', 'pseb')).toBe(false);

      const epmsRow = createManualTender({
        title: 'EPMS Solar Supply',
        organization: 'PPRA',
        direct_url: 'https://epms.ppra.gov.pk/public/tenders/tender-details/TS999',
        closing_date: new Date(Date.now() + 5 * 86400000).toISOString()
      });
      db.prepare(`UPDATE tenders SET portal_id = 'epms_ppra' WHERE id = ?`).run(epmsRow.id);
      expect(backfillExistingTenderDocumentJobs()).toBe(1);
      const epmsJobs = getJobsForTender(epmsRow.id);
      expect(epmsJobs).toHaveLength(1);
      expect(epmsJobs[0].label).toBe(DETAIL_DISCOVER_LABEL);
      expect(getTenderById(epmsRow.id)?.doc_fetch_status).toBe('pending');
    });
  });

  describe('1.3 staging rows are hidden from every read path but visible to dedup', () => {
    it('excludes staging tenders from listing, portal summary, KPIs and retention', () => {
      const visible = newTender('Visible Cloud Servers');
      const staged = newTender('Staged Cloud Servers');
      setTenderIngestionStatus(staged.id, 'staging');
      // Make both eligible for the expired-unreviewed sweep
      db.prepare(`UPDATE tenders SET closing_date = datetime('now', '-10 days'), portal_id = 'pseb'`).run();

      const ids = getAllTenders().map(t => t.id);
      expect(ids).toContain(visible.id);
      expect(ids).not.toContain(staged.id);
      expect(getAllTenders({ status: 'New Opportunity' }).map(t => t.id)).not.toContain(staged.id);

      db.prepare(`UPDATE tenders SET closing_date = datetime('now', '+10 days')`).run();
      expect(getPortalTenderSummary().reduce((n, r) => n + r.total_count, 0)).toBe(1);
      expect(getKpiStats().totalTracked).toBe(1);

      db.prepare(`UPDATE tenders SET closing_date = datetime('now', '-10 days')`).run();
      const expired = getExpiredUnreviewedTenderIds(2, 100);
      expect(expired).toContain(visible.id);
      expect(expired).not.toContain(staged.id);

      // Direct lookup still works (detail view, background worker)
      expect(getTenderById(staged.id)).not.toBeNull();
    });

    it('lets duplicate detection see a staging tender so a parallel scan cannot insert it twice', () => {
      const staged = createManualTender({
        title: 'Supply of Laptops',
        organization: 'FDE',
        reference_no: 'FDE-IT-2026-77'
      });
      setTenderIngestionStatus(staged.id, 'staging');
      const match = findCanonicalMatch({
        referenceNo: 'FDE-IT-2026-77',
        title: 'Supply of Laptops',
        organization: 'FDE'
      });
      expect(match.isDuplicate).toBe(true);
      expect(match.matchedTenderId).toBe(staged.id);
    });

    it('releases tenders stuck in staging after a crash', () => {
      const fresh = newTender('Fresh staging');
      const stuck = newTender('Stuck staging');
      setTenderIngestionStatus(fresh.id, 'staging');
      setTenderIngestionStatus(stuck.id, 'staging');
      db.prepare(`UPDATE tenders SET updated_at = datetime('now', '-2 hours') WHERE id = ?`).run(stuck.id);

      expect(releaseStaleStagingTenders(60)).toBe(1);
      expect(getTenderById(stuck.id)!.ingestion_status).toBe('ready');
      expect(getTenderById(fresh.id)!.ingestion_status).toBe('staging');
    });

    it('returns distinct tender/listing/processing counts, hydrates tender job counts, and reconciles stale doc_fetch_status', () => {
      const tReady1 = newTender('Ready Tender One');
      const tReady2 = newTender('Ready Tender Two');
      const tScope = newTender('Awaiting Scope Tender');
      setTenderIngestionStatus(tScope.id, 'awaiting_scope');

      enqueueDocumentJobs(tReady1.id, [{ url: 'https://x.gov.pk/r1-a.pdf' }, { url: 'https://x.gov.pk/r1-b.pdf' }]);
      enqueueDocumentJobs(tReady2.id, [{ url: 'https://x.gov.pk/r2-a.pdf' }]);
      enqueueDocumentJobs(tScope.id, [{ url: 'https://x.gov.pk/s1-a.pdf' }, { url: 'https://x.gov.pk/s1-b.pdf' }]);

      // Claim 1 ready job so it enters 'processing'
      const claimed = claimDueJobs(1, 10);
      expect(claimed).toHaveLength(1);

      const counts = getDocumentQueueCounts();
      expect(counts.processing).toBe(1);
      expect(counts.processingTenders).toBe(1);
      expect(counts.activeTenderIds).toEqual([claimed[0].tender_id]);
      expect(counts.readyPending).toBe(2);
      expect(counts.readyTenders).toBe(2);
      expect(counts.awaitingScopePending).toBe(2);
      expect(counts.awaitingScopeTenders).toBe(1);
      expect(counts.totalPending).toBe(4);

      const single = getTenderById(claimed[0].tender_id)!;
      expect(single.doc_jobs_processing).toBe(1);
      expect(single.doc_jobs_pending).toBe(1);

      const allReady = getAllTenders();
      const listedTwo = allReady.find(t => t.id === tReady2.id)!;
      expect(listedTwo.doc_jobs_pending).toBe(1);
      expect(listedTwo.doc_jobs_processing).toBe(0);

      // Reconcile drifted doc_fetch_status: orphan 'pending' with 0 jobs -> 'none', and 'none' with cached dossier -> 'complete'
      const orphanPending = newTender('Orphan Pending');
      db.prepare(`UPDATE tenders SET doc_fetch_status = 'pending' WHERE id = ?`).run(orphanPending.id);

      const cachedNone = newTender('Cached None');
      updateTenderFields(cachedNone.id, {
        cached_dossiers: [
          {
            label: 'NIT',
            localPath: `/api/dossiers/${cachedNone.id}/doc.pdf`,
            originalUrl: 'https://x/doc.pdf',
            mimeType: 'application/pdf',
            sha256: 'abc'
          }
        ]
      });
      db.prepare(`UPDATE tenders SET doc_fetch_status = 'none' WHERE id = ?`).run(cachedNone.id);

      expect(reconcileStaleTenderDocFetchStatuses()).toBeGreaterThanOrEqual(2);
      expect(getTenderById(orphanPending.id)?.doc_fetch_status).toBe('none');
      expect(getTenderById(cachedNone.id)?.doc_fetch_status).toBe('complete');
    });

    it('includes Watching tenders in getPortalTenderSummary unread and total counts', () => {
      const tNew = newTender('Inbox New Opportunity');
      const tWatch = newTender('Inbox Watching Tender');
      db.prepare(
        `UPDATE tenders_ps SET portal_id = 'pseb', portal_name = 'PSEB', viewed = 0, closing_date = datetime('now', '+2 days')`
      ).run();
      db.prepare(`UPDATE tenders_ps SET pipeline_status = 'Watching' WHERE id = ?`).run(tWatch.id);

      const summary = getPortalTenderSummary().find(r => r.portal_id === 'pseb');
      expect(summary).toBeDefined();
      expect(summary!.total_count).toBe(2);
      expect(summary!.unread_count).toBe(2);
      expect(getAllTenders().map(t => t.id)).toEqual(expect.arrayContaining([tNew.id, tWatch.id]));
    });

    it('fails permanent errors on attempt 1, skips awaiting_scope in cached-job pruning, and finds failed SPPRA pdid tenders', () => {
      // 1. failJob({ permanent: true }) fails immediately on attempt 1
      const tPerm = newTender('Permanent Fail Test');
      enqueueDocumentJobs(tPerm.id, [{ url: 'https://x.gov.pk/perm.pdf' }]);
      const [claimed] = claimDueJobs(1, 10);
      expect(failJob(claimed.id, 'EPADS Base-64 invalid', { permanent: true })).toBe('failed');
      expect(getJobsForTender(tPerm.id)[0].status).toBe('failed');

      // 2. pruneAlreadyCachedPendingJobs() prunes cached ready jobs but preserves awaiting_scope pending jobs
      const tReady = newTender('Cached Ready');
      const tScope = newTender('Cached Awaiting Scope');
      setTenderIngestionStatus(tScope.id, 'awaiting_scope');
      const readyUrl = 'https://x.gov.pk/ready-cached.pdf';
      const scopeUrl = 'https://x.gov.pk/scope-cached.pdf';
      updateTenderFields(tReady.id, {
        cached_dossiers: [
          {
            label: 'NIT',
            localPath: `/api/dossiers/${tReady.id}/doc.pdf`,
            originalUrl: readyUrl,
            mimeType: 'application/pdf',
            sha256: 'r1'
          }
        ]
      });
      updateTenderFields(tScope.id, {
        cached_dossiers: [
          {
            label: 'NIT',
            localPath: `/api/dossiers/${tScope.id}/doc.pdf`,
            originalUrl: scopeUrl,
            mimeType: 'application/pdf',
            sha256: 's1'
          }
        ]
      });
      db.prepare(`UPDATE tenders SET extracted_text = 'Tender notice text' WHERE id IN (?, ?)`).run(
        tReady.id,
        tScope.id
      );
      enqueueDocumentJobs(tReady.id, [{ url: readyUrl }]);
      enqueueDocumentJobs(tScope.id, [{ url: scopeUrl }]);

      expect(pruneAlreadyCachedPendingJobs()).toBe(1);
      expect(getJobsForTender(tReady.id)[0].status).toBe('done');
      expect(getJobsForTender(tScope.id)[0].status).toBe('pending');

      // 3. getFailedSppraTendersNeedingPublishedDocDiscovery() returns eligible SPPRA rows only
      const spEligible = newTender('SPPRA Eligible');
      db.prepare(
        `UPDATE tenders SET portal_id = 'sppra', direct_url = 'https://portalsindh.eprocure.gov.pk/#/?tender=EPADS-S-1&pdid=717344' WHERE id = ?`
      ).run(spEligible.id);
      enqueueDocumentJobs(spEligible.id, [{ url: 'https://apiprd.eprocure.gov.pk/dl?id=768301&guid=g1' }]);
      const [spJob] = claimDueJobs(5, 10).filter(j => j.tender_id === spEligible.id);
      failJob(spJob.id, 'Empty payload', { permanent: true });
      refreshTenderDocFetchStatus(spEligible.id);

      const spMulti = newTender('SPPRA Already Tried Multiple');
      db.prepare(
        `UPDATE tenders SET portal_id = 'sppra', direct_url = 'https://portalsindh.eprocure.gov.pk/#/?tender=EPADS-S-2&pdid=717345' WHERE id = ?`
      ).run(spMulti.id);
      enqueueDocumentJobs(spMulti.id, [
        { url: 'https://apiprd.eprocure.gov.pk/dl?id=768302&guid=g2' },
        { url: 'https://apiprd.eprocure.gov.pk/dl?id=8981532&guid=g3' }
      ]);
      for (const j of claimDueJobs(10, 10).filter(x => x.tender_id === spMulti.id)) {
        failJob(j.id, 'Empty payload', { permanent: true });
      }
      refreshTenderDocFetchStatus(spMulti.id);

      const candidates = getFailedSppraTendersNeedingPublishedDocDiscovery();
      expect(candidates.map(c => c.id)).toEqual([spEligible.id]);
    });
  });
});
