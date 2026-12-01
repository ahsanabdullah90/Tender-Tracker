import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import {
  SECRET_PREFIX,
  isSealedSecret,
  openSecret,
  resetSecretKeyCache,
  sealSecret,
  secretKeyFilePath
} from '../../src/server/db/secretCipher.js';
import {
  db,
  initDatabase,
  getAppSetting,
  setAppSetting,
  savePortalCredentials,
  getPortalAuthCredentials,
  updatePortalHealth,
  getPortalHealthList
} from '../../src/server/db/index.js';
import { sealLegacySecrets } from '../../src/server/db/secretCipher.js';

describe('secretCipher (SEC-8 secrets sealed at rest)', () => {
  const originalKey = process.env.TT_SECRET_KEY;

  afterEach(() => {
    process.env.TT_SECRET_KEY = originalKey;
    resetSecretKeyCache();
  });

  it('round-trips values with a random IV and authenticated prefix', () => {
    const a = sealSecret('sk-test-123');
    const b = sealSecret('sk-test-123');
    expect(a.startsWith(SECRET_PREFIX)).toBe(true);
    expect(a).not.toBe(b);
    expect(a).not.toContain('sk-test-123');
    expect(openSecret(a)).toBe('sk-test-123');
    expect(isSealedSecret(a)).toBe(true);
  });

  it('passes through null/empty, does not double-seal, and returns legacy plaintext as-is', () => {
    expect(sealSecret(null)).toBeNull();
    expect(sealSecret('')).toBe('');
    const sealed = sealSecret('x');
    expect(sealSecret(sealed)).toBe(sealed);
    expect(openSecret('legacy-plain')).toBe('legacy-plain');
    expect(openSecret(null)).toBeNull();
  });

  it('returns null (not garbage) when the key does not match or the value is tampered', () => {
    const sealed = sealSecret('portal-password');
    process.env.TT_SECRET_KEY = Buffer.alloc(32, 9).toString('base64');
    resetSecretKeyCache();
    expect(openSecret(sealed)).toBeNull();

    process.env.TT_SECRET_KEY = originalKey;
    resetSecretKeyCache();
    const tampered = sealed.slice(0, -4) + (sealed.endsWith('AAAA') ? 'BBBB' : 'AAAA');
    expect(openSecret(tampered)).toBeNull();
  });

  it('rejects a malformed TT_SECRET_KEY', () => {
    process.env.TT_SECRET_KEY = Buffer.alloc(8).toString('base64');
    resetSecretKeyCache();
    expect(() => sealSecret('x')).toThrow(/32 bytes/);
  });

  it.runIf(process.platform === 'win32')(
    'creates a DPAPI-wrapped key file when no env key is set',
    () => {
      const file = secretKeyFilePath();
      const existed = fs.existsSync(file);
      const backup = existed ? fs.readFileSync(file) : null;
      try {
        if (existed) fs.rmSync(file);
        delete process.env.TT_SECRET_KEY;
        resetSecretKeyCache();
        const sealed = sealSecret('dpapi-check');
        const record = JSON.parse(fs.readFileSync(file, 'utf8'));
        expect(record.protection).toBe('dpapi');
        resetSecretKeyCache();
        expect(openSecret(sealed)).toBe('dpapi-check');
      } finally {
        if (backup) fs.writeFileSync(file, backup);
        else if (fs.existsSync(file)) fs.rmSync(file);
      }
    },
    30000
  );
});

describe('repositories seal secrets transparently', () => {
  it('stores AI keys and SMTP password sealed, but reads them back in clear', () => {
    initDatabase();
    setAppSetting('deepseek_api_key', 'sk-deep-secret');
    setAppSetting('digest_smtp_pass', 'smtp-pass');
    setAppSetting('digest_enabled', 'true');
    const raw = db
      .prepare(
        "SELECT key, value FROM app_settings WHERE key IN ('deepseek_api_key','digest_smtp_pass','digest_enabled')"
      )
      .all() as { key: string; value: string }[];
    const byKey = Object.fromEntries(raw.map(r => [r.key, r.value]));
    expect(isSealedSecret(byKey.deepseek_api_key)).toBe(true);
    expect(isSealedSecret(byKey.digest_smtp_pass)).toBe(true);
    expect(byKey.digest_enabled).toBe('true');
    expect(getAppSetting('deepseek_api_key')).toBe('sk-deep-secret');
    expect(getAppSetting('digest_smtp_pass')).toBe('smtp-pass');
  });

  it('stores portal passwords and session cookies sealed', () => {
    initDatabase();
    const portalId = getPortalHealthList()[0].portal_id;
    savePortalCredentials(portalId, { username: 'op', password: 'p@ss' });
    updatePortalHealth(portalId, { session_cookies: 'SID=abc' } as never);
    const raw = db
      .prepare('SELECT auth_password, session_cookies FROM portal_health WHERE portal_id = ?')
      .get(portalId) as { auth_password: string; session_cookies: string };
    expect(isSealedSecret(raw.auth_password)).toBe(true);
    expect(isSealedSecret(raw.session_cookies)).toBe(true);
    expect(getPortalAuthCredentials(portalId)).toMatchObject({ username: 'op', password: 'p@ss', cookies: 'SID=abc' });
  });

  it('sealLegacySecrets seals plaintext rows once and is idempotent', () => {
    initDatabase();
    db.prepare("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('gemini_api_key', 'legacy-gemini')").run();
    const portalId = getPortalHealthList()[0].portal_id;
    db.prepare("UPDATE portal_health SET auth_password = 'legacy-pass' WHERE portal_id = ?").run(portalId);
    expect(sealLegacySecrets(db)).toBeGreaterThanOrEqual(2);
    expect(sealLegacySecrets(db)).toBe(0);
    expect(getAppSetting('gemini_api_key')).toBe('legacy-gemini');
    expect(getPortalAuthCredentials(portalId)?.password).toBe('legacy-pass');
  });
});
