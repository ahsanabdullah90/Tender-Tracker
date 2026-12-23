import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../../src/server/db/migrations.js';
import { SCHEMA_MIGRATIONS } from '../../src/server/db/schema.js';
import { registerProfileFunctions, runWithProfile } from '../../src/server/db/profileContext.js';
import { ensureTenderProfileView } from '../../src/server/db/profileView.js';

const open: Database.Database[] = [];
afterEach(() => {
  while (open.length) open.pop()?.close();
});

function freshDb(): Database.Database {
  const database = new Database(':memory:');
  database.pragma('foreign_keys = ON');
  open.push(database);
  registerProfileFunctions(database);
  runMigrations(database, SCHEMA_MIGRATIONS);
  ensureTenderProfileView(database);
  return database;
}

const INSERT = `INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url)
  VALUES ('t1', 'c1', 'Road works', 'Works Dept', 'sppra', 'SPPRA', 'https://example.com/t1')`;

describe('tenders_ps view and triggers (P-1b)', () => {
  it('gives a new tender a state row and shows it through the view', () => {
    const database = freshDb();
    database.prepare(INSERT).run();
    expect(database.prepare('SELECT COUNT(*) AS n FROM tender_profile_state').get()).toEqual({ n: 1 });
    expect(database.prepare("SELECT pipeline_status, is_bookmarked FROM tenders_ps WHERE id = 't1'").get()).toEqual({
      pipeline_status: 'New Opportunity',
      is_bookmarked: 0
    });
  });

  it('writes a per-profile column to the state row and leaves the old column alone', () => {
    const database = freshDb();
    database.prepare(INSERT).run();
    database
      .prepare(
        "UPDATE tenders_ps SET pipeline_status = 'Watching', is_bookmarked = 1, status_notes = 'n' WHERE id = 't1'"
      )
      .run();
    expect(database.prepare('SELECT stage, is_starred, notes FROM tender_profile_state').get()).toEqual({
      stage: 'Watching',
      is_starred: 1,
      notes: 'n'
    });
    expect(database.prepare("SELECT pipeline_status, is_bookmarked FROM tenders WHERE id = 't1'").get()).toEqual({
      pipeline_status: 'New Opportunity',
      is_bookmarked: 0
    });
  });

  it('writes a shared column to tenders', () => {
    const database = freshDb();
    database.prepare(INSERT).run();
    database.prepare("UPDATE tenders_ps SET title = 'Bridge', closing_date = '2020-01-01' WHERE id = 't1'").run();
    expect(database.prepare("SELECT title, closing_date FROM tenders WHERE id = 't1'").get()).toEqual({
      title: 'Bridge',
      closing_date: '2020-01-01'
    });
  });

  it('keeps each profile its own stage', () => {
    const database = freshDb();
    database.prepare("INSERT INTO profiles (id, name, is_default) VALUES ('p2', 'Second', 0)").run();
    database.prepare(INSERT).run();
    database.prepare("UPDATE tenders_ps SET pipeline_status = 'Passed' WHERE id = 't1'").run();
    runWithProfile('p2', () => {
      expect(database.prepare("SELECT pipeline_status AS s FROM tenders_ps WHERE id = 't1'").get()).toEqual({
        s: 'New Opportunity'
      });
      database.prepare("UPDATE tenders_ps SET pipeline_status = 'Watching' WHERE id = 't1'").run();
    });
    expect(database.prepare("SELECT pipeline_status AS s FROM tenders_ps WHERE id = 't1'").get()).toEqual({
      s: 'Passed'
    });
    runWithProfile('p2', () => {
      expect(database.prepare("SELECT pipeline_status AS s FROM tenders_ps WHERE id = 't1'").get()).toEqual({
        s: 'Watching'
      });
    });
  });

  it('does not rebuild the view when nothing changed', () => {
    const database = freshDb();
    const before = database.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'tenders_ps%'").get();
    ensureTenderProfileView(database);
    expect(database.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'tenders_ps%'").get()).toEqual(
      before
    );
  });
});
