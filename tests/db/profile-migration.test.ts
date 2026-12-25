import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../../src/server/db/migrations.js';
import { SCHEMA_MIGRATIONS } from '../../src/server/db/schema.js';
import { registerProfileFunctions } from '../../src/server/db/profileContext.js';
import { compareProfileCopy } from '../../src/server/db/profileMigrationCheck.js';
import { DEFAULT_PROFILE_ID } from '../../src/shared/profiles.js';

const open: Database.Database[] = [];
afterEach(() => {
  while (open.length) open.pop()?.close();
});

/** A database as the app had it before Profiles (v30) with tenders in every stage and the per-profile settings. */
function v30Db(): Database.Database {
  const database = new Database(':memory:');
  database.pragma('foreign_keys = ON');
  open.push(database);
  registerProfileFunctions(database);
  runMigrations(
    database,
    SCHEMA_MIGRATIONS.filter(m => m.version <= 30)
  );
  const insert = database.prepare(
    `INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url, pipeline_status,
       is_bookmarked, status_notes, viewed, passed_at, domain_tracks, matched_keywords, match_score, fit_score, fit_review)
     VALUES (?, ?, 'Road works', 'Works Dept', 'sppra', 'SPPRA', 'https://example.com/x', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  insert.run('a', 'a', 'New Opportunity', 0, '', 0, null, '["Solar"]', '["solar"]', 70, 80, 0);
  insert.run('b', 'b', 'Watching', 1, 'call buyer', 1, null, '[]', '[]', 55, null, 0);
  insert.run('c', 'c', 'Passed', 0, 'not ours', 1, '2026-12-01', '[]', '[]', 40, 12, 1);
  insert.run('d', 'd', 'Submitted', 0, '', 1, null, '["Solar"]', '[]', 90, 91, 0);
  database
    .prepare(
      `INSERT INTO triage_decisions (id, tender_id, decision, new_status, source, title, decided_at)
       VALUES ('d1', 'a', 'pass', 'Passed', 'inbox', 'Road works', '2026-12-01T00:00:00Z')`
    )
    .run();
  database
    .prepare(
      `INSERT INTO domain_tracks (id, name, positive_keywords, negative_keywords, is_active) VALUES ('tr1', 'Solar', '[]', '[]', 1)`
    )
    .run();
  const company = database.prepare(`INSERT INTO companies (id, legal_name, short_name, firm_role) VALUES (?, ?, ?, ?)`);
  company.run('own1', 'Acme Pvt Ltd', 'Acme', 'own_primary');
  company.run('jv1', 'Partner Co', 'Partner', 'jv_partner');
  const setting = database.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)');
  setting.run('ai_fit_profile', 'We build solar farms.');
  setting.run('priority_ml_enabled', 'false');
  return database;
}

describe('Profiles data migration (v31)', () => {
  it('copies every tender into Profile 1 and the per-profile settings to profile keys', () => {
    const database = v30Db();
    const result = runMigrations(database, SCHEMA_MIGRATIONS);
    expect(result.applied.map(a => a.version)).toEqual([31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43]);
    const rows = database
      .prepare(
        'SELECT tender_id, stage, is_starred, notes, viewed, fit_score, fit_review FROM tender_profile_state ORDER BY tender_id'
      )
      .all();
    expect(rows).toEqual([
      { tender_id: 'a', stage: 'New Opportunity', is_starred: 0, notes: '', viewed: 0, fit_score: 80, fit_review: 0 },
      {
        tender_id: 'b',
        stage: 'Watching',
        is_starred: 1,
        notes: 'call buyer',
        viewed: 1,
        fit_score: null,
        fit_review: 0
      },
      { tender_id: 'c', stage: 'Passed', is_starred: 0, notes: 'not ours', viewed: 1, fit_score: 12, fit_review: 1 },
      { tender_id: 'd', stage: 'Submitted', is_starred: 0, notes: '', viewed: 1, fit_score: 91, fit_review: 0 }
    ]);
    // P1B-3: profile-owned rows go to Profile 1; the JV partner stays shared and is linked to it.
    expect(database.prepare('SELECT profile_id FROM triage_decisions').all()).toEqual([
      { profile_id: DEFAULT_PROFILE_ID }
    ]);
    expect(database.prepare('SELECT profile_id FROM domain_tracks WHERE id = ?').get('tr1')).toEqual({
      profile_id: DEFAULT_PROFILE_ID
    });
    expect(database.prepare('SELECT id, profile_id FROM companies ORDER BY id').all()).toEqual([
      { id: 'jv1', profile_id: null },
      { id: 'own1', profile_id: DEFAULT_PROFILE_ID }
    ]);
    expect(database.prepare('SELECT company_id, profile_id FROM company_profiles').all()).toEqual([
      { company_id: 'jv1', profile_id: DEFAULT_PROFILE_ID }
    ]);
    const key = (k: string) =>
      (
        database.prepare('SELECT value FROM app_settings WHERE key = ?').get(`${k}:${DEFAULT_PROFILE_ID}`) as
          { value: string } | undefined
      )?.value;
    expect(key('ai_fit_profile')).toBe('We build solar farms.');
    expect(key('priority_ml_enabled')).toBe('false');
    // The old values are left where they were.
    expect(database.prepare("SELECT value FROM app_settings WHERE key = 'ai_fit_profile'").get()).toEqual({
      value: 'We build solar farms.'
    });
  });

  it('the check reports a count that does not match', () => {
    const database = v30Db();
    runMigrations(database, SCHEMA_MIGRATIONS);
    expect(compareProfileCopy(database, DEFAULT_PROFILE_ID)).toEqual([]);
    database.prepare("UPDATE tender_profile_state SET stage = 'Passed' WHERE tender_id = 'a'").run();
    const problems = compareProfileCopy(database, DEFAULT_PROFILE_ID);
    expect(problems.join(' ')).toContain('stage New Opportunity: before 1, after 0');
    expect(problems.join(' ')).toContain('stage Passed: before 1, after 2');
  });

  it('rolls the whole migration back when the check fails', () => {
    const database = v30Db();
    // A tender row the copy cannot account for: a trigger drops one state row as it is created.
    database.exec(`CREATE TRIGGER sabotage AFTER INSERT ON tender_profile_state WHEN NEW.tender_id = 'b'
      BEGIN DELETE FROM tender_profile_state WHERE tender_id = 'b'; END`);
    expect(() => runMigrations(database, SCHEMA_MIGRATIONS)).toThrow(/Profiles migration check failed/);
    expect(database.pragma('user_version', { simple: true })).toBe(30);
    expect(database.prepare('SELECT COUNT(*) AS n FROM tender_profile_state').get()).toEqual({ n: 0 });
    expect(database.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'tenders_ps'").get()).toEqual({
      n: 0
    });
  });
});
