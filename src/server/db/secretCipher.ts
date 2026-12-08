import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import type Database from 'better-sqlite3';
import { DATA_DIR } from '../domain/paths.js';

/**
 * At-rest encryption for operator secrets stored in SQLite (AI API keys, SMTP password,
 * portal passwords and session cookies).
 *
 * Values are sealed with AES-256-GCM under a random 32-byte master key. The master key
 * lives in `data/secret.key`; on Windows it is wrapped with DPAPI (CurrentUser scope), so
 * a copied database, backup or key file is useless to any other Windows account or
 * machine. On other platforms the key file is written with `0600` permissions.
 *
 * `TT_SECRET_KEY` (base64, 32 bytes) overrides the key file; the test setup uses it so
 * suites never touch DPAPI or the real `data/` folder.
 */

export const SECRET_PREFIX = 'enc:v1:';
const KEY_FILE_NAME = 'secret.key';

interface KeyFileV1 {
  v: 1;
  protection: 'dpapi' | 'none';
  key: string;
}

let cachedKey: Buffer | null = null;

export function secretKeyFilePath(): string {
  return path.join(DATA_DIR, KEY_FILE_NAME);
}

function runDpapi(mode: 'Protect' | 'Unprotect', base64Input: string): string {
  // The secret travels over stdin, never on the command line.
  const script = [
    'Add-Type -AssemblyName System.Security',
    '$in = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())',
    `$out = [System.Security.Cryptography.ProtectedData]::${mode}($in, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)`,
    '[Console]::Out.Write([Convert]::ToBase64String($out))'
  ].join('; ');
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    input: base64Input,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 20000
  }).trim();
}

function decodeKey(raw: Buffer, source: string): Buffer {
  if (raw.length !== 32) throw new Error(`${source} must decode to 32 bytes`);
  return raw;
}

function loadOrCreateKeyFile(): Buffer {
  const file = secretKeyFilePath();
  if (fs.existsSync(file)) {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as KeyFileV1;
    const material = parsed.protection === 'dpapi' ? runDpapi('Unprotect', parsed.key) : parsed.key;
    return decodeKey(Buffer.from(material, 'base64'), 'secret.key');
  }

  const key = crypto.randomBytes(32);
  let record: KeyFileV1 = { v: 1, protection: 'none', key: key.toString('base64') };
  if (process.platform === 'win32') {
    try {
      record = { v: 1, protection: 'dpapi', key: runDpapi('Protect', key.toString('base64')) };
    } catch (err) {
      console.warn(
        '[Secrets] DPAPI unavailable; storing master key with file permissions only:',
        (err as Error).message
      );
    }
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(record), { encoding: 'utf8', mode: 0o600 });
  return key;
}

function masterKey(): Buffer {
  if (cachedKey) return cachedKey;
  const envKey = process.env.TT_SECRET_KEY?.trim();
  cachedKey = envKey ? decodeKey(Buffer.from(envKey, 'base64'), 'TT_SECRET_KEY') : loadOrCreateKeyFile();
  return cachedKey;
}

/** Clears the cached master key (tests and key rotation only). */
export function resetSecretKeyCache(): void {
  cachedKey = null;
}

export function isSealedSecret(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.startsWith(SECRET_PREFIX);
}

/** Encrypts a secret. `null`/empty passes through; already-sealed values are returned unchanged. */
export function sealSecret(plain: string): string;
export function sealSecret(plain: string | null | undefined): string | null;
export function sealSecret(plain: string | null | undefined): string | null {
  if (plain === null || plain === undefined || plain === '') return plain ?? null;
  if (isSealedSecret(plain)) return plain;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', masterKey(), iv);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return SECRET_PREFIX + Buffer.concat([iv, tag, body]).toString('base64');
}

