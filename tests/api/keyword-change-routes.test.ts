import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { db, initDatabase } from '../../src/server/db/index.js';

const PREFIX = 't-kwroute-';

function insertTender(id: string, title: string) {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, closing_date,
       pipeline_status, ingestion_status, viewed, attachment_urls, domain_tracks, matched_keywords)
     VALUES (?, ?, 'punjab_eproc', 'Punjab e-Procurement', ?, 'Works Department', 'https://example.com/t',
       '2099-01-15T09:00:00.000Z', 'New Opportunity', 'ready', 0, '[]', '[]', '[]')`
  ).run(id, id, title);
}

const status = (id: string) =>
  (db.prepare('SELECT ingestion_status FROM tenders WHERE id = ?').get(id) as { ingestion_status: string } | undefined)
    ?.ingestion_status;

describe('Keyword change routes', () => {
  const app = createApp();
  const cleanup = () => {
    db.prepare(`DELETE FROM tenders WHERE id LIKE '${PREFIX}%'`).run();
    db.prepare('DELETE FROM filtered_tenders').run();
    db.prepare('DELETE FROM domain_tracks').run();
    db.prepare('DELETE FROM keyword_changes').run();
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
  });
  afterEach(cleanup);

  it('previews a change, saves it with its counts, lists it in the history and undoes it', async () => {
    const created = await request(app)
      .post('/api/tracks')
      .send({ name: 'Solar', positive_keywords: ['solar'], negative_keywords: [] });
    expect(created.body).toMatchObject({ success: true, hidden: 0, returned: 0 });
    const id: string = created.body.id;
    expect(created.body.ids).toEqual([id]);
    insertTender(`${PREFIX}med`, 'Solar system for the medical complex');

    const edit = { id, name: 'Solar', positive_keywords: ['solar'], negative_keywords: ['medical'] };
    const preview = await request(app)
      .post('/api/tracks/preview')
      .send({ changes: [{ type: 'save', track: edit }] });
    expect(preview.status).toBe(200);
    expect(preview.body.leaving).toMatchObject({ count: 1, items: [{ id: `${PREFIX}med` }] });
    expect(preview.body.returning.count).toBe(0);
    expect(status(`${PREFIX}med`)).toBe('ready');

    const saved = await request(app).post('/api/tracks').send(edit);
    expect(saved.body).toMatchObject({ success: true, id, hidden: 1, returned: 0 });
    expect(status(`${PREFIX}med`)).toBe('awaiting_scope');

    const history = await request(app).get('/api/tracks/history?limit=5');
    expect(history.body.items).toHaveLength(2);
    expect(history.body.items[0]).toMatchObject({
      id: saved.body.changeId,
      summary: 'Changed "Solar": added ignore words medical',
      hidden_count: 1,
      canUndo: true
    });

    const undone = await request(app).post(`/api/tracks/history/${saved.body.changeId}/undo`);
    expect(undone.body).toMatchObject({ success: true, returned: 1 });
    expect(status(`${PREFIX}med`)).toBe('ready');
    expect((await request(app).get('/api/tracks')).body[0].negative_keywords).toEqual([]);

    expect((await request(app).post(`/api/tracks/history/${saved.body.changeId}/undo`)).status).toBe(409);
    expect((await request(app).post('/api/tracks/history/unknown/undo')).status).toBe(404);
  });

  it('answers 409 when a save lands between an undo being accepted and its turn on the queue (A1-4)', async () => {
    const created = await request(app)
      .post('/api/tracks')
      .send({ name: 'Solar', positive_keywords: ['solar'], negative_keywords: [] });
    const id: string = created.body.id;
    const first = await request(app)
      .post('/api/tracks')
      .send({ id, name: 'Solar', positive_keywords: ['solar'], negative_keywords: ['medical'] });
    const [newer, undo] = await Promise.all([
      request(app)
        .post('/api/tracks')
        .send({ id, name: 'Solar', positive_keywords: ['solar'], negative_keywords: ['medical', 'geyser'] }),
      request(app).post(`/api/tracks/history/${first.body.changeId}/undo`)
    ]);
    expect(newer.body.success).toBe(true);
    expect(undo.status).toBe(409);
    expect((await request(app).get('/api/tracks')).body[0].negative_keywords).toEqual(['medical', 'geyser']);
  });

  it('previews and records a delete, and applies several changes as one entry', async () => {
    const solar = await request(app)
      .post('/api/tracks')
      .send({ name: 'Solar', positive_keywords: ['solar'] });
    insertTender(`${PREFIX}pump`, 'Solar pump for the canal');

    const preview = await request(app)
      .post('/api/tracks/preview')
      .send({ changes: [{ type: 'delete', id: solar.body.id }] });
    expect(preview.body.leaving.count).toBe(1);

    const applied = await request(app)
      .post('/api/tracks/apply')
      .send({
        changes: [
          { type: 'delete', id: solar.body.id },
          { type: 'save', track: { name: 'Pumps', positive_keywords: ['pump'] } }
        ]
      });
    expect(applied.body).toMatchObject({ success: true, hidden: 0 });
    expect(applied.body.ids).toHaveLength(1);
    const history = await request(app).get('/api/tracks/history');
    expect(history.body.items[0]).toMatchObject({ source: 'import', summary: '2 groups: added 1, deleted 1' });

    const removed = await request(app).delete(`/api/tracks/${applied.body.ids[0]}`);
    expect(removed.body).toMatchObject({ success: true, hidden: 1 });
    expect((await request(app).get('/api/tracks/history')).body.items[0].summary).toBe('Deleted "Pumps"');
  });

  it('rejects malformed changes and name clashes', async () => {
    await request(app)
      .post('/api/tracks')
      .send({ name: 'Solar', positive_keywords: ['solar'] });

    expect((await request(app).post('/api/tracks/preview').send({})).status).toBe(400);
    expect(
      (
        await request(app)
          .post('/api/tracks/preview')
          .send({ changes: [{ type: 'save' }] })
      ).status
    ).toBe(400);
    expect(
      (
        await request(app)
          .post('/api/tracks/apply')
          .send({ changes: [{ type: 'delete' }] })
      ).status
    ).toBe(400);
    const clash = { changes: [{ type: 'save', track: { name: 'solar', positive_keywords: ['pv'] } }] };
    expect((await request(app).post('/api/tracks/preview').send(clash)).status).toBe(409);
    const applied = await request(app).post('/api/tracks/apply').send(clash);
    expect(applied.status).toBe(409);
    expect(applied.body.error).toContain('already exists');
  });
});
