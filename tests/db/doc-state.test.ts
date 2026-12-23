import { beforeEach, describe, expect, it } from 'vitest';
import {
  backfillMissingDocStates,
  completeJob,
  db,
  enqueueDocumentJobs,
  failJob,
  getJobsForTender,
  initDatabase,
  recomputeOpenDocStates,
  refreshTenderDocFetchStatus,
  setTenderProvenance,
  DETAIL_DISCOVER_LABEL
} from '../../src/server/db/index.js';

const PREFIX = 't-doc-state-';
const FILE = JSON.stringify([{ originalUrl: 'https://example.com/a.pdf', label: 'A', filename: 'a.pdf' }]);
const TEMPLATE_NOTICE = JSON.stringify([
  {
    originalUrl: 'https://eprocure.gov.pk/downloadportalfilebyguid?guid=abc&name=Tender%20Notice',
    label: 'Tender Notice',
    filename: 'notice.pdf'
  }
]);

function insertTender(id: string, over: { dossiers?: string; docFetchStatus?: string; text?: string } = {}) {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, closing_date,
       pipeline_status, ingestion_status, cached_dossiers, doc_fetch_status, extracted_text)
     VALUES (?, ?, 'sppra', 'SPPRA', 'Road works', 'Works Dept', 'https://example.com/t', '2099-01-15T09:00:00.000Z',
       'New Opportunity', 'ready', ?, ?, ?)`
  ).run(id, id, over.dossiers ?? '[]', over.docFetchStatus ?? 'none', over.text ?? '');
}

type StateRow = {
  doc_state: string | null;
  doc_state_detail: string | null;
  doc_state_at: string | null;
  doc_next_try_at: string | null;
};
const row = (id: string) =>
  db
    .prepare('SELECT doc_state, doc_state_detail, doc_state_at, doc_next_try_at FROM tenders WHERE id = ?')
    .get(id) as StateRow;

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
    expect(retrying.doc_state_at).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/);

    // Out of quick retries and older than the 5 daily retry days (DR-3): the next failure is final.
    db.prepare(
      "UPDATE document_ingest_jobs SET attempts = max_attempts, created_at = datetime('now', '-6 days') WHERE id = ?"
    ).run(job.id);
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
    db.prepare('UPDATE tenders SET cached_dossiers = ? WHERE id = ?').run(FILE, id);
    refreshTenderDocFetchStatus(id);
    expect(row(id).doc_state).toBe('downloaded');
    db.prepare("UPDATE tenders SET doc_state_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(id);
    refreshTenderDocFetchStatus(id);
    expect(row(id).doc_state_at).toBe('2026-01-01T00:00:00.000Z');
  });

  it('is not checked yet for an EPADS tender that was never queued', () => {
    const id = `${PREFIX}never`;
    insertTender(id);
    refreshTenderDocFetchStatus(id);
    expect(row(id).doc_state).toBe('not_checked');
  });

  it('is not checked yet for a BPPRA tender fetched before the notice-text fix (finished fetch, no text)', () => {
    const id = `${PREFIX}bppra`;
    insertTender(id, { docFetchStatus: 'none' });
    enqueueDocumentJobs(id, [{ url: 'https://bppra.example/t', label: DETAIL_DISCOVER_LABEL }]);
    completeJob(getJobsForTender(id)[0].id);
    refreshTenderDocFetchStatus(id);
    expect(row(id).doc_state).toBe('not_checked');
  });

  it('is not checked yet when the only file is the shared Tender Notice link', () => {
    const id = `${PREFIX}template`;
    insertTender(id, { dossiers: TEMPLATE_NOTICE, docFetchStatus: 'none', text: 'Notice text from the listing' });
    enqueueDocumentJobs(id, [
      { url: 'https://eprocure.gov.pk/downloadportalfilebyguid?guid=abc&name=Tender%20Notice' }
    ]);
    completeJob(getJobsForTender(id)[0].id);
    refreshTenderDocFetchStatus(id);
    expect(row(id).doc_state).toBe('not_checked');
  });

  it('says the portal published no files once the detail page was read and the notice text is saved', () => {
    const id = `${PREFIX}nofiles`;
    insertTender(id, { text: 'Notice text from the portal page' });
    enqueueDocumentJobs(id, [{ url: 'https://example.com/t', label: DETAIL_DISCOVER_LABEL }]);
    completeJob(getJobsForTender(id)[0].id);
    refreshTenderDocFetchStatus(id);
    expect(row(id).doc_state).toBe('no_files_published');
    expect(row(id).doc_state_detail).toContain('notice text is saved');
  });

  it('separates a sign-in request from a portal block', () => {
    const signIn = `${PREFIX}signin`;
    const blocked = `${PREFIX}blocked`;
    for (const [id, message] of [
      [signIn, 'HTTP 401 unauthorized: sign in required'],
      [blocked, 'HTTP 403 Forbidden']
    ]) {
      insertTender(id, { docFetchStatus: 'pending' });
      enqueueDocumentJobs(id, [{ url: `https://example.com/${id}.pdf` }]);
      const job = getJobsForTender(id)[0];
      db.prepare('UPDATE document_ingest_jobs SET attempts = max_attempts WHERE id = ?').run(job.id);
      failJob(job.id, message);
    }
    expect(row(signIn).doc_state).toBe('needs_sign_in');
    expect(row(blocked).doc_state).toBe('portal_blocked');
  });

  it('follows a status written by the fetch paths (partial means some documents failed)', () => {
    const id = `${PREFIX}partial`;
    insertTender(id, { dossiers: FILE, docFetchStatus: 'complete' });
    setTenderProvenance(id, { doc_fetch_status: 'partial' });
    expect(row(id).doc_state).toBe('failed');
    setTenderProvenance(id, { doc_fetch_status: 'complete' });
    expect(row(id).doc_state).toBe('downloaded');
  });

  it('fills the state of existing tenders that have none (the migration backfill)', () => {
    const a = `${PREFIX}old-a`;
    const b = `${PREFIX}old-b`;
    insertTender(a, { dossiers: FILE, docFetchStatus: 'complete' });
    insertTender(b, { docFetchStatus: 'failed' });
    db.prepare('UPDATE tenders SET doc_state = NULL WHERE id IN (?, ?)').run(a, b);
    expect(backfillMissingDocStates()).toBeGreaterThanOrEqual(2);
    expect(row(a).doc_state).toBe('downloaded');
    expect(row(b).doc_state).toBe('failed');
    expect(backfillMissingDocStates()).toBe(0);
  });

  it('recomputes open tenders at start-up so a change made outside the fetch paths cannot leave it stale', () => {
    const open = `${PREFIX}stale-open`;
    const passed = `${PREFIX}stale-passed`;
    insertTender(open, { dossiers: FILE, docFetchStatus: 'complete' });
    insertTender(passed, { dossiers: FILE, docFetchStatus: 'complete' });
    db.prepare("UPDATE tenders_ps SET pipeline_status = 'Passed' WHERE id = ?").run(passed);
    refreshTenderDocFetchStatus(open);
    refreshTenderDocFetchStatus(passed);
    expect(row(open).doc_state).toBe('downloaded');

    // A slim, duplicate merge, restore or Pull empties the file list without going through the fetch paths.
    db.prepare("UPDATE tenders SET cached_dossiers = '[]' WHERE id IN (?, ?)").run(open, passed);
    recomputeOpenDocStates();
    expect(row(open).doc_state).toBe('not_checked');
    expect(row(passed).doc_state).toBe('downloaded');
  });
});
