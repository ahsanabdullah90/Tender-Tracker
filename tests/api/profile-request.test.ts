import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { db, initDatabase } from '../../src/server/db/index.js';
import { upsertProfileState } from '../../src/server/db/repositories/profileStateRepo.js';

/** P-2a: every request runs for the profile named in `X-Profile-Id`; with two profiles a missing one is refused (PR-6). */
const ID = 't-profile-request-1';
const P2 = 'profile-2-request';

function listOf(body: unknown): { id: string; pipeline_status: string }[] {
  const b = body as { tenders?: unknown[] } | unknown[];
  return (Array.isArray(b) ? b : (b.tenders ?? [])) as { id: string; pipeline_status: string }[];
}

describe('the profile of a request (P-2a)', () => {
  const app = createApp();
  beforeAll(() => {
    initDatabase();
  });
  beforeEach(() => {
    db.prepare('DELETE FROM tenders WHERE id = ?').run(ID);
    db.prepare('DELETE FROM profiles WHERE id = ?').run(P2);
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, closing_date,
         pipeline_status, ingestion_status, attachment_urls, domain_tracks, matched_keywords, match_score)
       VALUES (?, ?, 'sppra', 'SPPRA', 'Solar pumps', 'Irrigation', 'https://example.com/pr', '2099-01-15T09:00:00.000Z',
         'New Opportunity', 'ready', '[]', '["Solar"]', '["solar"]', 70)`
    ).run(ID, ID);
  });
  afterAll(() => {
    db.prepare('DELETE FROM tenders WHERE id = ?').run(ID);
    db.prepare('DELETE FROM profiles WHERE id = ?').run(P2);
  });

  it('with one profile a request with no header works as before', async () => {
    const res = await request(app).get('/api/tenders');
    expect(res.status).toBe(200);
    expect(listOf(res.body).find(t => t.id === ID)?.pipeline_status).toBe('New Opportunity');
  });

  it('an unknown profile is refused', async () => {
    const res = await request(app).get('/api/tenders').set('X-Profile-Id', 'no-such-profile');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('PROFILE_UNKNOWN');
  });

  it('with two profiles a request with no profile is refused, and each header sees its own state', async () => {
    db.prepare("INSERT INTO profiles (id, name, is_default) VALUES (?, 'Second', 0)").run(P2);
    upsertProfileState(ID, P2, { stage: 'Passed' });

    const missing = await request(app).get('/api/tenders');
    expect(missing.status).toBe(400);
    expect(missing.body.code).toBe('PROFILE_REQUIRED');

    const first = await request(app).get('/api/tenders').set('X-Profile-Id', 'profile-1');
    expect(listOf(first.body).find(t => t.id === ID)?.pipeline_status).toBe('New Opportunity');
    const second = await request(app).get('/api/tenders').set('X-Profile-Id', P2);
    expect(second.status).toBe(200);
    expect(listOf(second.body).find(t => t.id === ID)?.pipeline_status).toBe('Passed');
  });

  it('shared routes need no profile even with two profiles', async () => {
    db.prepare("INSERT INTO profiles (id, name, is_default) VALUES (?, 'Second', 0)").run(P2);
    const res = await request(app).get('/api/scan/status');
    expect(res.status).toBe(200);
  });
});
