import Database from 'better-sqlite3';
import { db } from '../connection.js';
import { SECRET_SETTING_KEYS } from '../secretCipher.js';

/**
 * Machine-local `app_settings` keys that stay pinned to this PC across OneDrive snapshot Pulls: the sync identity and
 * its push/pull times (F-6, they say what this PC did, not the other one), and everything the OneDrive bid folder
 * sync remembers about this PC's own folder tree (F-9: bid folders run on one PC, their state never travels).
 */
export const SYNC_LOCAL_LAST_CHANGED_AT_KEY = 'sync_local_last_changed_at';

const MACHINE_LOCAL_SETTING_KEYS: readonly string[] = [
  'sync_machine_id',
  'sync_dir',
  'sync_auto_push_on_scan',
  'sync_last_push_at',
  'sync_last_pull_at',
  'sync_last_marker_sha256',
  SYNC_LOCAL_LAST_CHANGED_AT_KEY,
  'sync_change_tracking',
  'bid_folders_root',
  'bid_folders_enabled',
  'bid_folders_pending',
  'bid_folders_removals',
  'bid_folders_log_queue',
  'bid_folders_stages',
  'bid_folders_markers_cleaned',
  'health_notice_day',
  'health_restore_drill',
  'app_auto_start_enabled',
  'app_auto_start_time',
  'app_auto_close_enabled',
  'app_auto_close_time'
];

/** Other profiles keep their bid folder settings as bid_folders_*:<profile id> (P-4b); they stay on this PC too. */
const PROFILE_BID_FOLDER_KEYS_LIKE = 'bid\\_folders\\_%:%';

/** The condition matching every machine-local key, including the other profiles' bid folder keys. */
function machineLocalKeyCondition(placeholders: string): string {
  return `(key IN (${placeholders}) OR key LIKE '${PROFILE_BID_FOLDER_KEYS_LIKE}' ESCAPE '\\')`;
}

interface LocalPortalAuthRow {
  portal_id: string;
  auth_username: string | null;
  auth_password: string | null;
  session_cookies: string | null;
}

export interface LocalMachineStateSnapshot {
  settings: Map<string, string>;
  portalAuth: LocalPortalAuthRow[];
}

export interface SyncSnapshotStats {
  tenderCount: number;
  activePipelineCount: number;
  vaultCardCount: number;
  latestLocalWriteAt: string | null;
}

/** Captures raw DPAPI-sealed secrets, machine sync identity, bid-folder paths, and portal logins on this PC. */
export function captureLocalMachineState(database: Database.Database = db): LocalMachineStateSnapshot {
  const keys = [...SECRET_SETTING_KEYS, ...MACHINE_LOCAL_SETTING_KEYS];
  const placeholders = keys.map(() => '?').join(', ');
  const rows = database
    .prepare(
      `SELECT key, value FROM app_settings WHERE ${machineLocalKeyCondition(placeholders)} AND value IS NOT NULL`
    )
    .all(...keys) as Array<{ key: string; value: string }>;

  const settings = new Map<string, string>();
  for (const row of rows) {
    settings.set(row.key, row.value);
  }

  const portalAuth = database
    .prepare(
      `SELECT portal_id, auth_username, auth_password, session_cookies
       FROM portal_health
       WHERE auth_username IS NOT NULL OR auth_password IS NOT NULL OR session_cookies IS NOT NULL`
    )
    .all() as LocalPortalAuthRow[];

  return { settings, portalAuth };
}

/**
 * Replaces any incoming DPAPI-sealed secrets and machine-local settings from another PC with this PC's
 * captured local state so local API keys and portal sessions keep working after a OneDrive Pull.
 */
export function restoreLocalMachineState(snapshot: LocalMachineStateSnapshot, database: Database.Database = db): void {
  const keys = [...SECRET_SETTING_KEYS, ...MACHINE_LOCAL_SETTING_KEYS];
  const placeholders = keys.map(() => '?').join(', ');

  database.transaction(() => {
    database.prepare(`DELETE FROM app_settings WHERE ${machineLocalKeyCondition(placeholders)}`).run(...keys);
    const insertSetting = database.prepare('INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)');
    for (const [key, value] of snapshot.settings.entries()) {
      insertSetting.run(key, value);
    }

    database
      .prepare('UPDATE portal_health SET auth_username = NULL, auth_password = NULL, session_cookies = NULL')
      .run();
    const updatePortalAuth = database.prepare(
      'UPDATE portal_health SET auth_username = ?, auth_password = ?, session_cookies = ? WHERE portal_id = ?'
    );
    for (const row of snapshot.portalAuth) {
      updatePortalAuth.run(row.auth_username, row.auth_password, row.session_cookies, row.portal_id);
    }
  })();
}

