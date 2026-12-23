import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { db, initDatabase, setAppSetting } from '../../src/server/db/index.js';
import { setTextAiFetchForTests } from '../../src/server/services/textAiState.js';
import { resetTenderFitStateForTests } from '../../src/server/services/tenderFit.js';
import { DEFAULT_FIT_PROFILE } from '../../src/shared/tenderFit.js';

const ID = 't-fitroute-1';

describe('Tender fit routes', () => {
  const app = createApp();
  const cleanup = () => {
    db.prepare('DELETE FROM tenders WHERE id = ?').run(ID);
    db.prepare('DELETE FROM triage_decisions WHERE tender_id = ?').run(ID);
    db.prepare(
      `DELETE FROM app_settings WHERE key LIKE 'ai_fit_%' OR key IN ('anthropic_api_key', 'deepseek_api_key')`
    ).run();
    setTextAiFetchForTests(null);
    resetTenderFitStateForTests();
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
    expect(first.body.ai_fit).toMatchObject({ profile: DEFAULT_FIT_PROFILE, state: 'not_connected' });
    expect(first.body.ai_fit).not.toHaveProperty('monthlyCapUsd');

    const saved = await request(app).put('/api/ai/fit').send({ profile: 'We build schools.', monthlyCapUsd: 1.5 });
    // The removed budget field is ignored, as any unknown field is.
    expect(saved.body).toMatchObject({ profile: 'We build schools.' });
    expect(saved.body).not.toHaveProperty('monthlyCapUsd');
    expect((await request(app).put('/api/ai/fit').send({ profile: '  ' })).body.profile).toBe(DEFAULT_FIT_PROFILE);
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

  it('marks open tenders for a fresh check only when an AI engine is connected', async () => {
    db.prepare('UPDATE tenders_ps SET fit_checked_at = CURRENT_TIMESTAMP WHERE id = ?').run(ID);
    const unconfigured = await request(app).post('/api/ai/fit/recheck').send({});
    expect(unconfigured.status).toBe(200);
    expect(unconfigured.body.state).toBe('not_connected');
    expect(
      (
        db.prepare('SELECT fit_checked_at FROM tenders_ps AS tenders WHERE id = ?').get(ID) as {
          fit_checked_at: string | null;
        }
      ).fit_checked_at
    ).toBeTruthy();

    setAppSetting('anthropic_api_key', 'sk-ant-recheck-test');
    setTextAiFetchForTests(
      async () =>
        new Response(JSON.stringify({ content: [{ type: 'text', text: '{"results":[]}' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
    );
    const res = await request(app).post('/api/ai/fit/recheck').send({});
    expect(res.status).toBe(200);
    expect(res.body.pending).toBeGreaterThanOrEqual(1);
    expect(db.prepare('SELECT fit_checked_at, fit_score FROM tenders_ps AS tenders WHERE id = ?').get(ID)).toEqual({
      fit_checked_at: null,
      fit_score: 20
    });
  });
});
