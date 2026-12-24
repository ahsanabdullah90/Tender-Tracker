import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db, initDatabase } from '../../src/server/db/index.js';
import { currentProfileId } from '../../src/server/db/profileContext.js';
import { profileRequestContext } from '../../src/server/routes/profileRequest.js';

/**
 * P2A-1: with two profiles, requests the browser makes without being able to set a header (the live scan stream,
 * document files, backup and log downloads, the calendar export, proposal downloads) must not be refused.
 */
const P2 = 'profile-2-exempt';

/** A router stand-in mounted like the real one: the rule sees paths without `/api`. */
function appUnderTest() {
  const app = express();
  const api = express.Router();
  api.use(profileRequestContext());
  api.use((req, res) => {
    // A shared route runs with no profile on purpose, and with two profiles that makes the strict check throw: report null.
    let profile: string | null = null;
    try {
      profile = currentProfileId();
    } catch {
      /* shared route: no profile */
    }
    res.json({ profile, path: req.path });
  });
  app.use('/api', api);
  return app;
}

describe('requests that cannot send the profile header (P2A-1)', () => {
  const app = appUnderTest();
  beforeAll(() => {
    initDatabase();
  });
  beforeEach(() => {
    db.prepare('DELETE FROM profiles WHERE id = ?').run(P2);
    db.prepare("INSERT INTO profiles (id, name, is_default) VALUES (?, 'Second', 0)").run(P2);
  });
  afterAll(() => {
    db.prepare('DELETE FROM profiles WHERE id = ?').run(P2);
  });

  const SHARED_URLS = [
    '/api/scan/stream',
    '/api/scan/status',
    '/api/dossiers/some-tender/file.pdf',
    '/api/backups',
    '/api/backups/backup.zip/download',
    '/api/backups/safety/safety.zip/download',
    '/api/system/logs',
    '/api/system/logs/session.log',
    '/api/sync/onedrive/status',
    '/api/system/digest',
    '/api/profiles'
  ];

  it.each(SHARED_URLS)('%s needs no profile', async url => {
    const res = await request(app).get(url);
    expect(res.status).toBe(200);
  });

  const PER_PROFILE_URLS = [
    '/api/export/ics?scope=pipeline',
    '/api/proposals/drafts/d1/download?kind=docx',
    '/api/proposals/t1/snippets/file.docx'
  ];

  it.each(PER_PROFILE_URLS)('%s names its profile in the query', async url => {
    const bare = await request(app).get(url);
    expect(bare.status).toBe(400);
    expect(bare.body.code).toBe('PROFILE_REQUIRED');

    const joiner = url.includes('?') ? '&' : '?';
    const named = await request(app).get(`${url}${joiner}profile=${P2}`);
    expect(named.status).toBe(200);
    expect(named.body.profile).toBe(P2);
  });

  it('an unknown profile in the query is refused like an unknown header', async () => {
    const res = await request(app).get('/api/export/ics?profile=nope');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('PROFILE_UNKNOWN');
  });

  it('the header wins over the query', async () => {
    const res = await request(app).get('/api/export/ics?profile=profile-1').set('X-Profile-Id', P2);
    expect(res.body.profile).toBe(P2);
  });
});
