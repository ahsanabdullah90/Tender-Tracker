import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { isSealedSecret, SESSION_COOKIE_FILE, sealSecret } from '../../src/server/db/secretCipher.js';
import {
  BROWSER_STATE_FILE,
  hasLegacyChromiumProfile,
  migrateLegacyChromiumProfile,
  readSealedBrowserState,
  removeLegacyChromiumProfile,
  writeSealedBrowserState,
  type BrowserStorageState
} from '../../src/server/scrapers/hitlSessionStore.js';
import { PlaywrightManager } from '../../src/server/scrapers/playwrightEngine.js';
import { SESSIONS_DIR } from '../../src/server/db/index.js';

const STATE: BrowserStorageState = {
  cookies: [
    {
      name: 'auth',
      value: 'secret-cookie-value',
      domain: 'eproc.punjab.gov.pk',
      path: '/',
      expires: -1,
      httpOnly: true,
      secure: true,
      sameSite: 'Lax'
    }
  ],
  origins: [{ origin: 'https://eproc.punjab.gov.pk', localStorage: [{ name: 'token', value: 'local-secret' }] }]
};

/** Lays out the files a persistent Chromium profile leaves behind. */
function makeLegacyProfile(dir: string): void {
  fs.mkdirSync(path.join(dir, 'Default', 'Network'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Default', 'Network', 'Cookies'), 'plain sqlite cookie store');
  fs.writeFileSync(path.join(dir, 'Local State'), '{}');
}

describe('hitlSessionStore (SEC-10 sealed HITL browser logins)', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-hitl-'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('round-trips the storage state through a sealed file that never holds plaintext', () => {
    writeSealedBrowserState(dir, STATE);
    const onDisk = fs.readFileSync(path.join(dir, BROWSER_STATE_FILE), 'utf8');
    expect(isSealedSecret(onDisk)).toBe(true);
    expect(onDisk).not.toContain('secret-cookie-value');
    expect(onDisk).not.toContain('local-secret');
    expect(readSealedBrowserState(dir)).toEqual(STATE);
    expect(fs.existsSync(path.join(dir, `${BROWSER_STATE_FILE}.tmp`))).toBe(false);
  });

  it('ignores a missing, plaintext, corrupt or wrongly shaped state file', () => {
    expect(readSealedBrowserState(dir)).toBeUndefined();
    const file = path.join(dir, BROWSER_STATE_FILE);
    fs.writeFileSync(file, JSON.stringify(STATE));
    expect(readSealedBrowserState(dir)).toBeUndefined();
    fs.writeFileSync(file, sealSecret('not json'));
    expect(readSealedBrowserState(dir)).toBeUndefined();
    fs.writeFileSync(file, sealSecret(JSON.stringify({ cookies: 'nope' })));
    expect(readSealedBrowserState(dir)).toBeUndefined();
  });

  it('detects and removes a legacy profile while keeping the sealed files', () => {
    expect(hasLegacyChromiumProfile(dir)).toBe(false);
    makeLegacyProfile(dir);
    fs.writeFileSync(path.join(dir, SESSION_COOKIE_FILE), 'sealed cookies');
    writeSealedBrowserState(dir, STATE);
    expect(hasLegacyChromiumProfile(dir)).toBe(true);

    expect(removeLegacyChromiumProfile(dir)).toBe(2);
    expect(fs.readdirSync(dir).sort()).toEqual([BROWSER_STATE_FILE, SESSION_COOKIE_FILE].sort());
    expect(hasLegacyChromiumProfile(dir)).toBe(false);
    expect(removeLegacyChromiumProfile(path.join(dir, 'missing'))).toBe(0);
  });

  it('migrates a legacy profile: seals its state, then deletes the profile', async () => {
    makeLegacyProfile(dir);
    const close = vi.fn().mockResolvedValue(undefined);
    const launcher = {
      launchPersistentContext: vi.fn().mockResolvedValue({ storageState: vi.fn().mockResolvedValue(STATE), close })
    };

    await expect(migrateLegacyChromiumProfile(launcher, dir)).resolves.toBe('migrated');
    expect(launcher.launchPersistentContext).toHaveBeenCalledWith(dir, { headless: true });
    expect(close).toHaveBeenCalled();
    expect(readSealedBrowserState(dir)).toEqual(STATE);
    expect(hasLegacyChromiumProfile(dir)).toBe(false);
    await expect(migrateLegacyChromiumProfile(launcher, dir)).resolves.toBe('none');
  });

  it('still deletes an unreadable legacy profile, and never overwrites an existing sealed state', async () => {
    makeLegacyProfile(dir);
    const failing = { launchPersistentContext: vi.fn().mockRejectedValue(new Error('profile locked')) };
    await expect(migrateLegacyChromiumProfile(failing, dir)).resolves.toBe('removed');
    expect(hasLegacyChromiumProfile(dir)).toBe(false);

    writeSealedBrowserState(dir, STATE);
    makeLegacyProfile(dir);
    const launcher = { launchPersistentContext: vi.fn() };
    await expect(migrateLegacyChromiumProfile(launcher, dir)).resolves.toBe('removed');
    expect(launcher.launchPersistentContext).not.toHaveBeenCalled();
    expect(readSealedBrowserState(dir)).toEqual(STATE);

    makeLegacyProfile(dir);
    await expect(migrateLegacyChromiumProfile(null, dir)).resolves.toBe('removed');
    expect(hasLegacyChromiumProfile(dir)).toBe(false);
  });

  it('PlaywrightManager.migrateLegacyHitlProfiles sweeps every portal folder under data/sessions/', async () => {
    const portalDir = path.join(SESSIONS_DIR, 'legacy_sweep_portal');
    const cleanDir = path.join(SESSIONS_DIR, 'clean_sweep_portal');
    fs.rmSync(portalDir, { recursive: true, force: true });
    makeLegacyProfile(portalDir);
    fs.mkdirSync(cleanDir, { recursive: true });

    const launchPersistentContext = vi
      .fn()
      .mockResolvedValue({
        storageState: vi.fn().mockResolvedValue(STATE),
        close: vi.fn().mockResolvedValue(undefined)
      });
    const manager = new PlaywrightManager({
      importPlaywright: vi.fn().mockResolvedValue({ chromium: { launchPersistentContext } }),
      hasDisplay: () => true
    });

    await expect(manager.migrateLegacyHitlProfiles()).resolves.toBe(1);
    expect(launchPersistentContext).toHaveBeenCalledTimes(1);
    expect(readSealedBrowserState(portalDir)).toEqual(STATE);
    expect(hasLegacyChromiumProfile(portalDir)).toBe(false);
    await expect(manager.migrateLegacyHitlProfiles()).resolves.toBe(0);
    fs.rmSync(portalDir, { recursive: true, force: true });
    fs.rmSync(cleanDir, { recursive: true, force: true });
  });
});
