import Database from 'better-sqlite3';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  SCHEMA_MIGRATIONS,
  db,
  deleteDomainTrack,
  getAllDomainTracks,
  initDatabase,
  runMigrations,
  saveDomainTrack
} from '../../src/server/db/index.js';
import { runWithProfile } from '../../src/server/db/profileContext.js';

const open: Database.Database[] = [];
beforeAll(() => {
  initDatabase();
});
afterEach(() => {
  while (open.length) open.pop()!.close();
  db.prepare("DELETE FROM domain_tracks WHERE name LIKE 'P4M %'").run();
  db.prepare("DELETE FROM profiles WHERE id = 'profile-p4m'").run();
});

function dbAt(version: number): Database.Database {
  const memDb = new Database(':memory:');
  open.push(memDb);
  runMigrations(
    memDb,
    SCHEMA_MIGRATIONS.filter(m => m.version <= version)
  );
  return memDb;
}

describe('P-4m: a keyword group name is unique per profile', () => {
  it('the old table refuses the same name twice, the rebuilt one allows it in another profile only', () => {
    const memDb = dbAt(37);
    memDb.prepare("INSERT INTO profiles (id, name, is_default) VALUES ('profile-b', 'Second', 0)").run();
    const insert = memDb.prepare(
      `INSERT INTO domain_tracks (id, name, positive_keywords, negative_keywords, profile_id) VALUES (?, ?, '["a"]', '[]', ?)`
    );
    const first = memDb.prepare('SELECT id FROM profiles WHERE is_default = 1').get() as { id: string };
    insert.run('t-1', 'Solar', first.id);
    insert.run('t-2', 'Roads', first.id);
    insert.run('t-3', 'Unassigned', null);
    expect(() => insert.run('t-4', 'Solar', 'profile-b')).toThrow(/UNIQUE/);

    runMigrations(memDb, SCHEMA_MIGRATIONS);

    // Every row survived with its id and its words; the unassigned one now belongs to the default profile.
    const rows = memDb
      .prepare('SELECT id, name, profile_id, positive_keywords FROM domain_tracks ORDER BY id')
      .all() as {
      id: string;
      name: string;
      profile_id: string;
      positive_keywords: string;
    }[];
    expect(rows.map(r => r.id)).toEqual(['t-1', 't-2', 't-3']);
    expect(rows.every(r => r.profile_id === first.id && r.positive_keywords === '["a"]')).toBe(true);

    insert.run('t-4', 'Solar', 'profile-b'); // the same name in another profile is fine now
    expect(() => insert.run('t-5', 'Solar', 'profile-b')).toThrow(/UNIQUE/); // but not twice in one profile
    expect(memDb.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('keeps every column, type and default of the table', () => {
    const before = dbAt(37);
    const after = dbAt(38);
    const cols = (d: Database.Database) =>
      (
        d.prepare('PRAGMA table_info(domain_tracks)').all() as {
          name: string;
          type: string;
          notnull: number;
          dflt_value: string | null;
          pk: number;
        }[]
      )
        .map(c => `${c.name}|${c.type}|${c.notnull}|${c.dflt_value}|${c.pk}`)
        .sort();
    expect(cols(after)).toEqual(cols(before));
  });

  it('refuses a duplicate name inside one profile with a 409', () => {
    saveDomainTrack({ name: 'P4M Solar', positive_keywords: ['solar'], negative_keywords: [] }, { rescore: false });
    const other = saveDomainTrack(
      { name: 'P4M Roads', positive_keywords: ['road'], negative_keywords: [] },
      { rescore: false }
    );
    let error: { statusCode?: number } | undefined;
    try {
      saveDomainTrack(
        { id: other, name: 'p4m solar', positive_keywords: ['road'], negative_keywords: [] },
        { rescore: false }
      );
    } catch (err) {
      error = err as { statusCode?: number };
    }
    expect(error?.statusCode).toBe(409);
  });

  it('profile 2 can save a group named like one in profile 1 without touching it, and renames freely', () => {
    db.prepare("INSERT INTO profiles (id, name, is_default) VALUES ('profile-p4m', 'Second', 0)").run();
    const save = (profile: string | null, name: string, words: string[], id?: string) =>
      runWithProfile(profile ?? 'profile-1', () =>
        saveDomainTrack({ id, name, positive_keywords: words, negative_keywords: [] }, { rescore: false })
      );
    const one = save(null, 'P4M Solar', ['solar']);
    const two = save('profile-p4m', 'P4M Solar', ['wind']);
    expect(two).not.toBe(one);
    const wordsOf = (profile: string) =>
      runWithProfile(profile, () => getAllDomainTracks().find(t => t.name === 'P4M Solar')?.positive_keywords);
    expect(wordsOf('profile-1')).toEqual(['solar']);
    expect(wordsOf('profile-p4m')).toEqual(['wind']);

    // Saving the same name again in profile 2 edits its own group only.
    save('profile-p4m', 'P4M Solar', ['wind', 'turbine']);
    expect(wordsOf('profile-1')).toEqual(['solar']);

    // Renaming to a name only another profile uses works, and another profile's group id is refused.
    save(null, 'P4M Roads', ['road']);
    const renamed = save('profile-p4m', 'P4M Roads', ['wind'], two);
    expect(renamed).toBe(two);
    expect(() => save('profile-p4m', 'P4M Solar', ['x'], one)).toThrow(/another profile/);
    runWithProfile('profile-p4m', () => deleteDomainTrack(one, { rescore: false }));
    expect(wordsOf('profile-1')).toEqual(['solar']);
  });
});
