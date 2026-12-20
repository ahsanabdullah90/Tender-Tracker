import { beforeEach, describe, expect, it } from 'vitest';
import {
  completeJob,
  db,
  getJobsForTender,
  initDatabase,
  queueNotCheckedTenders,
  refreshTenderDocFetchStatus
} from '../../src/server/db/index.js';

const PREFIX = 't-not-checked-';

function insertTender(id: string, over: { status?: string; ingestion?: string; closing?: string } = {}) {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, closing_date,
       pipeline_status, ingestion_status, cached_dossiers, doc_fetch_status, attachment_urls, doc_state)
     VALUES (?, ?, 'sppra', 'SPPRA', 'Road works', 'Works Dept', 'https://example.com/t', ?, ?, ?, '[]', 'none',
       '["https://example.com/a.pdf"]', 'not_checked')`
  ).run(
    id,
    id,
    over.closing ?? '2099-01-15T09:00:00.000Z',
    over.status ?? 'New Opportunity',
    over.ingestion ?? 'ready'
  );
}

describe('queueing tenders that are not checked yet (DR-2, D-8)', () => {
  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM document_ingest_jobs').run();
    db.prepare('DELETE FROM tenders WHERE id LIKE ?').run(`${PREFIX}%`);
    db.prepare("DELETE FROM app_settings WHERE key = 'doc_not_checked_queued'").run();
    db.prepare("UPDATE tenders SET doc_state = 'downloaded' WHERE doc_state = 'not_checked'").run();
  });

  it('queues an open not-checked tender once, and leaves passed, closed and held tenders alone', () => {
    const open = `${PREFIX}open`;
    insertTender(open);
    insertTender(`${PREFIX}passed`, { status: 'Passed' });
    insertTender(`${PREFIX}closed`, { closing: '2020-01-01T00:00:00.000Z' });
    insertTender(`${PREFIX}held`, { ingestion: 'awaiting_scope' });

    expect(queueNotCheckedTenders()).toBe(1);
    expect(getJobsForTender(open)).toHaveLength(1);
    const state = () => db.prepare('SELECT doc_state FROM tenders WHERE id = ?').get(open) as { doc_state: string };
    expect(state().doc_state).toBe('fetching');
    for (const other of ['passed', 'closed', 'held']) {
      expect(getJobsForTender(`${PREFIX}${other}`)).toHaveLength(0);
    }

    // Already queued: not queued again while it is on its way, nor after the fetch ends still not checked.
    expect(queueNotCheckedTenders()).toBe(0);
    completeJob(getJobsForTender(open)[0].id);
    refreshTenderDocFetchStatus(open);
    expect(state().doc_state).toBe('not_checked');
    expect(queueNotCheckedTenders()).toBe(0);
    expect(getJobsForTender(open)).toHaveLength(1);
  });

  it('queues the tender again after its state left not-checked and came back', () => {
    const id = `${PREFIX}again`;
    insertTender(id);
    expect(queueNotCheckedTenders()).toBe(1);
    completeJob(getJobsForTender(id)[0].id);
    db.prepare("UPDATE tenders SET doc_state = 'downloaded' WHERE id = ?").run(id);
    expect(queueNotCheckedTenders()).toBe(0);
    db.prepare("UPDATE tenders SET doc_state = 'not_checked' WHERE id = ?").run(id);
    db.prepare('DELETE FROM document_ingest_jobs WHERE tender_id = ?').run(id);
    expect(queueNotCheckedTenders()).toBe(1);
  });
});
