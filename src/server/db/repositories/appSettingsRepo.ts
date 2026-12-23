/** Key/value `app_settings` access. Keys in `SECRET_SETTING_KEYS` are sealed at rest (`SEC-8`). */
import { db } from '../connection.js';
import { SECRET_SETTING_KEYS, openSecret, sealSecret } from '../secretCipher.js';
import { currentProfileId } from '../profileContext.js';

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

/**
 * Settings that belong to one profile are stored as `<key>:<profile id>` (R-0 section 3; the v31 migration copied
 * today's values to `<key>:profile-1`). These read and write the active profile's copy.
 */
export function profileSettingKey(key: string): string {
  return `${key}:${currentProfileId()}`;
}
export function getProfileSetting(key: string): string | null {
  return getAppSetting(profileSettingKey(key));
}
export function setProfileSetting(key: string, value: string | null): void {
  setAppSetting(profileSettingKey(key), value);
}

/**
 * Lists non-secret settings whose key starts with `prefix` (e.g. the keyword-suggestion cache).
 * Secret keys are never returned here.
 */
export function listAppSettingsWithPrefix(prefix: string): { key: string; value: string }[] {
  if (!prefix) return [];
  const rows = db
    .prepare('SELECT key, value FROM app_settings WHERE substr(key, 1, ?) = ?')
    .all(prefix.length, prefix) as { key: string; value: string | null }[];
  return rows.filter(r => !SECRET_SETTING_KEYS.has(r.key)).map(r => ({ key: r.key, value: r.value ?? '' }));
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

/**
 * Memoizes a settings read until the database is next written (AI-14). The stamp is SQLite's
 * `total_changes()` for this connection, so any write (a saved setting, a restore, raw SQL in a
 * test) recomputes on the next call; `envNames` are environment variables the value also depends on.
 */
export function memoizeUntilWrite<T>(compute: () => T, envNames: readonly string[] = []): () => T {
  let cached: { stamp: number; env: string; value: T } | null = null;
  return () => {
    const stamp = (totalChangesStmt.get() as { n: number }).n;
    const env = envNames.map(name => process.env[name] ?? '').join('\u0000');
    if (cached && cached.stamp === stamp && cached.env === env) return cached.value;
    const value = compute();
    cached = { stamp, env, value };
    return value;
  };
}

const totalChangesStmt = db.prepare('SELECT total_changes() AS n');

// The back-fill flag lives here (not in profileAdminRepo) so the keyword re-score can read it without an import cycle.
/**
 * True while old tenders must stay out of the profile: it was added and has not yet said yes to taking them up
 * (`pending`), or said not now (`skipped`), and a later keyword save must not take them up on its own. A profile with
 * no flag (Profile 1) or one that said yes (`done`) is not held back.
 */
export function isProfileBackfillPending(profileId: string): boolean {
  const state = getAppSetting(`profile_backfill:${profileId}`);
  return state === 'pending' || state === 'skipped';
}

export function setProfileBackfillState(profileId: string, state: 'pending' | 'skipped' | 'done'): void {
  setAppSetting(`profile_backfill:${profileId}`, state);
}
