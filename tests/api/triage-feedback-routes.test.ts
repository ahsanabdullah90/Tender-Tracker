import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { db, initDatabase } from '../../src/server/db/index.js';

const PREFIX = 't-fb-route-';

function insertTender(id: string, title: string, fitScore: number | null, fitSector = 'Education') {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, closing_date,
       pipeline_status, ingestion_status, attachment_urls, domain_tracks, matched_keywords, match_score,
       fit_score, fit_reason, fit_sector, fit_work_type, fit_checked_at)
     VALUES (?, ?, 'ppra', 'PPRA', ?, 'Education Dept', 'https://example.com/t',
       '2099-01-15T09:00:00.000Z', 'New Opportunity', 'ready', '[]', '["Education"]', '[]', 70,
       ?, 'Sample fit reason', ?, 'Consultancy', CURRENT_TIMESTAMP)`
  ).run(id, id, title, fitScore, fitSector);
}

function insertDecision(id: string, tenderId: string, decision: string, decidedAt: string) {
  db.prepare(
    `INSERT INTO triage_decisions (id, tender_id, decision, previous_status, new_status, decided_at, source)
     VALUES (?, ?, ?, 'New Opportunity', 'Under Review', ?, 'inbox')`
  ).run(id, tenderId, decision, decidedAt);
}

describe('Triage feedback routes', () => {
  const app = createApp();
  const cleanup = () => {
    db.prepare(`DELETE FROM triage_decisions WHERE tender_id LIKE '${PREFIX}%'`).run();
    db.prepare(`DELETE FROM filtered_tenders WHERE id LIKE '${PREFIX}%'`).run();
    db.prepare(`DELETE FROM tenders WHERE id LIKE '${PREFIX}%'`).run();
  };

  beforeEach(() => {
    initDatabase();
    cleanup();
  });

  afterEach(() => {
    cleanup();
  });

  it('GET /api/ai/fit/disagreements summarizes disagreements and supports kind filtering', async () => {
    insertTender(`${PREFIX}1`, 'EdTech LMS Rollout', 35, 'Education');
    insertTender(`${PREFIX}2`, 'Road Widening Package', 82, 'Buildings & Civil');
    insertTender(`${PREFIX}3`, 'Teacher Training Program', 88, 'Education');

    insertDecision(`${PREFIX}d1`, `${PREFIX}1`, 'track', '2026-12-10T10:00:00.000Z');
    insertDecision(`${PREFIX}d2`, `${PREFIX}2`, 'pass', '2026-12-11T10:00:00.000Z');
    insertDecision(`${PREFIX}d3`, `${PREFIX}3`, 'track', '2026-12-12T10:00:00.000Z');

    const res = await request(app).get('/api/ai/fit/disagreements').expect(200);
    expect(res.body.totalEvaluated).toBe(3);
    expect(res.body.agreed).toBe(1);
    expect(res.body.falseNegatives).toBe(1);
    expect(res.body.falsePositives).toBe(1);
    expect(res.body.items).toHaveLength(2);

    const fnRes = await request(app).get('/api/ai/fit/disagreements?kind=false_negative').expect(200);
    expect(fnRes.body.items).toHaveLength(1);
    expect(fnRes.body.items[0].tenderId).toBe(`${PREFIX}1`);

    await request(app).get('/api/ai/fit/disagreements?kind=bogus').expect(400);
  });

  it('POST /api/tenders/filtered/restore returns recovery suggestions alongside restored tenders', async () => {
    db.prepare(
      `INSERT INTO filtered_tenders (
         id, canonical_id, portal_id, portal_name, title, organization, direct_url,
         description, reason, had_wanted_word
       ) VALUES (?, ?, 'ppra', 'PPRA', ?, 'Education Dept', 'https://example.com/f1',
         'Digital assessment system for schools', 'no_keyword', 0)`
    ).run(`${PREFIX}flt1`, `${PREFIX}flt1`, 'Digital Assessment Portal for Secondary Schools');

    const res = await request(app)
      .post('/api/tenders/filtered/restore')
      .send({ ids: [`${PREFIX}flt1`] })
      .expect(200);

    expect(res.body.success).toBe(true);
    expect(res.body.restored).toHaveLength(1);
    expect(res.body.suggestions).toHaveLength(1);
    expect(res.body.suggestions[0].candidates.length).toBeGreaterThan(0);
    expect(res.body.suggestions[0].candidates[0].kind).toBe('positive');

    const restoredId = res.body.restored[0].id as string;
    db.prepare(`DELETE FROM tenders WHERE id = ?`).run(restoredId);
  });
});
