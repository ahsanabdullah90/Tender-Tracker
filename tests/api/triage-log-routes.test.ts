import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../server.js';
import { db, initDatabase, listTriageDecisions } from '../../src/server/db/index.js';

const PREFIX = 't-triage-route-';

function insertTender(id: string) {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, closing_date,
       pipeline_status, ingestion_status, attachment_urls, domain_tracks, matched_keywords, match_score)
     VALUES (?, ?, 'sppra', 'SPPRA', 'Solar pumps', 'Irrigation Department', 'https://example.com/t',
       '2099-01-15T09:00:00.000Z', 'New Opportunity', 'ready', '[]', '["Solar"]', '[]', 70)`
  ).run(id, id);
}

describe('PATCH /api/tenders/:id/status triage log', () => {
  const app = createApp();
  const cleanup = () => {
    db.prepare(`DELETE FROM triage_decisions WHERE tender_id LIKE '${PREFIX}%'`).run();
    db.prepare(`DELETE FROM tenders WHERE id LIKE '${PREFIX}%'`).run();
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('logs a Track with the Inbox context', async () => {
    insertTender(`${PREFIX}1`);
    const res = await request(app)
      .patch(`/api/tenders/${PREFIX}1/status`)
      .send({ status: 'Under Review', source: 'top_picks', priority_score: 81, was_top_pick: true });
    expect(res.status).toBe(200);
    expect(listTriageDecisions({ tenderId: `${PREFIX}1` })[0]).toMatchObject({
      decision: 'track',
      source: 'top_picks',
      priority_score: 81,
      was_top_pick: true,
      match_score: 70
    });
  });

  it('still logs a plain status change and rejects a bad source', async () => {
    insertTender(`${PREFIX}2`);
    await request(app).patch(`/api/tenders/${PREFIX}2/status`).send({ status: 'Passed' }).expect(200);
    expect(listTriageDecisions({ tenderId: `${PREFIX}2` })[0]).toMatchObject({ decision: 'pass', source: 'inbox' });
    const bad = await request(app).patch(`/api/tenders/${PREFIX}2/status`).send({ status: 'Watching', source: 'nope' });
    expect(bad.status).toBe(400);
  });

  it('never fails the status change when the log cannot be written', async () => {
    insertTender(`${PREFIX}3`);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    db.exec('ALTER TABLE triage_decisions RENAME TO triage_decisions_off');
    try {
      const res = await request(app).patch(`/api/tenders/${PREFIX}3/status`).send({ status: 'Passed' });
      expect(res.status).toBe(200);
      const row = db.prepare('SELECT pipeline_status FROM tenders WHERE id = ?').get(`${PREFIX}3`) as {
        pipeline_status: string;
      };
      expect(row.pipeline_status).toBe('Passed');
    } finally {
      db.exec('ALTER TABLE triage_decisions_off RENAME TO triage_decisions');
    }
  });
});
