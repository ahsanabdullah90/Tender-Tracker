import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { db, initDatabase } from '../../src/server/db/index.js';
import { recordFilteredTender } from '../../src/server/db/repositories/filteredTendersRepo.js';

const PREFIX = 't-froute-';

describe('Filtered out routes', () => {
  const app = createApp();
  const cleanup = () => {
    db.prepare(`DELETE FROM tenders WHERE id LIKE '${PREFIX}%'`).run();
    db.prepare('DELETE FROM filtered_tenders').run();
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
    recordFilteredTender({
      id: `${PREFIX}1`,
      title: 'Solarization of government schools',
      organization: 'Education Works Division',
      portal_id: 'sppra',
      portal_name: 'SPPRA',
      direct_url: 'https://example.com/1',
      closing_date: '2099-01-15T09:00:00.000Z',
      reason: 'ignore_word',
      reason_detail: '"solarization" matched Solar, but the ignore word "school" stopped it',
      had_wanted_word: true
    });
    recordFilteredTender({
      id: `${PREFIX}2`,
      title: 'Purchase of medicines',
      organization: 'Health Department',
      portal_id: 'punjab_eproc',
      portal_name: 'Punjab e-Procurement',
      reason: 'no_keyword'
    });
  });
  afterEach(cleanup);

  it('GET /api/tenders/filtered lists, searches and filters without exposing storage columns', async () => {
    const res = await request(app).get('/api/tenders/filtered');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    expect(res.body.summary).toMatchObject({ total: 2, hadWantedWord: 1 });
    expect(res.body.items[0]).toMatchObject({ id: `${PREFIX}1`, reason: 'ignore_word', had_wanted_word: 1 });
    expect(res.body.items[0]).not.toHaveProperty('attachment_urls');
    expect(res.body.items[0]).not.toHaveProperty('canonical_id');

    expect((await request(app).get('/api/tenders/filtered?search=medicines')).body.total).toBe(1);
    expect((await request(app).get('/api/tenders/filtered?portal=sppra')).body.total).toBe(1);
    expect((await request(app).get('/api/tenders/filtered?wantedOnly=true')).body.total).toBe(1);
    expect((await request(app).get('/api/tenders/filtered?limit=1&offset=1')).body.items).toHaveLength(1);
    expect((await request(app).get('/api/tenders/filtered?reason=nonsense')).status).toBe(400);

    // The Inbox button reads its counts from the KPI payload, not from a request of its own.
    expect((await request(app).get('/api/kpis')).body.filteredOut).toMatchObject({
      total: 2,
      hadWantedWord: 1,
      worthALook: 0
    });
  });

  it('POST /api/tenders/filtered/restore brings a listing back into the Inbox', async () => {
    const res = await request(app)
      .post('/api/tenders/filtered/restore')
      .send({ ids: [`${PREFIX}1`, 'not-on-the-list'] });
    expect(res.status).toBe(200);
    expect(res.body.restored).toHaveLength(1);
    expect(res.body.restored[0]).toMatchObject({
      id: `${PREFIX}1`,
      title: 'Solarization of government schools',
      pipeline_status: 'New Opportunity',
      ingestion_status: 'ready'
    });

    const inbox = await request(app).get('/api/tenders');
    expect(inbox.body.some((t: { id: string }) => t.id === `${PREFIX}1`)).toBe(true);
    expect((await request(app).get('/api/tenders/filtered')).body.total).toBe(1);
    expect((await request(app).post('/api/tenders/filtered/restore').send({ ids: 'x' })).status).toBe(400);
  });
});
