import { beforeEach, describe, expect, it } from 'vitest';
import {
  DOC_SELF_CHECK_KEY,
  db,
  getJobsForTender,
  initDatabase,
  queueFixableTenders
} from '../../src/server/db/index.js';

const PREFIX = 't-self-check-';

function insertTender(id: string, over: { state?: string; status?: string; closing?: string } = {}) {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, closing_date,
       pipeline_status, ingestion_status, cached_dossiers, doc_fetch_status, attachment_urls, doc_state)
     VALUES (?, ?, 'sppra', 'SPPRA', 'Road works', 'Works Dept', 'https://example.com/t', ?, ?, 'ready', '[]', 'failed',
       '["https://example.com/a.pdf"]', ?)`
  ).run(id, id, over.closing ?? '2099-01-15T09:00:00.000Z', over.status ?? 'New Opportunity', over.state ?? 'failed');
}

describe('start-up self-check queues fixable tenders once per update (DR-5)', () => {
  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM document_ingest_jobs').run();
    db.prepare('DELETE FROM tenders WHERE id LIKE ?').run(`${PREFIX}%`);
    db.prepare('UPDATE tenders SET doc_state = ? WHERE doc_state IN (?, ?, ?)').run(
      'downloaded',
      'failed',
      'portal_blocked',
      'no_files_published'
    );
    db.prepare('DELETE FROM app_settings WHERE key = ?').run(DOC_SELF_CHECK_KEY);
  });

  it('queues failed, blocked and no-files open tenders; leaves sign-in, passed and closed alone', () => {
    for (const state of ['failed', 'portal_blocked', 'no_files_published'])
      insertTender(`${PREFIX}${state}`, { state });
    insertTender(`${PREFIX}signin`, { state: 'needs_sign_in' });
    insertTender(`${PREFIX}passed`, { status: 'Passed' });
    insertTender(`${PREFIX}closed`, { closing: '2020-01-01T00:00:00.000Z' });

    expect(queueFixableTenders()).toBe(3);
    for (const state of ['failed', 'portal_blocked', 'no_files_published']) {
      expect(getJobsForTender(`${PREFIX}${state}`)).toHaveLength(1);
    }
    for (const other of ['signin', 'passed', 'closed']) expect(getJobsForTender(`${PREFIX}${other}`)).toHaveLength(0);
  });

  it('runs once per revision: not again at the next start, but again after a higher revision', () => {
    insertTender(`${PREFIX}once`);
    expect(queueFixableTenders(db, 1)).toBe(1);
    db.prepare('DELETE FROM document_ingest_jobs').run();
    db.prepare('UPDATE tenders SET doc_state = ? WHERE id = ?').run('failed', `${PREFIX}once`);
    expect(queueFixableTenders(db, 1)).toBe(0);
    expect(getJobsForTender(`${PREFIX}once`)).toHaveLength(0);
    expect(queueFixableTenders(db, 2)).toBe(1);
  });

  it('puts a failed job back in the queue instead of adding a second one', () => {
    const id = `${PREFIX}retry`;
    insertTender(id);
    db.prepare(
      `INSERT INTO document_ingest_jobs (id, tender_id, url, priority, max_attempts, status, attempts, next_retry_at, last_error)
       VALUES ('job-retry', ?, 'https://example.com/a.pdf', 20, 3, 'failed', 3, CURRENT_TIMESTAMP, 'HTTP 404')`
    ).run(id);
    expect(queueFixableTenders()).toBe(1);
    const jobs = getJobsForTender(id);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].status).toBe('pending');
    expect(jobs[0].attempts).toBe(0);
  });
});
