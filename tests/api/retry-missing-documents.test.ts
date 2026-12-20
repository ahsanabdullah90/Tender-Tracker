import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { db, enqueueDocumentJobs, getJobsForTender, initDatabase } from '../../src/server/db/index.js';
import { createRuntimeContext } from '../../src/server/runtime/context.js';

const PREFIX = 'retry-miss-';

function insertTender(id: string, portalId: string, over: { docState?: string; status?: string } = {}) {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, closing_date,
       pipeline_status, ingestion_status, cached_dossiers, doc_fetch_status, attachment_urls, doc_state)
     VALUES (?, ?, ?, 'Portal', 'Road works', 'Works Dept', 'https://example.com/t', '2099-01-15T09:00:00.000Z',
       ?, 'ready', '[]', 'failed', '["https://example.com/a.pdf"]', ?)`
  ).run(id, id, portalId, over.status ?? 'New Opportunity', over.docState ?? 'failed');
}

function failAllJobs(tenderId: string) {
  enqueueDocumentJobs(tenderId, [{ url: 'https://example.com/a.pdf' }]);
  db.prepare("UPDATE document_ingest_jobs SET status = 'failed', attempts = 3 WHERE tender_id = ?").run(tenderId);
}

describe('POST /api/tenders/retry-missing-documents (DR-4)', () => {
  const app = createApp(createRuntimeContext());
  let portalId = '';
  let otherPortalId = '';

  beforeEach(() => {
    initDatabase();
    const ids = (
      db.prepare('SELECT portal_id FROM portal_health ORDER BY portal_id LIMIT 2').all() as { portal_id: string }[]
    ).map(r => r.portal_id);
    [portalId, otherPortalId] = ids;
    db.prepare('DELETE FROM document_ingest_jobs').run();
    db.prepare('DELETE FROM tenders WHERE id LIKE ?').run(`${PREFIX}%`);
  });

  it('puts the failed documents of one portal back in the queue and leaves everything else alone', async () => {
    insertTender(`${PREFIX}failed`, portalId);
    insertTender(`${PREFIX}passed`, portalId, { status: 'Passed' });
    insertTender(`${PREFIX}ok`, portalId, { docState: 'downloaded' });
    insertTender(`${PREFIX}other`, otherPortalId);
    for (const id of ['failed', 'passed', 'ok', 'other']) failAllJobs(`${PREFIX}${id}`);

    const res = await request(app).post('/api/tenders/retry-missing-documents').send({ portalId });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, tenders: 1, requeued: 1 });

    const statusOf = (id: string) => getJobsForTender(`${PREFIX}${id}`).map(j => j.status);
    expect(statusOf('failed')).toEqual(['pending']);
    for (const id of ['passed', 'ok', 'other']) expect(statusOf(id)).toEqual(['failed']);
    const state = db.prepare('SELECT doc_state FROM tenders WHERE id = ?').get(`${PREFIX}failed`) as {
      doc_state: string;
    };
    expect(state.doc_state).toBe('fetching');
  });

  it('says there is nothing to retry when no tender of the portal has failed', async () => {
    const res = await request(app).post('/api/tenders/retry-missing-documents').send({ portalId });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ tenders: 0, requeued: 0, message: 'Nothing to retry for this portal.' });
  });

  it('rejects a missing portal id and an unknown portal', async () => {
    expect((await request(app).post('/api/tenders/retry-missing-documents').send({})).status).toBe(400);
    const res = await request(app).post('/api/tenders/retry-missing-documents').send({ portalId: 'no_such_portal' });
    expect(res.status).toBe(404);
  });
});
