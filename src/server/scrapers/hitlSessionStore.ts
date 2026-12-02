import fs from 'fs';
import path from 'path';
import { isSealedSecret, openSecret, sealSecret, SESSION_COOKIE_FILE } from '../db/secretCipher.js';
import { asErrorLike } from '../../shared/errors.js';
import type { BrowserContext } from 'playwright';

/*
  SEC-10: saved browser logins for the human-verification (HITL) window.

  The window used to run on a persistent Chromium profile under data/sessions/<portal>/, which
  keeps Chromium's own cookie store and site data on disk. It now runs in a fresh, throw-away
  context whose cookies and local storage are loaded from, and saved to, one Playwright
  storage-state file sealed with the same DPAPI-wrapped key as the other secrets (SEC-8).
*/

export type BrowserStorageState = Awaited<ReturnType<BrowserContext['storageState']>>;

/** Sealed Playwright storage state (cookies + local storage) under `data/sessions/<portalId>/`. */
export const BROWSER_STATE_FILE = 'browser-state.sealed';

/** Files a legacy persistent Chromium profile leaves in the session folder. */
const LEGACY_PROFILE_MARKERS = ['Local State', 'Default'];

/** Reads the sealed storage state for a session folder; undefined when absent or unreadable. */
export function readSealedBrowserState(sessionDir: string): BrowserStorageState | undefined {
  const file = path.join(sessionDir, BROWSER_STATE_FILE);
  if (!fs.existsSync(file)) return undefined;
  try {
    const stored = fs.readFileSync(file, 'utf8');
    // Only sealed content is trusted; a plaintext file is never loaded.
    if (!isSealedSecret(stored)) return undefined;
    const plain = openSecret(stored);
    if (!plain) return undefined;
    const parsed = JSON.parse(plain) as BrowserStorageState;
    return Array.isArray(parsed?.cookies) && Array.isArray(parsed?.origins) ? parsed : undefined;
  } catch (errCaught) {
    console.warn('[HITL] Ignoring an unreadable saved browser state:', asErrorLike(errCaught).message);
    return undefined;
  }
}

/** Writes the storage state sealed (owner-only file mode), replacing the previous copy atomically. */
export function writeSealedBrowserState(sessionDir: string, state: BrowserStorageState): void {
  fs.mkdirSync(sessionDir, { recursive: true });
  const file = path.join(sessionDir, BROWSER_STATE_FILE);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, sealSecret(JSON.stringify(state)), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** True when the folder still holds a persistent Chromium profile from an earlier version. */
export function hasLegacyChromiumProfile(sessionDir: string): boolean {
  return LEGACY_PROFILE_MARKERS.some(name => fs.existsSync(path.join(sessionDir, name)));
}

/**
 * Deletes a legacy Chromium profile from the session folder, keeping only the sealed files
 * (`cookies.txt` and the browser state). Returns the number of entries removed.
 */
export function removeLegacyChromiumProfile(sessionDir: string): number {
  if (!fs.existsSync(sessionDir)) return 0;
  const keep = new Set([SESSION_COOKIE_FILE, BROWSER_STATE_FILE]);
  let removed = 0;
  for (const entry of fs.readdirSync(sessionDir)) {
    if (keep.has(entry)) continue;
    try {
      // Chromium can hold profile files for a moment after it exits, so retry briefly.
      fs.rmSync(path.join(sessionDir, entry), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      removed++;
    } catch (errCaught) {
      console.warn(`[HITL] Could not remove legacy profile entry ${entry}:`, asErrorLike(errCaught).message);
    }
  }
  return removed;
}

/** The one Playwright call the migration needs (lets tests pass a fake). */
export interface LegacyProfileLauncher {
  launchPersistentContext(
    userDataDir: string,
    options: { headless: boolean }
  ): Promise<Pick<BrowserContext, 'storageState' | 'close'>>;
}

export type LegacyProfileMigration = 'none' | 'migrated' | 'removed';

/**
 * One-time SEC-10 conversion of a legacy persistent profile: opens it headless, seals its
 * cookies and local storage into {@link BROWSER_STATE_FILE}, then deletes the profile. The profile
 * is deleted even when it cannot be read (the operator then signs in again once), so an
 * unsealed cookie store never stays on disk. An existing sealed state is never overwritten.
 */
export async function migrateLegacyChromiumProfile(
  launcher: LegacyProfileLauncher | null,
  sessionDir: string
): Promise<LegacyProfileMigration> {
  if (!hasLegacyChromiumProfile(sessionDir)) return 'none';
  let migrated = false;
  if (launcher && !readSealedBrowserState(sessionDir)) {
    let context: Pick<BrowserContext, 'storageState' | 'close'> | null = null;
    try {
      context = await launcher.launchPersistentContext(sessionDir, { headless: true });
      writeSealedBrowserState(sessionDir, await context.storageState());
      migrated = true;
    } catch (errCaught) {
      console.warn(
        '[HITL] Could not read a legacy browser profile; it will be removed:',
        asErrorLike(errCaught).message
      );
    } finally {
      try {
        await context?.close();
      } catch {
        /* the headless profile browser may already have exited */
      }
    }
  }
  removeLegacyChromiumProfile(sessionDir);
  return migrated ? 'migrated' : 'removed';
}
