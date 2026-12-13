import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { initDatabase } from '../../src/server/db/index.js';

describe('GET /api/fit/scorecard', () => {
  it('returns the three scorecard figures', async () => {
    initDatabase();
    const res = await request(createApp()).get('/api/fit/scorecard');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      tracked: { keywords: expect.any(Number), aiOnly: expect.any(Number), manual: expect.any(Number) },
      inbox: { passed: expect.any(Number), tracked: expect.any(Number) },
      newPerDay: expect.any(Number)
    });
  });
});
