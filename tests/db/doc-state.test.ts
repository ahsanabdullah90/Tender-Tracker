import { beforeEach, describe, expect, it } from 'vitest';
import {
  backfillMissingDocStates,
  db,
  enqueueDocumentJobs,
  failJob,
  getJobsForTender,
  completeJob,
  initDatabase,
  refreshTenderDocFetchStatus,
  setTenderProvenance
} from '../../src/server/db/index.js';

const PREFIX = 't-doc-state-';

function insertTender(id: string, over: { dossiers?: string; docFetchStatus?: string } = {}) {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, closing_date,
       pipeline_status, ingestion_status, cached_dossiers, doc_fetch_status)
     VALUES (?, ?, 'sppra', 'SPPRA', 'Road works', 'Works Dept', 'https://example.com/t', '2099-01-15T09:00:00.000Z',
       'New Opportunity', 'ready', ?, ?)`
  ).run(id, id, over.dossiers ?? '[]', over.docFetchStatus ?? 'none');
}

const row = (id: string) =>
  db.prepare('SELECT doc_state, doc_state_detail, doc_state_at, doc_next_try_at FROM tenders WHERE id = ?').get(id) as {
    doc_state: string | null;
    doc_state_detail: string | null;
    doc_state_at: string | null;
    doc_next_try_at: string | null;
  };

describe('stored document state (DR-1)', () => {
  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM document_ingest_jobs').run();
    db.prepare('DELETE FROM tenders WHERE id LIKE ?').run(`${PREFIX}%`);
  });

  it('follows a job from first try to retrying to failed, with the reason and the next try time', () => {
    const id = `${PREFIX}flow`;
    insertTender(id, { docFetchStatus: 'pending' });
    enqueueDocumentJobs(id, [{ url: 'https://example.com/a.pdf' }]);
    refreshTenderDocFetchStatus(id);
    expect(row(id).doc_state).toBe('fetching');

    const job = getJobsForTender(id)[0];
    db.prepare('UPDATE document_ingest_jobs SET attempts = 1 WHERE id = ?').run(job.id);
    failJob(job.id, 'HTTP 503 from portal');
    const retrying = row(id);
    expect(retrying.doc_state).toBe('retrying');
    expect(retrying.doc_state_detail).toBe('HTTP 503 from portal');
    expect(retrying.doc_next_try_at).toMatch(/^\d{4}-\d\d-\d\dT[\d:]+Z$/);
    expect(retrying.doc_state_at).toBeTruthy();

    db.prepare('UPDATE document_ingest_jobs SET attempts = max_attempts WHERE id = ?').run(job.id);
    failJob(job.id, 'HTTP 404 not found');
    const failed = row(id);
    expect(failed.doc_state).toBe('failed');
    expect(failed.doc_state_detail).toBe('HTTP 404 not found');
    expect(failed.doc_next_try_at).toBeNull();
  });

  it('is downloaded when the job finishes with a saved file, and keeps its change time while the state is the same', () => {
    const id = `${PREFIX}ok`;
    insertTender(id, { docFetchStatus: 'pending' });
    enqueueDocumentJobs(id, [{ url: 'https://example.com/a.pdf' }]);
    completeJob(getJobsForTender(id)[0].id);
    db.prepare('UPDATE tenders SET cached_dossiers = ? WHERE id = ?').run(
      JSON.stringify([{ originalUrl: 'https://example.com/a.pdf', label: 'Notice', filename: 'a.pdf' }]),
      id
    );
    refreshTenderDocFetchStatus(id);
    const first = row(id);
    expect(first.doc_state).toBe('downloaded');
    db.prepare("UPDATE tenders SET doc_state_at = '2026-01-01 00:00:00' WHERE id = ?").run(id);
    refreshTenderDocFetchStatus(id);
    expect(row(id).doc_state_at).toBe('2026-01-01 00:00:00');
  });

  it('says no files were published when a tender has nothing to fetch', () => {
    const id = `${PREFIX}none`;
    insertTender(id);
    refreshTenderDocFetchStatus(id);
    expect(row(id).doc_state).toBe('no_files_published');
  });

  it('flags a sign-in error as needing sign-in', () => {
    const id = `${PREFIX}signin`;
    insertTender(id, { docFetchStatus: 'pending' });
    enqueueDocumentJobs(id, [{ url: 'https://example.com/a.pdf' }]);
    const job = getJobsForTender(id)[0];
    db.prepare('UPDATE document_ingest_jobs SET attempts = max_attempts WHERE id = ?').run(job.id);
    failJob(job.id, 'HTTP 403 Forbidden: sign in required');
    expect(row(id).doc_state).toBe('needs_sign_in');
  });

  it('follows a status written by the fetch paths (partial means some documents failed)', () => {
    const id = `${PREFIX}partial`;
    insertTender(id, {
      dossiers: JSON.stringify([{ originalUrl: 'https://example.com/a.pdf', label: 'A', filename: 'a.pdf' }]),
      docFetchStatus: 'complete'
    });
    setTenderProvenance(id, { doc_fetch_status: 'partial' });
    expect(row(id).doc_state).toBe('failed');
    setTenderProvenance(id, { doc_fetch_status: 'complete' });
    expect(row(id).doc_state).toBe('downloaded');
  });

  it('fills the state of existing tenders that have none (the migration backfill)', () => {
    const a = `${PREFIX}old-a`;
    const b = `${PREFIX}old-b`;
    insertTender(a, {
      dossiers: JSON.stringify([{ originalUrl: 'https://example.com/a.pdf', label: 'A', filename: 'a.pdf' }]),
      docFetchStatus: 'complete'
    });
    insertTender(b, { docFetchStatus: 'failed' });
    db.prepare('UPDATE tenders SET doc_state = NULL WHERE id IN (?, ?)').run(a, b);
    expect(backfillMissingDocStates()).toBeGreaterThanOrEqual(2);
    expect(row(a).doc_state).toBe('downloaded');
    expect(row(b).doc_state).toBe('failed');
    expect(backfillMissingDocStates()).toBe(0);
  });
});
