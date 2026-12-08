import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { db, initDatabase } from '../../src/server/db/index.js';
import { DEFAULT_FIT_PROFILE } from '../../src/shared/tenderFit.js';

const ID = 't-fitroute-1';

describe('Tender fit routes', () => {
  const app = createApp();
  const cleanup = () => {
    db.prepare('DELETE FROM tenders WHERE id = ?').run(ID);
    db.prepare('DELETE FROM triage_decisions WHERE tender_id = ?').run(ID);
    db.prepare(`DELETE FROM app_settings WHERE key LIKE 'ai_fit_%'`).run();
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url,
                            pipeline_status, ingestion_status, fit_score, fit_review)
       VALUES (?, ?, 'Purchase of chairs', 'NHA', 'sppra', 'SPPRA', 'https://example.com/1',
               'New Opportunity', 'ready', 20, 1)`
    ).run(ID, ID);
  });
  afterEach(cleanup);

  it('reads and saves the line of work and budget, restoring the default for a blank text', async () => {
    const first = await request(app).get('/api/storage');
    expect(first.status).toBe(200);
    expect(first.body.ai_fit).toMatchObject({ profile: DEFAULT_FIT_PROFILE, monthlyCapUsd: 3, state: 'not_connected' });

    const saved = await request(app).put('/api/ai/fit').send({ profile: 'We build schools.', monthlyCapUsd: 1.5 });
    expect(saved.body).toMatchObject({ profile: 'We build schools.', monthlyCapUsd: 1.5 });
    expect((await request(app).put('/api/ai/fit').send({ profile: '  ' })).body.profile).toBe(DEFAULT_FIT_PROFILE);
    expect((await request(app).put('/api/ai/fit').send({ monthlyCapUsd: -1 })).status).toBe(400);
  });

  it('keeps Review tenders out of the unread count and moves one to the Inbox', async () => {
    const before = (await request(app).get('/api/kpis')).body;
    expect(before.fitCheck).toEqual({ active: false, review: 1 });
    expect((await request(app).get('/api/export/csv?scope=inbox')).text).not.toContain('Purchase of chairs');

    const res = await request(app).post(`/api/tenders/${ID}/fit-keep`).send({});
    expect(res.status).toBe(200);
    expect(res.body.tender).toMatchObject({ id: ID, fit_review: 0 });
    expect(res.body.tender.restored_at).toBeTruthy();
    expect(db.prepare('SELECT decision FROM triage_decisions WHERE tender_id = ?').all(ID)).toEqual([
      { decision: 'keep' }
    ]);

    const after = (await request(app).get('/api/kpis')).body;
    expect(after.fitCheck.review).toBe(0);
    expect(after.unreadInbox).toBe(before.unreadInbox + 1);
    expect((await request(app).post('/api/tenders/nope/fit-keep').send({})).status).toBe(404);
  });

  it('marks open tenders for a fresh check', async () => {
    db.prepare('UPDATE tenders SET fit_checked_at = CURRENT_TIMESTAMP WHERE id = ?').run(ID);
    const res = await request(app).post('/api/ai/fit/recheck').send({});
    expect(res.status).toBe(200);
    expect(res.body.pending).toBeGreaterThanOrEqual(1);
    expect(db.prepare('SELECT fit_checked_at, fit_score FROM tenders WHERE id = ?').get(ID)).toEqual({
      fit_checked_at: null,
      fit_score: 20
    });
  });
});
