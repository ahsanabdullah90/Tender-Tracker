import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import {
  db,
  initDatabase,
  listTriageDecisions,
  listTriageTrainingData,
  updateTenderStatus
} from '../../src/server/db/index.js';
import { runWithProfile } from '../../src/server/db/profileContext.js';

const P1 = 'profile-1';
const P2 = 'profile-2-outcome-api';
const ID = 't-outcome-api';

describe('EX-1b: drop reasons and bid results, per profile', () => {
  const app = createApp();
  const as = (profile: string) => ({ 'X-Profile-Id': profile });
  const move = (profile: string, body: Record<string, unknown>) =>
    request(app).patch(`/api/tenders/${ID}/status`).set(as(profile)).send(body);
  const outcome = async (profile: string) =>
    (await request(app).get(`/api/tenders/${ID}/outcome`).set(as(profile))).body;
  const decisions = (profile: string) => runWithProfile(profile, () => listTriageDecisions({ tenderId: ID }));
  const cleanup = () => {
    db.prepare('DELETE FROM triage_decisions WHERE tender_id = ?').run(ID);
    db.prepare('DELETE FROM tenders WHERE id = ?').run(ID);
    db.prepare('DELETE FROM deleted_tenders WHERE id = ?').run(ID);
    db.prepare(`DELETE FROM app_settings WHERE key LIKE '%:${P2}'`).run();
    db.prepare('DELETE FROM profiles WHERE id = ?').run(P2);
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
    db.prepare("INSERT INTO profiles (id, name, is_default) VALUES (?, 'Second', 0)").run(P2);
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, closing_date,
         pipeline_status, ingestion_status, attachment_urls, domain_tracks, matched_keywords, match_score)
       VALUES (?, ?, 'sppra', 'SPPRA', 'Made-up survey', 'Example Department', 'https://example.com/t',
         '2099-01-15T09:00:00.000Z', 'New Opportunity', 'ready', '[]', '[]', '[]', 70)`
    ).run(ID, ID);
    for (const profile of [P1, P2]) {
      db.prepare(
        `INSERT INTO tender_profile_state (tender_id, profile_id, stage) VALUES (?, ?, 'Under Review')
         ON CONFLICT(tender_id, profile_id) DO UPDATE SET stage = 'Under Review'`
      ).run(ID, profile);
    }
  });
  afterEach(cleanup);

  it('stores the reason a tracked tender was dropped, for that profile only', async () => {
    expect((await move(P1, { status: 'Passed', pass_reason: 'No partner — asked two firms' })).status).toBe(200);
    expect(decisions(P1)[0]).toMatchObject({
      decision: 'drop',
      previous_status: 'Under Review',
      pass_reason: 'No partner — asked two firms'
    });
    expect(decisions(P2)).toHaveLength(0);
    // The tender was worth tracking, so a drop never teaches the priority score.
    expect(runWithProfile(P1, () => listTriageTrainingData()).filter(d => d.tenderId === ID)).toHaveLength(0);
  });

  it('marks the drop undone when the tender goes back into the Pipeline', async () => {
    await move(P1, { status: 'Passed', pass_reason: 'Other' });
    await move(P1, { status: 'Under Review' });
    expect(decisions(P1).find(d => d.decision === 'drop')?.undone_at).toBeTruthy();
  });

  it('keeps the reason when a tracked tender is deleted', async () => {
    db.prepare('DELETE FROM tender_profile_state WHERE tender_id = ? AND profile_id = ?').run(ID, P2);
    const res = await request(app).delete(`/api/tenders/${ID}`).set(as(P1)).send({ reason: 'Too little time' });
    expect(res.status).toBe(200);
    expect(decisions(P1)[0]).toMatchObject({
      decision: 'drop',
      new_status: 'Deleted',
      pass_reason: 'Too little time'
    });
  });

  it('keeps one result per profile, with score and winner', async () => {
    for (const profile of [P1, P2]) await move(profile, { status: 'Submitted' });
    expect(await outcome(P1)).toEqual({ outcome: null, score: null, winner: null, recorded_at: null });
    await move(P1, { status: 'Lost', outcome_score: 64.5, outcome_winner: '  Example   Consultants ' });
    await move(P2, { status: 'Won', outcome_score: 81, outcome_winner: 'ignored for a win' });
    expect(await outcome(P1)).toMatchObject({ outcome: 'Lost', score: 64.5, winner: 'Example Consultants' });
    expect(await outcome(P2)).toMatchObject({ outcome: 'Won', score: 81, winner: null });
  });

  it('adds details later, hides them after Undo and clears them when the result changes', async () => {
    const put = (body: Record<string, unknown>) =>
      request(app).put(`/api/tenders/${ID}/outcome`).set(as(P1)).send(body);
    await move(P1, { status: 'Submitted' });
    expect((await put({ outcome_score: 50 })).status).toBe(400);
    // A result that came from a folder move on OneDrive has no details yet.
    runWithProfile(P1, () => updateTenderStatus(ID, 'Lost', undefined, 'Moved on OneDrive'));
    expect(await outcome(P1)).toMatchObject({ outcome: 'Lost', score: null, recorded_at: null });
    expect((await put({ outcome_score: 101 })).status).toBe(400);
    expect((await put({ outcome_score: 50, outcome_winner: 'Example Ltd' })).body).toMatchObject({
      outcome: 'Lost',
      score: 50,
      winner: 'Example Ltd'
    });
    await move(P1, { status: 'Submitted' });
    expect((await outcome(P1)).outcome).toBeNull();
    await move(P1, { status: 'Cancelled' });
    expect(await outcome(P1)).toMatchObject({ outcome: 'Cancelled', score: null, winner: null });
    expect((await request(app).get('/api/tenders/no-such/outcome').set(as(P1))).status).toBe(404);
  });
});
