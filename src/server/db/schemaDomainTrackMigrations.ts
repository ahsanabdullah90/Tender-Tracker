import type { Migration } from './migrations.js';

interface ColumnInfo {
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}

/**
 * Schema migration v38 (P-4m): a keyword group name is unique per profile, not across the whole table.
 * `domain_tracks.name` was `UNIQUE` for the whole table, so a second profile could never have a group with the
 * same name as another profile's. SQLite cannot drop a column constraint in place, so the table is rebuilt
 * (create, copy, drop, rename, recreate indexes and triggers, foreign-key check) inside the migration's own
 * transaction. Every row keeps its id; nothing references `domain_tracks` by foreign key. A group that has no
 * profile yet (a fresh seed) is given the default profile first, because `UNIQUE` treats NULLs as different.
 */
export const DOMAIN_TRACK_MIGRATIONS: readonly Migration[] = [
  {
    version: 38,
    name: 'domain_tracks_unique_per_profile',
    up: database => {
      const hasProfiles = database
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'profiles'")
        .get();
      if (hasProfiles) {
        const first = database.prepare('SELECT id FROM profiles WHERE is_default = 1').get() as
          { id: string } | undefined;
        if (first) {
          database.prepare('UPDATE domain_tracks SET profile_id = ? WHERE profile_id IS NULL').run(first.id);
        }
      }

      const columns = database.prepare('PRAGMA table_info(domain_tracks)').all() as ColumnInfo[];
      if (columns.length === 0) throw new Error('domain_tracks is missing; cannot rebuild it');
      const names = columns.map(c => c.name);
      if (!names.includes('profile_id')) throw new Error('domain_tracks.profile_id is missing (v30 has not run)');
      const columnSql = columns.map(c => {
        const parts = [`${c.name} ${c.type}`];
        if (c.pk) parts.push('PRIMARY KEY');
        if (c.notnull && !c.pk) parts.push('NOT NULL');
        if (c.dflt_value !== null) parts.push(`DEFAULT ${c.dflt_value}`);
        return parts.join(' ');
      });

      // Indexes, triggers and views that sit on the old table are recreated after the swap (auto indexes have no SQL).
      const dependents = database
        .prepare(
          `SELECT sql FROM sqlite_master
           WHERE sql IS NOT NULL AND tbl_name = 'domain_tracks' AND type IN ('index', 'trigger')`
        )
        .all() as { sql: string }[];

      database.exec(`
        CREATE TABLE domain_tracks_rebuild (
          ${columnSql.join(',\n          ')},
          UNIQUE (profile_id, name)
        );
        INSERT INTO domain_tracks_rebuild (${names.join(', ')}) SELECT ${names.join(', ')} FROM domain_tracks;
        DROP TABLE domain_tracks;
        ALTER TABLE domain_tracks_rebuild RENAME TO domain_tracks;
      `);
      for (const dependent of dependents) database.exec(dependent.sql);

      const broken = database.prepare('PRAGMA foreign_key_check').all();
      if (broken.length > 0)
        throw new Error(`Foreign key check failed after rebuilding domain_tracks (${broken.length} rows)`);
    }
  }
];
