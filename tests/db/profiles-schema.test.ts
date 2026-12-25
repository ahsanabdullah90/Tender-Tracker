import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import {
  LATEST_SCHEMA_VERSION,
  SCHEMA_MIGRATIONS,
  countProfiles,
  getDefaultProfileId,
  getProfileById,
  hasColumn,
  hasTable,
  listProfiles,
  runMigrations
} from '../../src/server/db/index.js';
import { DEFAULT_PROFILE_ID, DEFAULT_PROFILE_NAME } from '../../src/shared/profiles.js';

const PROFILE_ID_TABLES = [
  'domain_tracks',
  'keyword_changes',
  'triage_decisions',
  'companies',
  'tender_bid_teams',
  'tender_checklist_items',
  'tender_milestones',
  'proposal_drafts',
  'proposal_snapshots',
  'rfp_forms',
  'tender_chat_messages'
];

const open: Database.Database[] = [];
function freshDb(): Database.Database {
  const database = new Database(':memory:');
  database.pragma('foreign_keys = ON');
  open.push(database);
  runMigrations(database, SCHEMA_MIGRATIONS);
  return database;
}

afterEach(() => {
  while (open.length) open.pop()?.close();
});

describe('profiles schema (P-1a, v30)', () => {
  it('creates the three profile tables, with only the Profile 1 row and no per-tender state', () => {
    const database = freshDb();
    expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(30);
    for (const table of ['profiles', 'tender_profile_state', 'company_profiles']) {
      expect(hasTable(database, table)).toBe(true);
    }
    const profiles = listProfiles(database);
    expect(profiles).toHaveLength(1);
    expect(profiles[0]).toMatchObject({ id: DEFAULT_PROFILE_ID, name: DEFAULT_PROFILE_NAME, is_default: 1 });
    expect(profiles[0].folder_name).toBeNull();
    expect(profiles[0].fit_description).toBeNull();
    expect(getProfileById(DEFAULT_PROFILE_ID, database)?.name).toBe('Profile 1');
    expect(getProfileById('nope', database)).toBeNull();
    expect(getDefaultProfileId(database)).toBe(DEFAULT_PROFILE_ID);
    expect(countProfiles(database)).toBe(1);
    expect((database.prepare('SELECT COUNT(*) AS n FROM tender_profile_state').get() as { n: number }).n).toBe(0);
    expect((database.prepare('SELECT COUNT(*) AS n FROM company_profiles').get() as { n: number }).n).toBe(0);
  });

  it('adds a nullable profile_id to each table in R-0 section 3 and fills no row', () => {
    const database = freshDb();
    for (const table of PROFILE_ID_TABLES) {
      expect(hasColumn(database, table, 'profile_id')).toBe(true);
      const filled = database.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE profile_id IS NOT NULL`).get() as {
        n: number;
      };
      expect(filled.n).toBe(0);
    }
  });

  it('keeps the old columns and copies the state when it upgrades a v29 database', () => {
    const database = new Database(':memory:');
    database.pragma('foreign_keys = ON');
    open.push(database);
    runMigrations(
      database,
      SCHEMA_MIGRATIONS.filter(m => m.version <= 29)
    );
    database
      .prepare(
        `INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url, pipeline_status, is_bookmarked)
         VALUES ('t1', 'c1', 'Road works', 'Works Dept', 'sppra', 'SPPRA', 'https://example.com/t1', 'Watching', 1)`
      )
      .run();
    const result = runMigrations(database, SCHEMA_MIGRATIONS);
    expect(result.applied.map(a => a.version)).toEqual([30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43]);
    const row = database.prepare("SELECT pipeline_status, is_bookmarked FROM tenders WHERE id = 't1'").get();
    expect(row).toEqual({ pipeline_status: 'Watching', is_bookmarked: 1 });
    // v31 copies today's state into Profile 1 and leaves the old columns as they were.
    expect(database.prepare('SELECT stage, is_starred FROM tender_profile_state').all()).toEqual([
      { stage: 'Watching', is_starred: 1 }
    ]);
  });

  it('allows only one default profile', () => {
    const database = freshDb();
    expect(() =>
      database.prepare("INSERT INTO profiles (id, name, is_default) VALUES ('p2', 'Second', 1)").run()
    ).toThrow();
    database.prepare("INSERT INTO profiles (id, name, is_default) VALUES ('p2', 'Second', 0)").run();
    expect(countProfiles(database)).toBe(2);
    expect(getDefaultProfileId(database)).toBe(DEFAULT_PROFILE_ID);
  });

  it("deletes a tender's state rows with the tender", () => {
    const database = freshDb();
    database
      .prepare(
        `INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url)
         VALUES ('t1', 'c1', 'Road works', 'Works Dept', 'sppra', 'SPPRA', 'https://example.com/t1')`
      )
      .run();
    // A trigger gives each new tender a state row for every profile.
    expect(database.prepare('SELECT profile_id FROM tender_profile_state WHERE tender_id = ?').all('t1')).toEqual([
      { profile_id: DEFAULT_PROFILE_ID }
    ]);
    database.prepare("DELETE FROM tenders WHERE id = 't1'").run();
    expect((database.prepare('SELECT COUNT(*) AS n FROM tender_profile_state').get() as { n: number }).n).toBe(0);
  });
});
