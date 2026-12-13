import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  db,
  initDatabase,
  getTenderById,
  getJobsForTender,
  isTenderSuppressed,
  upsertScrapedTender
} from '../../src/server/db/index.js';
import {
  queueTenderDocuments,
  rejectNewTender,
  resolvePublishDate
} from '../../src/server/scrapers/ingest/ingestShared.js';
import { isTransientFetchError, withRetry } from '../../src/server/scrapers/scraperUtils.js';
import { httpStatusError } from '../../src/shared/errors.js';

/** The steps every ingest path shares (SCR-9, SCR-10) and the shared retry helper (SCR-11). */

function stageTender(id: string): void {
  upsertScrapedTender({
    id,
    canonical_id: id,
    reference_no: null,
    title: 'Supply of Solar Panels',
    organization: 'Test Org',
    portal_id: 'punjab_eproc',
    portal_name: 'Punjab PPRA',
    direct_url: `https://example.gov.pk/${id}`,
    domain_tracks: ['Solar'],
    matched_keywords: [],
    match_score: 80,
    semantic_score: 0,
    embedding: null,
    publish_date: null,
    publish_date_source: null,
    closing_date: null,
    closing_date_formatted: 'Not Available',
    estimated_value: null,
    location: 'Pakistan',
    description: '',
    cached_dossiers: [],
    attachment_urls: [],
    has_corrigendum: 0,
    ingestion_status: 'staging',
    deadline_source: null,
    deadline_confidence: null,
    doc_fetch_status: 'pending',
    needs_review: 0,
    review_reason: null
  });
}

describe('ingestShared helpers', () => {
  beforeEach(() => {
    initDatabase();
    db.prepare("DELETE FROM tenders WHERE id LIKE 'shared-%'").run();
    db.prepare("DELETE FROM deleted_tenders WHERE id LIKE 'shared-%'").run();
  });

  describe('resolvePublishDate', () => {
    it('prefers the listing date, then an upload-folder month marked as such, else nothing', () => {
      expect(
        resolvePublishDate(
          { directUrl: 'https://x.gov.pk/wp-content/uploads/2026/05/a.pdf', publishDate: '2026-06-01' },
          []
        )
      ).toEqual({ publishDate: '2026-06-01', publishDateSource: 'listing', inferred: null });

      const fromFolder = resolvePublishDate({ directUrl: 'https://x.gov.pk/tender/1' }, [
        'https://x.gov.pk/wp-content/uploads/2026/05/notice.pdf'
      ]);
      expect(fromFolder.publishDateSource).toBe('upload_folder');
      expect(fromFolder.publishDate).toBe(fromFolder.inferred);
      expect(fromFolder.inferred).toMatch(/^2026-05/);

      expect(resolvePublishDate({ directUrl: 'https://x.gov.pk/tender/1' }, [])).toEqual({
        publishDate: null,
        publishDateSource: null,
        inferred: null
      });
    });
  });

  describe('rejectNewTender', () => {
    it('drops the staged row and suppresses the listing so the next scan skips it', () => {
      stageTender('shared-reject');
      const result = rejectNewTender('shared-reject', 'shared-reject', null, 'stale', {
        staged: true,
        hadDossiers: false
      });
      expect(result).toEqual({ isNew: false, hasCorrigendum: false, matched: true });
      expect(getTenderById('shared-reject')).toBeNull();
      expect(isTenderSuppressed('shared-reject', 'shared-reject', null)).toBe(true);
    });
  });

  describe('queueTenderDocuments', () => {
    it('queues new links once and reports how many were added', () => {
      stageTender('shared-queue');
      const jobs = [{ url: 'https://example.gov.pk/a.pdf' }, { url: 'https://example.gov.pk/b.pdf' }];
      expect(queueTenderDocuments('shared-queue', jobs, { context: 'documents' })).toBe(2);
      expect(queueTenderDocuments('shared-queue', jobs, { context: 'documents' })).toBe(0);
      expect(getJobsForTender('shared-queue')).toHaveLength(2);
      expect(queueTenderDocuments('shared-queue', [], { context: 'documents' })).toBe(0);
    });

    it('never throws: a queue error is logged and counts as nothing queued', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      try {
        // No such tender: the job insert fails its foreign key.
        expect(
          queueTenderDocuments('shared-missing', [{ url: 'https://example.gov.pk/c.pdf' }], { context: 'documents' })
        ).toBe(0);
        expect(warn).toHaveBeenCalled();
      } finally {
        warn.mockRestore();
      }
    });
  });
});

describe('withRetry and isTransientFetchError', () => {
  it('retries transient failures with the given delays, then succeeds', async () => {
    const sleep = vi.fn(async (_ms: number) => undefined);
    let calls = 0;
    const value = await withRetry(
      async () => {
        calls++;
        if (calls < 3) throw httpStatusError('busy', 503);
        return 'ok';
      },
      { maxRetries: 2, isTransient: isTransientFetchError, delayMs: a => 250 * a, sleep }
    );
    expect(value).toBe('ok');
    expect(sleep.mock.calls.map(c => c[0])).toEqual([250, 500]);
  });

  it('throws at once on a non-transient error and after the last retry otherwise', async () => {
    const sleep = vi.fn(async (_ms: number) => undefined);
    await expect(
      withRetry(() => Promise.reject(httpStatusError('missing', 404)), {
        maxRetries: 2,
        isTransient: isTransientFetchError,
        delayMs: () => 1,
        sleep
      })
    ).rejects.toThrow('missing');
    expect(sleep).not.toHaveBeenCalled();

    await expect(
      withRetry(() => Promise.reject(new Error('fetch failed')), {
        maxRetries: 1,
        isTransient: isTransientFetchError,
        delayMs: () => 1,
        sleep
      })
    ).rejects.toThrow('fetch failed');
    expect(sleep).toHaveBeenCalledTimes(1);
  });
});