/** `app_settings` keys whose values are sealed at rest. */
export const SECRET_SETTING_KEYS: ReadonlySet<string> = new Set([
  'gemini_api_key',
  'deepseek_api_key',
  'anthropic_api_key',
  'openai_compat_api_key',
  'digest_smtp_pass'
]);

/** `portal_health` columns whose values are sealed at rest. */
export const SECRET_PORTAL_COLUMNS: ReadonlySet<string> = new Set(['auth_password', 'session_cookies']);

/**
 * Idempotent startup pass that seals any plaintext secrets left by earlier versions.
 * Returns the number of values sealed. Touches the master key only when work exists.
 */
export function sealLegacySecrets(database: Database.Database): number {
  let sealed = 0;
  const settingKeys = [...SECRET_SETTING_KEYS];
  const settingRows = database
    .prepare(`SELECT key, value FROM app_settings WHERE key IN (${settingKeys.map(() => '?').join(',')})`)
    .all(...settingKeys) as { key: string; value: string | null }[];
  const updateSetting = database.prepare('UPDATE app_settings SET value = ? WHERE key = ?');
  const portalRows = database.prepare('SELECT portal_id, auth_password, session_cookies FROM portal_health').all() as {
    portal_id: string;
    auth_password: string | null;
    session_cookies: string | null;
  }[];

  const tx = database.transaction(() => {
    for (const row of settingRows) {
      if (row.value && !isSealedSecret(row.value)) {
        updateSetting.run(sealSecret(row.value), row.key);
        sealed++;
      }
    }
    for (const row of portalRows) {
      for (const column of SECRET_PORTAL_COLUMNS) {
        const value = row[column as 'auth_password' | 'session_cookies'];
        if (value && !isSealedSecret(value)) {
          database
            .prepare(`UPDATE portal_health SET ${column} = ? WHERE portal_id = ?`)
            .run(sealSecret(value), row.portal_id);
          sealed++;
        }
      }
    }
  });
  tx();
  if (sealed > 0) console.log(`[Secrets] Sealed ${sealed} legacy plaintext secret(s) at rest.`);
  return sealed;
}

/** File name of the per-portal session cookie copy under `data/sessions/<portalId>/` (sealed, SEC-10). */
export const SESSION_COOKIE_FILE = 'cookies.txt';

/**
 * Idempotent startup pass that seals plaintext `data/sessions/<portalId>/cookies.txt` files
 * written by earlier versions (SEC-10). Files are rewritten in place, never deleted. Returns
 * the number of files sealed.
 */
export function sealLegacySessionFiles(sessionsDir: string): number {
  if (!fs.existsSync(sessionsDir)) return 0;
  let sealed = 0;
  for (const entry of fs.readdirSync(sessionsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = path.join(sessionsDir, entry.name, SESSION_COOKIE_FILE);
    if (!fs.existsSync(file)) continue;
    const content = fs.readFileSync(file, 'utf8');
    if (!content || isSealedSecret(content)) continue;
    fs.writeFileSync(file, sealSecret(content), { encoding: 'utf8', mode: 0o600 });
    sealed++;
  }
  if (sealed > 0) console.log(`[Secrets] Sealed ${sealed} legacy plaintext session cookie file(s).`);
  return sealed;
}

/**
 * Decrypts a sealed secret. Legacy plaintext values are returned as-is (they are re-sealed
 * on the next write or by {@link sealLegacySecrets}). A value that cannot be decrypted —
 * for example a backup restored under another Windows account — yields `null`, so the
 * feature reports "not configured" instead of sending garbage.
 */
export function openSecret(stored: string | null | undefined): string | null {
  if (stored === null || stored === undefined) return null;
  if (!isSealedSecret(stored)) return stored;
  try {
    const raw = Buffer.from(stored.slice(SECRET_PREFIX.length), 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey(), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  } catch (err) {
    console.warn('[Secrets] Unable to decrypt a stored secret (wrong key or corrupted value):', (err as Error).message);
    return null;
  }
}
