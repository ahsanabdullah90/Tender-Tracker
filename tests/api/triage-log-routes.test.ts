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

  it('appends optional pass_reason to status_notes without overwriting existing notes and logs audit entry', async () => {
    insertTender(`${PREFIX}pass-note`);
    db.prepare('UPDATE tenders_ps SET status_notes = ? WHERE id = ?').run(
      'Reviewed by bid team.',
      `${PREFIX}pass-note`
    );

    const res = await request(app)
      .patch(`/api/tenders/${PREFIX}pass-note/status`)
      .send({ status: 'Passed', pass_reason: 'Out of scope — No JV partner' });
    expect(res.status).toBe(200);
    expect(res.body.status_notes).toBe('Reviewed by bid team.\n\nPassed reason: Out of scope — No JV partner');

    const row = db
      .prepare('SELECT pipeline_status, status_notes FROM tenders_ps AS tenders WHERE id = ?')
      .get(`${PREFIX}pass-note`) as { pipeline_status: string; status_notes: string };
    expect(row.pipeline_status).toBe('Passed');
    expect(row.status_notes).toBe('Reviewed by bid team.\n\nPassed reason: Out of scope — No JV partner');

    const audit = db
      .prepare('SELECT notes FROM pipeline_audit_logs WHERE tender_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(`${PREFIX}pass-note`) as { notes: string };
    expect(audit.notes).toBe('Passed reason: Out of scope — No JV partner');
    expect(listTriageDecisions({ tenderId: `${PREFIX}pass-note` })[0].pass_reason).toBe('Out of scope — No JV partner');
  });

  it('falls back to notes as pass_reason when passing without explicit pass_reason', async () => {
    insertTender(`${PREFIX}pass-fallback`);
    const res = await request(app)
      .patch(`/api/tenders/${PREFIX}pass-fallback/status`)
      .send({ status: 'Passed', notes: '  Deadline too tight  ' });
    expect(res.status).toBe(200);
    expect(listTriageDecisions({ tenderId: `${PREFIX}pass-fallback` })[0].pass_reason).toBe('Deadline too tight');
  });

  it('never fails the status change when the log cannot be written', async () => {
    insertTender(`${PREFIX}3`);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    db.exec('ALTER TABLE triage_decisions RENAME TO triage_decisions_off');
    try {
      const res = await request(app).patch(`/api/tenders/${PREFIX}3/status`).send({ status: 'Passed' });
      expect(res.status).toBe(200);
      const row = db.prepare('SELECT pipeline_status FROM tenders_ps AS tenders WHERE id = ?').get(`${PREFIX}3`) as {
        pipeline_status: string;
      };
      expect(row.pipeline_status).toBe('Passed');
    } finally {
      db.exec('ALTER TABLE triage_decisions_off RENAME TO triage_decisions');
    }
  });

  it('GET and PUT /api/system/priority-model train from triage_decisions, toggle, and reset without deleting logs', async () => {
    const initial = await request(app).get('/api/system/priority-model');
    expect(initial.status).toBe(200);
    expect(initial.body.active).toBe(false);
    expect(initial.body.enabled).toBe(true);

    // Seed 12 triage decisions (6 track, 6 pass)
    const stmt = db.prepare(
      `INSERT INTO triage_decisions (id, tender_id, decision, previous_status, new_status, decided_at, match_score, domain_tracks, portal_id, organization)
       VALUES (?, ?, ?, 'New Opportunity', ?, ?, ?, ?, ?, ?)`
    );
    for (let i = 0; i < 6; i++) {
      stmt.run(
        `${PREFIX}ml-p-${i}`,
        `${PREFIX}ml-tp-${i}`,
        'track',
        'Preparing Bid',
        new Date(Date.now() - i * 3_600_000).toISOString(),
        90,
        '["Solar"]',
        'undp',
        'Sukkur IBA'
      );
      stmt.run(
        `${PREFIX}ml-n-${i}`,
        `${PREFIX}ml-tn-${i}`,
        'pass',
        'Passed',
        new Date(Date.now() - i * 3_600_000).toISOString(),
        45,
        '["Stationery"]',
        'punjab_eproc',
        'District Office'
      );
    }

    const trained = await request(app).get('/api/system/priority-model');
    expect(trained.status).toBe(200);
    expect(trained.body.active).toBe(true);
    expect(trained.body.totalDecisions).toBe(12);
    expect(trained.body.affinities.tracks.Solar).toBeGreaterThan(0);

    const turnedOff = await request(app).put('/api/system/priority-model').send({ enabled: false });
    expect(turnedOff.status).toBe(200);
    expect(turnedOff.body.enabled).toBe(false);
    expect(turnedOff.body.active).toBe(false);

    const reset = await request(app).put('/api/system/priority-model').send({ enabled: true, reset: true });
    expect(reset.status).toBe(200);
    expect(reset.body.totalDecisions).toBe(0);
    expect(reset.body.active).toBe(false);
    // Underlying triage_decisions history is preserved
    const count = (
      db.prepare(`SELECT COUNT(*) AS c FROM triage_decisions WHERE id LIKE '${PREFIX}ml-%'`).get() as { c: number }
    ).c;
    expect(count).toBe(12);
  });
});
