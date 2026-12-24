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
/** Set inside 'runWithoutProfile': the work is shared on purpose, so using the fallback there is expected. */
const sharedWork = new AsyncLocalStorage<true>();
/** The profile used when no `runWithProfile` is active (always the default profile). */
const fallbackProfileId = DEFAULT_PROFILE_ID;

/**
 * Tells the fallback check (P2A-4) how to find out whether more than one profile exists; set by `initDatabase`. The
 * answer is cached for a while because `currentProfileId()` runs for every row an `active_profile()` query reads.
 */
let moreThanOneProfile: (() => boolean) | null = null;
let probedAt = 0;
let probedMulti = false;
let warnedAboutFallback = false;
const PROBE_EVERY_MS = 30_000;
/**
 * CI-B: under Vitest, work with no profile throws once two or more profiles exist, so a missing `runWithProfile` fails a
 * test instead of quietly using Profile 1. Real runs keep the one-time warning. Only the JavaScript path checks (it may
 * count the profiles); the SQL function cannot query while its own statement runs.
 */
const strictByDefault = Boolean(process.env.VITEST);
let strictNoProfile = strictByDefault;

/** Test-only: lets the one test that checks the fallback warning run with no profile; pass nothing to restore. */
export function setStrictNoProfileForTests(on: boolean = strictByDefault): void {
  strictNoProfile = on;
}
export function setProfileCountProbe(probe: (() => boolean) | null): void {
  moreThanOneProfile = probe;
  probedAt = 0;
  probedMulti = false;
  warnedAboutFallback = false;
}

/** P2A-4: work with no profile falls back to Profile 1; say so once when two or more profiles exist. */
function noteFallbackUse(): void {
  if (warnedAboutFallback || !moreThanOneProfile || sharedWork.getStore()) return;
  const now = Date.now();
  if (now - probedAt > PROBE_EVERY_MS) {
    probedAt = now;
    // Counted after the current query ends: this runs inside `active_profile()`, where the connection is busy.
    const probe = moreThanOneProfile;
    queueMicrotask(() => {
      probedMulti = probe();
    });
  }
  if (probedMulti) {
    warnedAboutFallback = true;
    console.warn(
      '[Profiles] Work with no profile fell back to Profile 1 while two or more profiles exist: shared work must not touch per-profile data.'
    );
  }
}

function resolveProfileId(fromSql: boolean): string {
  const named = store.getStore();
  if (named !== undefined) return named;
  if (strictNoProfile && !fromSql && !sharedWork.getStore() && moreThanOneProfile?.()) {
    throw new Error(
      'Work with no profile ran while two or more profiles exist: wrap it in runWithProfile(...) or runWithoutProfile(...).'
    );
  }
  noteFallbackUse();
  return fallbackProfileId;
}

export function currentProfileId(): string {
  return resolveProfileId(false);
}

/** Runs `fn` (and everything it awaits) for the given profile. */
export function runWithProfile<T>(profileId: string, fn: () => T): T {
  return store.run(profileId, fn);
}

/**
 * Runs `fn` with no profile, so shared work started from inside a request (a scan, a queue drain, a worker) does not
 * keep that request's profile for its whole life (P2A-2). Its per-profile reads and writes use the fallback.
 */
export function runWithoutProfile<T>(fn: () => T): T {
  return store.exit(() => sharedWork.run(true, fn));
}

/** Makes `active_profile()` available in SQL on this connection. Safe to call again. */
export function registerProfileFunctions(database: Database.Database): void {
  database.function('active_profile', () => resolveProfileId(true));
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
