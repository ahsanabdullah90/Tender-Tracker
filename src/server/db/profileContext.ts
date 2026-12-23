import { AsyncLocalStorage } from 'node:async_hooks';
import Database from 'better-sqlite3';
import { DEFAULT_PROFILE_ID } from '../../shared/profiles.js';

/**
 * The profile a piece of work runs for (P-1b). Reads and writes of per-profile data use `currentProfileId()`, which is
 * the profile the surrounding `runWithProfile` call set, else the fallback (Profile 1). P-2 sets it per request and per
 * background job. SQL reaches it through the `active_profile()` function registered on every connection, so a view or a
 * prepared statement built once still follows the profile of each call.
 */
const store = new AsyncLocalStorage<string>();
let fallbackProfileId = DEFAULT_PROFILE_ID;

export function currentProfileId(): string {
  return store.getStore() ?? fallbackProfileId;
}

/** Runs `fn` (and everything it awaits) for the given profile. */
export function runWithProfile<T>(profileId: string, fn: () => T): T {
  return store.run(profileId, fn);
}

/** The profile used when no `runWithProfile` is active. Only the default profile may be used while one profile exists. */
export function setFallbackProfileId(profileId: string): void {
  fallbackProfileId = profileId;
}

/** Makes `active_profile()` available in SQL on this connection. Safe to call again. */
export function registerProfileFunctions(database: Database.Database): void {
  database.function('active_profile', () => currentProfileId());
}

/**
 * Opens a second connection to a database file with the profile functions registered (P1B-4). The `tenders_ps` view and
 * its triggers call `active_profile()`, so any connection other than the live one that reads or updates them (a backup
 * copy, a script, a restore check) must be opened through this helper, else SQLite fails with "no such function".
 */
export function openProfileAwareDatabase(file: string, options?: Database.Options): Database.Database {
  const database = new Database(file, options);
  registerProfileFunctions(database);
  return database;
}
