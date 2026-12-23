import type Database from 'better-sqlite3';
import { db } from '../connection.js';
import { DEFAULT_PROFILE_ID, type Profile } from '../../../shared/profiles.js';

/** Profiles (P-1a). Today only Profile 1 exists; nothing in the app reads these yet. */

export function listProfiles(database: Database.Database = db): Profile[] {
  return database.prepare('SELECT * FROM profiles ORDER BY is_default DESC, created_at, id').all() as Profile[];
}

export function getProfileById(id: string, database: Database.Database = db): Profile | null {
  return (database.prepare('SELECT * FROM profiles WHERE id = ?').get(id) as Profile | undefined) ?? null;
}

/** The default profile; falls back to Profile 1's id if a damaged database has none marked. */
export function getDefaultProfileId(database: Database.Database = db): string {
  const row = database.prepare('SELECT id FROM profiles WHERE is_default = 1').get() as { id: string } | undefined;
  return row?.id ?? DEFAULT_PROFILE_ID;
}

export function countProfiles(database: Database.Database = db): number {
  return (database.prepare('SELECT COUNT(*) AS n FROM profiles').get() as { n: number }).n;
}
