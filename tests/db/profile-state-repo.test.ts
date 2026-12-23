import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  SCHEMA_MIGRATIONS,
  activeInAnyProfileSql,
  activeProfileStage,
  getProfileState,
  isActiveInAnyProfile,
  isPassedInEveryProfile,
  listProfileStates,
  passedInEveryProfileSql,
  runMigrations,
  upsertProfileState
} from '../../src/server/db/index.js';
import { DEFAULT_PROFILE_ID } from '../../src/shared/profiles.js';

let database: Database.Database;

function addTender(id: string, status: string | null) {
  database
    .prepare(
      `INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url, pipeline_status)
       VALUES (?, ?, 'Road works', 'Works Dept', 'sppra', 'SPPRA', 'https://example.com/t', ?)`
    )
    .run(id, id, status);
  if (status === null) database.prepare('UPDATE tenders_ps SET pipeline_status = NULL WHERE id = ?').run(id);
}
const addProfile = (id: string) => database.prepare('INSERT INTO profiles (id, name) VALUES (?, ?)').run(id, id);
const idsWhere = (sql: string) =>
  (database.prepare(`SELECT id FROM tenders WHERE ${sql} ORDER BY id`).all() as { id: string }[]).map(r => r.id);

beforeEach(() => {
  database = new Database(':memory:');
  database.pragma('foreign_keys = ON');
  runMigrations(database, SCHEMA_MIGRATIONS);
});
afterEach(() => database.close());

describe('profile state helpers (P-1a)', () => {
  it('answers as tenders.pipeline_status does today (a missing stage reads as New Opportunity)', () => {
    addTender('open', 'New Opportunity');
    addTender('watch', 'Watching');
    addTender('passed', 'Passed');
    addTender('nostage', null);
    expect(activeProfileStage('open', DEFAULT_PROFILE_ID, database)).toBe('New Opportunity');
    expect(activeProfileStage('passed', DEFAULT_PROFILE_ID, database)).toBe('Passed');
    expect(activeProfileStage('missing', DEFAULT_PROFILE_ID, database)).toBeNull();
    expect(activeProfileStage('nostage', DEFAULT_PROFILE_ID, database)).toBe('New Opportunity');
    // Default profile is used when none is named.
    expect(activeProfileStage('watch', undefined, database)).toBe('Watching');
    expect(isActiveInAnyProfile('open', database)).toBe(true);
    expect(isActiveInAnyProfile('watch', database)).toBe(true);
    expect(isActiveInAnyProfile('passed', database)).toBe(false);
    expect(isActiveInAnyProfile('missing', database)).toBe(false);
    expect(isPassedInEveryProfile('passed', database)).toBe(true);
    expect(isPassedInEveryProfile('open', database)).toBe(false);
    expect(isPassedInEveryProfile('missing', database)).toBe(false);
    // The SQL form equals today's "pipeline_status != 'Passed'" (a missing stage counts as open).
    expect(idsWhere(activeInAnyProfileSql('tenders'))).toEqual(['nostage', 'open', 'watch']);
    expect(idsWhere(passedInEveryProfileSql('tenders'))).toEqual(['passed']);
    expect(idsWhere("COALESCE(pipeline_status, '') != 'Passed'")).toEqual(['nostage', 'open', 'watch']);
  });

  it('reads the stage from the state row when there is one', () => {
    addTender('t1', 'New Opportunity');
    upsertProfileState('t1', DEFAULT_PROFILE_ID, { stage: 'Preparing Bid', is_starred: 1 }, database);
    expect(activeProfileStage('t1', DEFAULT_PROFILE_ID, database)).toBe('Preparing Bid');
    expect(getProfileState('t1', DEFAULT_PROFILE_ID, database)).toMatchObject({
      stage: 'Preparing Bid',
      is_starred: 1
    });
    // Changing one column leaves the rest alone.
    upsertProfileState('t1', DEFAULT_PROFILE_ID, { notes: 'call buyer' }, database);
    expect(getProfileState('t1', DEFAULT_PROFILE_ID, database)).toMatchObject({
      stage: 'Preparing Bid',
      is_starred: 1,
      notes: 'call buyer'
    });
    expect(getProfileState('t1', 'p-none', database)).toBeNull();
  });

  it('with two profiles: open if any profile still wants it, passed only when every profile passed it', () => {
    addProfile('p2');
    addTender('both-pass', 'Passed');
    addTender('one-pass', 'Passed');
    addTender('none-pass', 'New Opportunity');
    upsertProfileState('both-pass', DEFAULT_PROFILE_ID, { stage: 'Passed' }, database);
    upsertProfileState('both-pass', 'p2', { stage: 'Passed' }, database);
    upsertProfileState('one-pass', DEFAULT_PROFILE_ID, { stage: 'Passed' }, database);
    upsertProfileState('one-pass', 'p2', { stage: 'Watching' }, database);
    upsertProfileState('none-pass', DEFAULT_PROFILE_ID, { stage: 'New Opportunity' }, database);

    expect(isPassedInEveryProfile('both-pass', database)).toBe(true);
    expect(isActiveInAnyProfile('both-pass', database)).toBe(false);
    expect(isPassedInEveryProfile('one-pass', database)).toBe(false);
    expect(isActiveInAnyProfile('one-pass', database)).toBe(true);
    expect(isActiveInAnyProfile('none-pass', database)).toBe(true);
    expect(idsWhere(activeInAnyProfileSql('tenders'))).toEqual(['none-pass', 'one-pass']);
    expect(idsWhere(passedInEveryProfileSql('tenders'))).toEqual(['both-pass']);
    expect(listProfileStates('one-pass', database).map(s => `${s.profile_id}:${s.stage}`)).toEqual([
      'p2:Watching',
      'profile-1:Passed'
    ]);
    expect(activeProfileStage('one-pass', 'p2', database)).toBe('Watching');
    // A profile with no row on a tender reads the shared stage.
    addProfile('p3');
    expect(activeProfileStage('one-pass', 'p3', database)).toBe('Passed');
  });

  it('works with a table alias', () => {
    addTender('a', 'Passed');
    const rows = database.prepare(`SELECT x.id FROM tenders x WHERE ${passedInEveryProfileSql('x')}`).all() as {
      id: string;
    }[];
    expect(rows.map(r => r.id)).toEqual(['a']);
  });
});
