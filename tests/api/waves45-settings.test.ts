import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { db, initDatabase } from '../../src/server/db/index.js';

describe('Upgrade Waves 4 & 5 settings routes', () => {
  const app = createApp();

  beforeEach(() => {
    initDatabase();
    db.prepare("DELETE FROM app_settings WHERE key IN ('usd_to_pkr_rate')").run();
  });

  it('4.2: reads, updates, validates and resets the USD→PKR rate, and exposes it in /api/storage and /api/kpis', async () => {
    expect((await request(app).get('/api/system/fx-rate')).body).toEqual({ usdToPkrRate: 278 });

    const saved = await request(app).post('/api/system/fx-rate').send({ usdToPkrRate: 281.5 });
    expect(saved.status).toBe(200);
    expect(saved.body.usdToPkrRate).toBe(281.5);
    expect((await request(app).get('/api/storage')).body.usd_to_pkr_rate).toBe(281.5);
    expect((await request(app).get('/api/kpis')).body.usdToPkrRate).toBe(281.5);

    expect((await request(app).post('/api/system/fx-rate').send({ usdToPkrRate: 0 })).status).toBe(400);
    expect((await request(app).post('/api/system/fx-rate').send({ usdToPkrRate: 'abc' })).status).toBe(400);
    expect((await request(app).post('/api/system/fx-rate').send({ usdToPkrRate: 20000 })).status).toBe(400);

    const reset = await request(app).post('/api/system/fx-rate').send({ usdToPkrRate: null });
    expect(reset.body.usdToPkrRate).toBe(278);
  });
});
