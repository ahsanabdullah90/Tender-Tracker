import http from 'http';
import type { AddressInfo } from 'net';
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

  describe('4.3: desktop toast alerts', () => {
    beforeEach(() => {
      db.prepare("DELETE FROM app_settings WHERE key IN ('toast_alerts_enabled', 'toast_min_match_score')").run();
      db.prepare('DELETE FROM corrigendum_logs').run();
      db.prepare('DELETE FROM tenders').run();
    });

    const insertTender = (id: string, fields: Record<string, unknown>) => {
      db.prepare(
        `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url,
           match_score, pipeline_status, closing_date, viewed)
         VALUES (@id, @id, 'epms_ppra', 'Federal PPRA', @title, 'Ministry', 'https://example.com/t',
           @match_score, @pipeline_status, @closing_date, @viewed)`
      ).run({
        id,
        title: `Tender ${id}`,
        match_score: 50,
        pipeline_status: 'New Opportunity',
        closing_date: null,
        viewed: 0,
        ...fields
      });
    };

    it('validates and persists toast settings', async () => {
      expect((await request(app).get('/api/system/toast-alerts')).body).toEqual({ enabled: true, minMatchScore: 80 });
      for (const bad of [49, 101, 80.5, '90']) {
        const res = await request(app).post('/api/system/toast-alerts').send({ minMatchScore: bad });
        expect(res.status).toBe(400);
      }
      expect((await request(app).post('/api/system/toast-alerts').send({ enabled: 'no' })).status).toBe(400);
      const ok = await request(app).post('/api/system/toast-alerts').send({ enabled: false, minMatchScore: 90 });
      expect(ok.status).toBe(200);
      expect(ok.body.settings).toEqual({ enabled: false, minMatchScore: 90 });
      expect((await request(app).get('/api/storage')).body.toast_alerts).toEqual({ enabled: false, minMatchScore: 90 });
    });

    it('adds highMatchNewCount, urgent24hCount and per-tender items to GET /api/scan/status', async () => {
      const in12h = new Date(Date.now() + 12 * 3600_000).toISOString();
      const in72h = new Date(Date.now() + 72 * 3600_000).toISOString();
      insertTender('hi-1', { match_score: 92 });
      insertTender('hi-2', { match_score: 80 });
      insertTender('lo-1', { match_score: 79 });
      insertTender('seen-1', { match_score: 95, viewed: 1 });
      insertTender('urgent-1', { pipeline_status: 'Preparing Bid', closing_date: in12h });
      insertTender('later-1', { pipeline_status: 'Preparing Bid', closing_date: in72h });
      insertTender('won-1', { pipeline_status: 'Won', closing_date: in12h });

      const res = await request(app).get('/api/scan/status');
      expect(res.status).toBe(200);
      const alerts = res.body.alerts;
      expect(alerts.enabled).toBe(true);
      expect(alerts.minMatchScore).toBe(80);
      expect(alerts.highMatchNewCount).toBe(2);
      expect(alerts.highMatch.map((h: { id: string }) => h.id)).toEqual(['hi-1', 'hi-2']);
      expect(alerts.urgent24hCount).toBe(1);
      expect(alerts.urgent24h[0].id).toBe('urgent-1');
      expect(alerts.unacknowledgedCorrigendaCount).toBe(0);

      await request(app).post('/api/system/toast-alerts').send({ minMatchScore: 90 });
      expect((await request(app).get('/api/scan/status')).body.alerts.highMatchNewCount).toBe(1);
    });

    it('includes the alert summary in the scan_progress SSE payload', async () => {
      insertTender('hi-sse', { match_score: 99 });
      const server = app.listen(0);
      try {
        const port = (server.address() as AddressInfo).port;
        const firstEvent = await new Promise<string>((resolve, reject) => {
          const req = http.get(
            { host: '127.0.0.1', port, path: '/api/scan/progress', headers: { Host: `localhost:${port}` } },
            res => {
              let buf = '';
              res.setEncoding('utf8');
              res.on('data', chunk => {
                buf += chunk;
                const end = buf.indexOf('\n\n');
                if (end >= 0) {
                  resolve(buf.slice(0, end));
                  req.destroy();
                }
              });
            }
          );
          req.on('error', err => {
            if ((err as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(err);
          });
        });
        const payload = JSON.parse(firstEvent.replace(/^data: /, ''));
        expect(payload.type).toBe('scan_progress');
        expect(payload.status.alerts.highMatchNewCount).toBe(1);
        expect(payload.status.alerts.highMatch[0]).toEqual({ id: 'hi-sse', title: 'Tender hi-sse', matchScore: 99 });
      } finally {
        await new Promise(r => server.close(r));
      }
    });
  });
});
