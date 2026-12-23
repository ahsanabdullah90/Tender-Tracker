import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { db, initDatabase } from '../../src/server/db/index.js';
import { upsertProfileState } from '../../src/server/db/repositories/profileStateRepo.js';
import { createRuntimeContext } from '../../src/server/runtime/context.js';

/** P-5: a OneDrive Push and Pull carry the profile tables and per-profile settings; this PC's own keys stay local. */
const P2 = 'profile-2-p5s';
const T1 = 't-p5s-a';

const setting = (key: string) =>
  (db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null;

describe('OneDrive sync with profiles (P-5)', () => {
  let oneDriveTmp: string;
  let origOneDrive: string | undefined;

  beforeEach(() => {
    initDatabase();
    db.prepare("DELETE FROM tenders WHERE id LIKE 't-p5s-%'").run();
    db.prepare('DELETE FROM profiles WHERE id = ?').run(P2);
    db.prepare("DELETE FROM app_settings WHERE key = 'sync_dir' OR key LIKE '%:profile-2-p5s'").run();
    origOneDrive = process.env.OneDrive;
    oneDriveTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-sync-p5-'));
    fs.mkdirSync(path.join(oneDriveTmp, 'DNK Work'), { recursive: true });
    process.env.OneDrive = oneDriveTmp;
  });

  afterEach(() => {
    db.prepare("DELETE FROM tenders WHERE id LIKE 't-p5s-%'").run();
    db.prepare('DELETE FROM profiles WHERE id = ?').run(P2);
    db.prepare("DELETE FROM app_settings WHERE key IN ('bid_folders_root') OR key LIKE '%:profile-2-p5s'").run();
    if (origOneDrive === undefined) delete process.env.OneDrive;
    else process.env.OneDrive = origOneDrive;
    fs.rmSync(oneDriveTmp, { recursive: true, force: true });
  });

  it('Push and Pull carry the profiles and their state and settings, while this PC keeps its own folder keys', async () => {
    const app = createApp(createRuntimeContext());
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, pipeline_status, ingestion_status)
       VALUES (?, ?, 'sppra', 'SPPRA', 'Sync profile tender', 'FDE', 'https://example.com/p5s', 'New Opportunity', 'ready')`
    ).run(T1, T1);
    db.prepare("INSERT INTO profiles (id, name, is_default) VALUES (?, 'Roads', 0)").run(P2);
    upsertProfileState(T1, P2, { stage: 'Under Review', is_starred: 1, notes: 'profile 2 note' });
    db.prepare("INSERT INTO app_settings (key, value) VALUES ('ai_fit_profile:profile-2-p5s', 'Roads only')").run();
    db.prepare(
      "INSERT OR REPLACE INTO app_settings (key, value) VALUES ('bid_folders_root', 'D:\\Pushed\\Root')"
    ).run();

    // The other PC's per-profile folder keys: one this PC also has, one only the snapshot has.
    db.prepare(
      "INSERT INTO app_settings (key, value) VALUES ('bid_folders_root:profile-2-p5s', 'D:\\Pushed\\P2')"
    ).run();
    db.prepare("INSERT INTO app_settings (key, value) VALUES ('bid_folders_enabled:profile-2-p5s', 'true')").run();

    await request(app).post('/api/sync/onedrive/push').expect(200);

    // After the Push: Profile 2 and its work disappear locally and this PC's folder key changes.
    db.prepare('DELETE FROM profiles WHERE id = ?').run(P2);
    db.prepare("DELETE FROM app_settings WHERE key = 'ai_fit_profile:profile-2-p5s'").run();
    db.prepare("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('bid_folders_root', 'E:\\This\\Pc')").run();
    db.prepare("UPDATE app_settings SET value = 'E:\\This\\P2' WHERE key = 'bid_folders_root:profile-2-p5s'").run();
    db.prepare("DELETE FROM app_settings WHERE key = 'bid_folders_enabled:profile-2-p5s'").run();

    const pulled = await request(app).post('/api/sync/onedrive/pull').send({ force: true }).expect(200);
    expect(pulled.body.success).toBe(true);

    expect(db.prepare('SELECT id FROM profiles ORDER BY is_default DESC, id').all()).toEqual([
      { id: 'profile-1' },
      { id: P2 }
    ]);
    expect(
      db
        .prepare('SELECT stage, is_starred, notes FROM tender_profile_state WHERE tender_id = ? AND profile_id = ?')
        .get(T1, P2)
    ).toEqual({ stage: 'Under Review', is_starred: 1, notes: 'profile 2 note' });
    expect(setting('ai_fit_profile:profile-2-p5s')).toBe('Roads only'); // per-profile settings travel
    expect(setting('bid_folders_root')).toBe('E:\\This\\Pc'); // machine-local keys stay on this PC
    expect(setting('bid_folders_root:profile-2-p5s')).toBe('E:\\This\\P2'); // so do a profile's own folder keys
    expect(setting('bid_folders_enabled:profile-2-p5s')).toBeNull(); // and the other PC's switch does not arrive
  });

  it('a star or stage change in a profile counts as a local change, so Pull asks before replacing it', async () => {
    const app = createApp(createRuntimeContext());
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, pipeline_status, ingestion_status)
       VALUES (?, ?, 'sppra', 'SPPRA', 'Sync profile tender', 'FDE', 'https://example.com/p5s', 'New Opportunity', 'ready')`
    ).run(T1, T1);
    await request(app).post('/api/sync/onedrive/push').expect(200);

    // Only the profile's state row changes (this is where a star or stage is stored); `tenders` is untouched.
    db.prepare(
      "UPDATE tender_profile_state SET is_starred = 1, updated_at = '2099-01-01 00:00:00' WHERE tender_id = ?"
    ).run(T1);

    const conflict = await request(app).post('/api/sync/onedrive/pull').send({}).expect(409);
    expect(conflict.body.needsConfirmation).toBe(true);
    expect(conflict.body.confirmReason).toBe('local_changes');
  });
});