function toIsoUtc(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const normalized = trimmed.includes('T') ? trimmed : `${trimmed.replace(' ', 'T')}Z`;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** Notes that the operator changed something on this PC since its last Push or Pull (R-2, UP-9b). */
export function recordLocalDbChange(timestamp?: string, database: Database.Database = db): string {
  const iso = toIsoUtc(timestamp) ?? new Date().toISOString();
  database
    .prepare('INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)')
    .run(SYNC_LOCAL_LAST_CHANGED_AT_KEY, iso);
  return iso;
}

function readSetting(key: string, database: Database.Database): string | null {
  const row = database.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as
    { value: string | null } | undefined;
  return row?.value ?? null;
}

/**
 * The newest row time on this PC, whoever wrote it, scans and the app's own jobs included. It says whether there is
 * anything new to Push (UP-9b, U-1), never that the operator changed something.
 */
export function latestRowWriteMs(database: Database.Database = db): number {
  const times = [
    database.prepare('SELECT MAX(updated_at) AS ts FROM tenders'),
    database.prepare('SELECT MAX(updated_at) AS ts FROM tender_profile_state'),
    database.prepare('SELECT MAX(updated_at) AS ts FROM firm_facts'),
    database.prepare('SELECT MAX(updated_at) AS ts FROM knowledge_cards'),
    database.prepare('SELECT MAX(updated_at) AS ts FROM proposal_drafts'),
    database.prepare('SELECT MAX(updated_at) AS ts FROM clients'),
    database.prepare('SELECT MAX(decided_at) AS ts FROM triage_decisions'),
    database.prepare('SELECT MAX(created_at) AS ts FROM tender_found_via')
  ].map(statement => Date.parse(toIsoUtc((statement.get() as { ts: string | null }).ts) ?? '') || 0);
  return Math.max(0, ...times);
}

/** When this PC last pushed or pulled, 0 when it never has. */
export function lastSyncMs(database: Database.Database = db): number {
  return Math.max(
    Date.parse(readSetting('sync_last_push_at', database) ?? '') || 0,
    Date.parse(readSetting('sync_last_pull_at', database) ?? '') || 0
  );
}

/**
 * Once, on the first start with operator-only tracking: work done before the update (seen then only as row times)
 * is still reported as a local change until the next Push or Pull, so it is never replaced without asking.
 */
export function startOperatorChangeTracking(database: Database.Database = db): void {
  if (readSetting('sync_change_tracking', database)) return;
  const latest = latestRowWriteMs(database);
  if (latest > lastSyncMs(database)) recordLocalDbChange(new Date(latest).toISOString(), database);
  database
    .prepare('INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)')
    .run('sync_change_tracking', new Date().toISOString());
}

/** Tender, pipeline and Firm Vault counts for sync manifests, and when the operator last changed something here. */
export function getSyncSnapshotStats(database: Database.Database = db): SyncSnapshotStats {
  const count = (sql: string) => (database.prepare(sql).get() as { c: number } | undefined)?.c ?? 0;
  return {
    tenderCount: count(`SELECT COUNT(*) AS c FROM tenders WHERE COALESCE(ingestion_status, 'ready') != 'staging'`),
    activePipelineCount: count(
      `SELECT COUNT(*) AS c FROM tenders_ps AS tenders
       WHERE COALESCE(ingestion_status, 'ready') != 'staging'
         AND pipeline_status IN ('Under Review', 'Planned', 'Preparing Bid', 'Submitted')`
    ),
    vaultCardCount: count('SELECT COUNT(*) AS c FROM knowledge_cards'),
    // Only operator actions are recorded: the app's own work never counts (UP-9b).
    latestLocalWriteAt: toIsoUtc(readSetting(SYNC_LOCAL_LAST_CHANGED_AT_KEY, database))
  };
}
