/** Key/value `app_settings` access. Keys in `SECRET_SETTING_KEYS` are sealed at rest (`SEC-8`). */
import { db } from '../connection.js';
import { SECRET_SETTING_KEYS, openSecret, sealSecret } from '../secretCipher.js';

export function getAppSetting(key: string): string | null {
  try {
    const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string } | undefined;
    const value = row?.value ?? null;
    return SECRET_SETTING_KEYS.has(key) ? openSecret(value) : value;
  } catch {
    /* app_settings may not exist yet before migrations run */
    return null;
  }
}

export function setAppSetting(key: string, value: string | null): void {
  if (value === null || !value.trim()) {
    db.prepare('DELETE FROM app_settings WHERE key = ?').run(key);
  } else {
    db.prepare(
      `
      INSERT INTO app_settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `
    ).run(key, SECRET_SETTING_KEYS.has(key) ? sealSecret(value.trim()) : value.trim());
  }
}
