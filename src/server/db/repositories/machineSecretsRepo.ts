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

/** Records a meaningful local DB write timestamp for OneDrive sync change tracking (R-2). */
export function recordLocalDbChange(timestamp?: string, database: Database.Database = db): string {
  const iso = toIsoUtc(timestamp) ?? new Date().toISOString();
  database
    .prepare('INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)')
    .run(SYNC_LOCAL_LAST_CHANGED_AT_KEY, iso);
  return iso;
}

/** Summarizes tender, pipeline, Firm Vault counts, and latest local write timestamp for sync manifests. */
export function getSyncSnapshotStats(database: Database.Database = db): SyncSnapshotStats {
  const tenderCount =
    (
      database
        .prepare(`SELECT COUNT(*) AS c FROM tenders WHERE COALESCE(ingestion_status, 'ready') != 'staging'`)
        .get() as { c: number }
    )?.c ?? 0;

  const activePipelineCount =
    (
      database
        .prepare(
          `SELECT COUNT(*) AS c FROM tenders_ps AS tenders
           WHERE COALESCE(ingestion_status, 'ready') != 'staging'
             AND pipeline_status IN ('Under Review', 'Planned', 'Preparing Bid', 'Submitted')`
        )
        .get() as { c: number }
    )?.c ?? 0;

  const vaultCardCount = (database.prepare('SELECT COUNT(*) AS c FROM knowledge_cards').get() as { c: number })?.c ?? 0;

  const writeCandidates = [
    (
      database.prepare('SELECT value AS ts FROM app_settings WHERE key = ?').get(SYNC_LOCAL_LAST_CHANGED_AT_KEY) as
        { ts: string | null } | undefined
    )?.ts,
    (database.prepare('SELECT MAX(updated_at) AS ts FROM tenders').get() as { ts: string | null } | undefined)?.ts,
    // A fact typed into the register is a local change too (EX-1a).
    (database.prepare('SELECT MAX(updated_at) AS ts FROM firm_facts').get() as { ts: string | null } | undefined)?.ts,
    // A star, note or stage change is written to the profile's state row, not to `tenders` (P-5): count it as a local change.
    (
      database.prepare('SELECT MAX(updated_at) AS ts FROM tender_profile_state').get() as
        { ts: string | null } | undefined
    )?.ts,
    (database.prepare('SELECT MAX(decided_at) AS ts FROM triage_decisions').get() as { ts: string | null } | undefined)
      ?.ts,
    (database.prepare('SELECT MAX(updated_at) AS ts FROM knowledge_cards').get() as { ts: string | null } | undefined)
      ?.ts,
    (database.prepare('SELECT MAX(updated_at) AS ts FROM proposal_drafts').get() as { ts: string | null } | undefined)
      ?.ts,
    // EX-4a: the operator's answers about clients (sources, newspaper only, removed, "where did you find it?").
    (database.prepare('SELECT MAX(updated_at) AS ts FROM clients').get() as { ts: string | null } | undefined)?.ts,
    (database.prepare('SELECT MAX(created_at) AS ts FROM tender_found_via').get() as { ts: string | null } | undefined)
      ?.ts
  ];

  let latestMs = -1;
  let latestIso: string | null = null;
  for (const raw of writeCandidates) {
    const iso = toIsoUtc(raw);
    if (!iso) continue;
    const ms = Date.parse(iso);
    if (ms > latestMs) {
      latestMs = ms;
      latestIso = iso;
    }
  }

  return {
    tenderCount,
    activePipelineCount,
    vaultCardCount,
    latestLocalWriteAt: latestIso
  };
}
