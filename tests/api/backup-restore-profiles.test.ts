import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { BACKUPS_DIR, DATA_DIR, db, initDatabase } from '../../src/server/db/index.js';
import { runMigrations } from '../../src/server/db/migrations.js';
import { registerProfileFunctions, runWithProfile } from '../../src/server/db/profileContext.js';
import { LATEST_SCHEMA_VERSION, SCHEMA_MIGRATIONS } from '../../src/server/db/schema.js';
import { upsertProfileState } from '../../src/server/db/repositories/profileStateRepo.js';
import { createZipArchive } from '../../src/server/domain/zipArchive.js';
import { DEFAULT_PROFILE_ID } from '../../src/shared/profiles.js';

/** P-5: a restore brings back every profile with its state, companies and settings; an old (pre-Profiles) backup lands as Profile 1. */
const P2 = 'profile-2-p5';
const T1 = 't-p5-a';
const T2 = 't-p5-b';

const insertTender = (id: string, title: string) =>
  db
    .prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, pipeline_status, ingestion_status)
       VALUES (?, ?, 'sppra', 'SPPRA', ?, 'Works Dept', 'https://example.com/p5', 'New Opportunity', 'ready')`
    )
    .run(id, id, title);

const cleanup = () => {
  db.prepare("DELETE FROM tenders WHERE id LIKE 't-p5-%'").run();
  db.prepare('DELETE FROM profiles WHERE id = ?').run(P2);
  db.prepare("DELETE FROM companies WHERE id LIKE 'p5-%'").run();
  db.prepare("DELETE FROM domain_tracks WHERE id LIKE 'p5-%'").run();
  db.prepare("DELETE FROM app_settings WHERE key LIKE '%:profile-2-p5'").run();
};

describe('backup and restore with profiles (P-5)', () => {
  const app = createApp();

  beforeEach(() => {
    if (DATA_DIR === path.resolve(__dirname, '..', '..', 'data')) throw new Error('refusing to run on live data');
    initDatabase();
    cleanup();
    fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  });
  afterEach(cleanup);

  it('a two-profile backup restores both profiles with their state, companies, groups and settings', async () => {
    insertTender(T1, 'Solar pumps');
    insertTender(T2, 'Road works');
    db.prepare("INSERT INTO profiles (id, name, is_default) VALUES (?, 'Roads', 0)").run(P2);
    upsertProfileState(T1, P2, { stage: 'Under Review', is_starred: 1, notes: 'call the buyer' });
    runWithProfile(DEFAULT_PROFILE_ID, () =>
      db.prepare("UPDATE tenders_ps SET status_notes = 'p1 note' WHERE id = ?").run(T1)
    );
    db.prepare(
      "INSERT INTO app_settings (key, value) VALUES ('ai_fit_profile:profile-2-p5', 'Roads and bridges only')"
    ).run();
    db.prepare(
      "INSERT INTO companies (id, legal_name, short_name, firm_role, profile_id) VALUES ('p5-own', 'Roads Co', 'Roads', 'own_primary', ?)"
    ).run(P2);
    db.prepare(
      "INSERT INTO companies (id, legal_name, short_name, firm_role) VALUES ('p5-jv', 'Partner Co', 'Partner', 'jv_partner')"
    ).run();
    db.prepare("INSERT INTO company_profiles (company_id, profile_id) VALUES ('p5-jv', ?)").run(P2);
    db.prepare(
      "INSERT INTO domain_tracks (id, name, positive_keywords, negative_keywords, is_active, profile_id) VALUES ('p5-track', 'P5 Roads', '[\"road\"]', '[]', 1, ?)"
    ).run(P2);

    const backup = await request(app).post('/api/backups');
    expect(backup.status).toBe(200);

    // Everything profile-related changes or goes after the backup.
    db.prepare('DELETE FROM profiles WHERE id = ?').run(P2);
    db.prepare("DELETE FROM companies WHERE id = 'p5-own'").run();
    db.prepare("DELETE FROM domain_tracks WHERE id = 'p5-track'").run();
    db.prepare("DELETE FROM app_settings WHERE key = 'ai_fit_profile:profile-2-p5'").run();
    runWithProfile(DEFAULT_PROFILE_ID, () =>
      db.prepare("UPDATE tenders_ps SET status_notes = 'changed' WHERE id = ?").run(T1)
    );

    const res = await request(app).post(`/api/backups/${encodeURIComponent(backup.body.bundle_name)}/restore`);
    expect(res.status).toBe(200);

    expect(db.prepare('SELECT id, is_default FROM profiles ORDER BY is_default DESC, id').all()).toEqual([
      { id: DEFAULT_PROFILE_ID, is_default: 1 },
      { id: P2, is_default: 0 }
    ]);
    expect(
      db
        .prepare(
          'SELECT profile_id, stage, is_starred, notes FROM tender_profile_state WHERE tender_id = ? ORDER BY profile_id'
        )
        .all(T1)
    ).toEqual([
      { profile_id: DEFAULT_PROFILE_ID, stage: 'New Opportunity', is_starred: 0, notes: 'p1 note' },
      { profile_id: P2, stage: 'Under Review', is_starred: 1, notes: 'call the buyer' }
    ]);
    expect(db.prepare("SELECT value FROM app_settings WHERE key = 'ai_fit_profile:profile-2-p5'").get()).toEqual({
      value: 'Roads and bridges only'
    });
    expect(db.prepare("SELECT profile_id FROM companies WHERE id = 'p5-own'").get()).toEqual({ profile_id: P2 });
    expect(db.prepare("SELECT profile_id FROM company_profiles WHERE company_id = 'p5-jv'").get()).toEqual({
      profile_id: P2
    });
    expect(db.prepare("SELECT profile_id FROM domain_tracks WHERE id = 'p5-track'").get()).toEqual({ profile_id: P2 });
    // The profile views still work for each profile after the restore.
    const stageFor = (profile: string) =>
      runWithProfile(
        profile,
        () => (db.prepare('SELECT pipeline_status AS s FROM tenders_ps WHERE id = ?').get(T1) as { s: string }).s
      );
    expect([stageFor(DEFAULT_PROFILE_ID), stageFor(P2)]).toEqual(['New Opportunity', 'Under Review']);
  });

  it('a backup from before Profiles (v30) still restores, migrates and lands as Profile 1', async () => {
    // Build a v30 database file the way the app had it before Profiles, and put it in a hand-made safety zip.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-p5-v30-'));
    const v30Path = path.join(tmp, 'old-v30.db');
    const old = new Database(v30Path);
    old.pragma('foreign_keys = ON');
    registerProfileFunctions(old);
    runMigrations(
      old,
      SCHEMA_MIGRATIONS.filter(m => m.version <= 30)
    );
    const ins = old.prepare(
      `INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url, pipeline_status, is_bookmarked, status_notes, viewed)
       VALUES (?, ?, 'Old tender', 'Works Dept', 'sppra', 'SPPRA', 'https://example.com/old', ?, ?, ?, 1)`
    );
    ins.run('t-p5-old1', 't-p5-old1', 'Under Review', 1, 'kept note');
    ins.run('t-p5-old2', 't-p5-old2', 'Passed', 0, '');
    old.prepare("INSERT INTO app_settings (key, value) VALUES ('ai_fit_profile', 'We build solar farms.')").run();
    expect(old.pragma('user_version', { simple: true })).toBe(30);
    old.close();
    const bundleName = 'old_v30_bundle.zip';
    createZipArchive(
      [{ archivePath: 'old-v30.db', data: fs.readFileSync(v30Path) }],
      path.resolve(BACKUPS_DIR, bundleName)
    );
    fs.rmSync(tmp, { recursive: true, force: true });

    const res = await request(app).post(`/api/backups/${bundleName}/restore`);
    expect(res.status).toBe(200);

    expect(db.pragma('user_version', { simple: true })).toBe(LATEST_SCHEMA_VERSION);
    expect(db.prepare('SELECT id, is_default FROM profiles').all()).toEqual([
      { id: DEFAULT_PROFILE_ID, is_default: 1 }
    ]);
    expect(
      db
        .prepare(
          "SELECT tender_id, profile_id, stage, is_starred, notes FROM tender_profile_state WHERE tender_id LIKE 't-p5-old%' ORDER BY tender_id"
        )
        .all()
    ).toEqual([
      {
        tender_id: 't-p5-old1',
        profile_id: DEFAULT_PROFILE_ID,
        stage: 'Under Review',
        is_starred: 1,
        notes: 'kept note'
      },
      { tender_id: 't-p5-old2', profile_id: DEFAULT_PROFILE_ID, stage: 'Passed', is_starred: 0, notes: '' }
    ]);
    expect(
      db.prepare(`SELECT value FROM app_settings WHERE key = 'ai_fit_profile:${DEFAULT_PROFILE_ID}'`).get()
    ).toEqual({ value: 'We build solar farms.' });
    fs.rmSync(path.resolve(BACKUPS_DIR, bundleName), { force: true });
    db.prepare("DELETE FROM tenders WHERE id LIKE 't-p5-%'").run();
  });
});
