import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { db, getFitProfile, initDatabase, setFitProfile, setFitSuggestionRecord } from '../../src/server/db/index.js';
import { resetTenderFitStateForTests } from '../../src/server/services/tenderFit.js';

const ID = 't-fitsuggest-1';
const CREATED = '2026-12-13T10:00:00.000Z';

describe('Fit line-of-work suggestion routes', () => {
  const app = createApp();
  const cleanup = () => {
    db.prepare('DELETE FROM tenders WHERE id = ?').run(ID);
    db.prepare(`DELETE FROM app_settings WHERE key LIKE 'ai_fit_%'`).run();
    resetTenderFitStateForTests();
  };
  const pending = () =>
    setFitSuggestionRecord({
      text: 'We build schools and labs.',
      reasons: ['You wanted three lab tenders'],
      created_at: CREATED,
      based_on_decision_count: 6
    });
  const checkedAt = () =>
    (
      db.prepare('SELECT fit_checked_at FROM tenders_ps AS tenders WHERE id = ?').get(ID) as {
        fit_checked_at: string | null;
      }
    ).fit_checked_at;

  beforeEach(() => {
    initDatabase();
    cleanup();
    setFitProfile('We build schools.');
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url,
                            pipeline_status, ingestion_status, fit_score, fit_checked_at)
       VALUES (?, ?, 'Science labs', 'SED', 'sppra', 'SPPRA', 'https://example.com/1',
               'New Opportunity', 'ready', 30, CURRENT_TIMESTAMP)`
    ).run(ID, ID);
  });
  afterEach(cleanup);

  it('shows the pending suggestion and applies it only when asked, re-scoring open tenders', async () => {
    expect((await request(app).get('/api/ai/fit/suggestion')).body).toEqual({ suggestion: null });
    pending();
    const got = await request(app).get('/api/ai/fit/suggestion');
    expect(got.body.suggestion).toMatchObject({ text: 'We build schools and labs.', created_at: CREATED });
    expect(getFitProfile()).toBe('We build schools.');

    const stale = await request(app).post('/api/ai/fit/suggestion').send({ created_at: '2026-12-01T00:00:00.000Z' });
    expect(stale.status).toBe(404);
    expect(getFitProfile()).toBe('We build schools.');
    expect(checkedAt()).toBeTruthy();

    const used = await request(app).post('/api/ai/fit/suggestion').send({ created_at: CREATED });
    expect(used.status).toBe(200);
    expect(used.body.profile).toBe('We build schools and labs.');
    expect(checkedAt()).toBeNull();
    expect((await request(app).get('/api/ai/fit/suggestion')).body.suggestion).toBeNull();
    expect((await request(app).post('/api/ai/fit/suggestion').send({})).status).toBe(400);
  });

  it('dismisses it without changing the text', async () => {
    pending();
    const res = await request(app).post('/api/ai/fit/suggestion/dismiss').send({ created_at: CREATED });
    expect(res.body).toEqual({ suggestion: null });
    expect(getFitProfile()).toBe('We build schools.');
    expect(checkedAt()).toBeTruthy();
  });

  it('drops it when the operator saves a different text', async () => {
    pending();
    await request(app).put('/api/ai/fit').send({ profile: 'We build schools.' });
    expect((await request(app).get('/api/ai/fit/suggestion')).body.suggestion).not.toBeNull();
    await request(app).put('/api/ai/fit').send({ profile: 'We build roads.' });
    expect((await request(app).get('/api/ai/fit/suggestion')).body.suggestion).toBeNull();
  });
});
