import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { db, initDatabase } from '../../src/server/db/index.js';

describe('AI keyword suggestion routes', () => {
  const app = createApp();

  beforeEach(() => {
    initDatabase();
    db.prepare("DELETE FROM app_settings WHERE key LIKE 'ai_keyword%' OR key = 'gemini_api_key'").run();
  });

  it('validates POST /api/tracks/suggest across all modes', async () => {
    expect((await request(app).post('/api/tracks/suggest').send({ mode: 'other', name: 'Solar' })).status).toBe(400);
    expect((await request(app).post('/api/tracks/suggest').send({ mode: 'words', name: '  ' })).status).toBe(400);
    expect((await request(app).post('/api/tracks/suggest').send({ mode: 'missed', name: '  ' })).status).toBe(400);
    expect((await request(app).post('/api/tracks/suggest').send({ mode: 'starter', description: 'hi' })).status).toBe(
      400
    );
    expect(
      (await request(app).post('/api/tracks/suggest').send({ mode: 'words', name: 'Solar', positive_keywords: 'pv' }))
        .status
    ).toBe(400);
  });

  it('answers 200 with status no_key when no Gemini key is saved (no AI call)', async () => {
    const res = await request(app)
      .post('/api/tracks/suggest')
      .send({ mode: 'words', name: 'Solar', positive_keywords: ['solar'], negative_keywords: [] });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, status: 'no_key', suggestions: [], cached: false });

    const starterRes = await request(app)
      .post('/api/tracks/suggest')
      .send({ mode: 'starter', description: 'Solar power and battery storage for schools' });
    expect(starterRes.status).toBe(200);
    expect(starterRes.body).toMatchObject({ success: true, status: 'no_key', suggestions: [], cached: false });
  });

  it('reads and saves the keyword-suggestion switch and daily cap with the ingest budgets', async () => {
    expect((await request(app).get('/api/system/ingest-budgets')).body).toMatchObject({
      keywordAssistEnabled: true,
      keywordCallsPerDay: 30,
      dailyKeywordUsed: 0
    });
    const saved = await request(app)
      .post('/api/system/ingest-budgets')
      .send({ keywordAssistEnabled: false, keywordCallsPerDay: 10 });
    expect(saved.status).toBe(200);
    expect(saved.body.budgets).toMatchObject({ keywordAssistEnabled: false, keywordCallsPerDay: 10 });
    expect((await request(app).get('/api/storage')).body.ingest_budgets).toMatchObject({
      keywordAssistEnabled: false,
      keywordCallsPerDay: 10
    });
    expect((await request(app).post('/api/system/ingest-budgets').send({ keywordCallsPerDay: 501 })).status).toBe(400);
    expect((await request(app).post('/api/system/ingest-budgets').send({ keywordAssistEnabled: 'yes' })).status).toBe(
      400
    );

    const off = await request(app).post('/api/tracks/suggest').send({ mode: 'words', name: 'Solar' });
    expect(off.body.status).toBe('disabled');
  });
});
