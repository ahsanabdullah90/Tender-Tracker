/**
 * SQL that limits a query to the rows the active profile owns. A row with no `profile_id` belongs to the default
 * profile (rows made before Profiles, or by code that did not set one). Repositories add it to every read, update and
 * delete of a profile-owned table and set `profile_id` to `currentProfileId()` on every insert, so two profiles can
 * each hold their own rows for the same tender without touching each other's (CI-A).
 */
export const DEFAULT_PROFILE_SQL = '(SELECT id FROM profiles WHERE is_default = 1)';

/** `ownRowSql()` or `ownRowSql('t.profile_id')` for a joined table. */
export function ownRowSql(column = 'profile_id'): string {
  return `COALESCE(${column}, ${DEFAULT_PROFILE_SQL}) = active_profile()`;
}
