import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import {
  applyDuplicateDeadlineExtension,
  db,
  initDatabase,
  recordScopeCorrigendum
} from '../../src/server/db/index.js';
import { formatClosingDate } from '../../src/server/domain/dateTimeResolvers.js';
import { setAlertRefreshRunnerForTests } from '../../src/server/runtime/alertRefresh.js';

const ID = 't-alert-route-1';
const OLD_ISO = '2027-02-10T06:00:00.000Z';
const NEW_ISO = '2027-02-20T06:00:00.000Z';

describe('Alerts routes', () => {
  const app = createApp();
  const refreshed: string[] = [];

  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM tenders WHERE id = ?').run(ID);
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url,
                            pipeline_status, ingestion_status, closing_date, closing_date_formatted)
       VALUES (?, ?, 'Bridge repair', 'Works Department', 'sppra', 'SPPRA', 'https://example.com/b',
               'New Opportunity', 'ready', ?, ?)`
    ).run(ID, ID, OLD_ISO, formatClosingDate(OLD_ISO));
    refreshed.length = 0;
    setAlertRefreshRunnerForTests(async id => {
      refreshed.push(id);
    });
  });
  afterEach(() => {
    setAlertRefreshRunnerForTests(null);
    db.prepare('DELETE FROM tenders WHERE id = ?').run(ID);
  });

  const pendingFor = async () =>
    (await request(app).get(`/api/alerts?status=pending&tenderId=${ID}`).expect(200)).body as {
      alerts: { id: string; status: string; changes: { field: string }[] }[];
      pendingCount: number;
    };

  it('lists pending alerts with their proposed change and count', async () => {
    applyDuplicateDeadlineExtension(ID, NEW_ISO, formatClosingDate(NEW_ISO), formatClosingDate(OLD_ISO));
    const body = await pendingFor();
    expect(body.alerts).toHaveLength(1);
    expect(body.alerts[0].changes[0].field).toBe('closing_date');
    expect(body.pendingCount).toBeGreaterThanOrEqual(1);
    await request(app).get(`/api/alerts/${body.alerts[0].id}`).expect(200);
    await request(app).get('/api/alerts?status=bogus').expect(400);
  });

  it('accept with an edited date writes it into the tender; a second decision is refused', async () => {
    applyDuplicateDeadlineExtension(ID, NEW_ISO, formatClosingDate(NEW_ISO), formatClosingDate(OLD_ISO));
    const [alert] = (await pendingFor()).alerts;
    const res = await request(app)
      .post(`/api/alerts/${alert.id}/accept`)
      .send({ changes: [{ field: 'closing_date', value: '28 Feb 2027, 11:00 AM' }] })
      .expect(200);
    expect(res.body.alert.status).toBe('accepted');
    expect(res.body.tender.closing_date).toBe('2027-02-28T06:00:00.000Z');
    expect(res.body.refreshQueued).toBe(false);
    await request(app).post(`/api/alerts/${alert.id}/reject`).expect(409);
    const done = await request(app).get(`/api/alerts?status=done&tenderId=${ID}`).expect(200);
    expect(done.body.alerts.map((a: { id: string }) => a.id)).toContain(alert.id);
  });

  it('a bad edited date is a 400 and the alert stays pending', async () => {
    applyDuplicateDeadlineExtension(ID, NEW_ISO, formatClosingDate(NEW_ISO), formatClosingDate(OLD_ISO));
    const [alert] = (await pendingFor()).alerts;
    await request(app)
      .post(`/api/alerts/${alert.id}/accept`)
      .send({ changes: [{ field: 'closing_date', value: 'next week' }] })
      .expect(400);
    expect((await pendingFor()).alerts).toHaveLength(1);
  });

  it('reject restores the previous deadline', async () => {
    applyDuplicateDeadlineExtension(ID, NEW_ISO, formatClosingDate(NEW_ISO), formatClosingDate(OLD_ISO));
    const [alert] = (await pendingFor()).alerts;
    const res = await request(app).post(`/api/alerts/${alert.id}/reject`).expect(200);
    expect(res.body.alert.status).toBe('rejected');
    expect(res.body.tender.closing_date).toBe(OLD_ISO);
  });

  it('accepting an addendum queues the document and AI refresh', async () => {
    recordScopeCorrigendum(ID, 'Addendum 1');
    const [alert] = (await pendingFor()).alerts;
    const res = await request(app).post(`/api/alerts/${alert.id}/accept`).send({}).expect(200);
    expect(res.body.refreshQueued).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(refreshed).toEqual([ID]);
  });

  it('unknown alerts are 404', async () => {
    const statuses = await Promise.all([
      request(app).post('/api/alerts/nope/accept').send({}),
      request(app).post('/api/alerts/nope/reject'),
      request(app).get('/api/alerts/nope')
    ]);
    expect(statuses.map(r => r.status)).toEqual([404, 404, 404]);
  });
});
