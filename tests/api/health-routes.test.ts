import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { initDatabase, setAiConnection, setAppSetting } from '../../src/server/db/index.js';

describe('UP-2: /api/health', () => {
  beforeAll(() => initDatabase());

  it('GET /report lists every part and says a key is saved without returning it', async () => {
    const key = 'sk-test-health-0123456789';
    setAiConnection('deepseek', { apiKey: key });
    const res = await request(createApp()).get('/api/health/report');
    expect(res.status).toBe(200);
    expect(res.body.sections.map((s: { id: string }) => s.id)).toEqual([
      'portals',
      'documents',
      'ai',
      'backup',
      'sync',
      'disk',
      'database',
      'stops',
      'clients',
      'restore'
    ]);
    expect(res.body.aiConnections.find((c: { id: string }) => c.id === 'deepseek')).toEqual({
      id: 'deepseek',
      name: 'DeepSeek',
      hasKey: true
    });
    expect(res.text).not.toContain(key);
    expect(res.text).not.toContain(key.slice(-4));
    expect(res.body.sections.find((s: { id: string }) => s.id === 'disk').line).toMatch(/GB free of/);
  });

  it('POST /notice/claim succeeds once a day', async () => {
    setAppSetting('health_notice_day', null);
    const app = createApp();
    expect((await request(app).post('/api/health/notice/claim')).body).toEqual({ claimed: true });
    expect((await request(app).post('/api/health/notice/claim')).body).toEqual({ claimed: false });
  });

  it('GET /api/scan/status carries the notice slot, empty right after start-up', async () => {
    const res = await request(createApp()).get('/api/scan/status');
    expect(res.status).toBe(200);
    expect(res.body.alerts).toHaveProperty('health', null);
  });
});
