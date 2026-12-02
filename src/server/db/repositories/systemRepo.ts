import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { getPktDateKey } from '../../../shared/pktDate.js';
import { DEFAULT_USD_TO_PKR_RATE } from '../../../shared/currency.js';
import { getPathSizeBytes, resolveSafeSubdir } from '../../domain/fileUtils.js';
import {
  createFullBackupBundle,
  resolveInsideRoot,
  verifyBackupBundle,
  type VerifiedBackupBundle,
  type ZipEntry
} from '../../domain/zipArchive.js';
import { db, BACKUPS_DIR, DB_PATH, DOSSIERS_DIR, FIRM_VAULT_DIR, PROPOSALS_DIR } from '../connection.js';
import { deleteTenders, NOT_STAGING_SQL } from './tenderLifecycleRepo.js';
import { SECRET_SETTING_KEYS, openSecret, sealSecret } from '../secretCipher.js';
import { DigestAlertItem, DigestSummary, type DesktopAlertSummary } from '../../../shared/types.js';
import { asErrorLike, reportIgnoredError } from '../../../shared/errors.js';
import type { CountRow } from '../rowTypes.js';
import type { Tender } from '../../../shared/types.js';

export function getAppSetting(key: string): string | null {
  try {
    const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string } | undefined;
    const value = row?.value ?? null;
    return SECRET_SETTING_KEYS.has(key) ? openSecret(value) : value;
  } catch {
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

export function getGeminiApiKey(): string | null {
  const dbKey = getAppSetting('gemini_api_key');
  if (dbKey && dbKey.trim() && dbKey !== 'MY_GEMINI_API_KEY') {
    return dbKey.trim();
  }
  const envKey = process.env.GEMINI_API_KEY;
  if (envKey && envKey.trim() && envKey !== 'MY_GEMINI_API_KEY') {
    return envKey.trim();
  }
  return null;
}

export const DEFAULT_DEEPSEEK_BASE_URL = 'https://api.deepseek.com/v1';
export const DEFAULT_DEEPSEEK_MODEL = 'deepseek-chat';
export const DEFAULT_ANTHROPIC_BASE_URL = 'https://api.anthropic.com/v1';
export const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-4-20250514';

export function getDeepSeekApiKey(): string | null {
  const dbKey = getAppSetting('deepseek_api_key');
  if (dbKey && dbKey.trim() && dbKey !== 'MY_DEEPSEEK_API_KEY') {
    return dbKey.trim();
  }
  const envKey = process.env.DEEPSEEK_API_KEY;
  if (envKey && envKey.trim() && envKey !== 'MY_DEEPSEEK_API_KEY') {
    return envKey.trim();
  }
  const anthropicEnvKey = process.env.ANTHROPIC_API_KEY;
  if (anthropicEnvKey && anthropicEnvKey.trim() && anthropicEnvKey !== 'MY_ANTHROPIC_API_KEY') {
    return anthropicEnvKey.trim();
  }
  return null;
}

export function getDeepSeekConfig(): {
  apiKey: string | null;
  baseUrl: string;
  model: string;
} {
  const rawBaseUrl = getAppSetting('deepseek_base_url') || process.env.DEEPSEEK_BASE_URL || DEFAULT_DEEPSEEK_BASE_URL;
  const rawModel = getAppSetting('deepseek_model') || process.env.DEEPSEEK_MODEL || DEFAULT_DEEPSEEK_MODEL;
  return {
    apiKey: getDeepSeekApiKey(),
    baseUrl: rawBaseUrl.trim().replace(/\/+$/, ''),
    model: rawModel.trim() || DEFAULT_DEEPSEEK_MODEL
  };
}

/** Valid operator FX range for `usd_to_pkr_rate` (Upgrade 4.2). */
export const USD_TO_PKR_RATE_MIN = 1;
export const USD_TO_PKR_RATE_MAX = 10000;

/** USD→PKR rate used to value multilateral (USD) bids; falls back to `DEFAULT_USD_TO_PKR_RATE`. */
export function getUsdToPkrRate(): number {
  const raw = Number(getAppSetting('usd_to_pkr_rate'));
  return Number.isFinite(raw) && raw >= USD_TO_PKR_RATE_MIN && raw <= USD_TO_PKR_RATE_MAX
    ? raw
    : DEFAULT_USD_TO_PKR_RATE;
}

export function setUsdToPkrRate(rate: number | null): number {
  setAppSetting('usd_to_pkr_rate', rate === null ? null : String(rate));
  return getUsdToPkrRate();
}

/** Windows tray toast alert settings (Upgrade 4.3). */
export const TOAST_MIN_MATCH_SCORE_MIN = 50;
export const TOAST_MIN_MATCH_SCORE_MAX = 100;
export const DEFAULT_TOAST_MIN_MATCH_SCORE = 80;

export interface ToastAlertSettings {
  enabled: boolean;
  minMatchScore: number;
}

export function getToastAlertSettings(): ToastAlertSettings {
  const rawScore = Number(getAppSetting('toast_min_match_score'));
  const minMatchScore =
    Number.isInteger(rawScore) && rawScore >= TOAST_MIN_MATCH_SCORE_MIN && rawScore <= TOAST_MIN_MATCH_SCORE_MAX
      ? rawScore
      : DEFAULT_TOAST_MIN_MATCH_SCORE;
  // Opt-out: toasts are on unless the operator turns them off.
  return { enabled: getAppSetting('toast_alerts_enabled') !== 'false', minMatchScore };
}

export function updateToastAlertSettings(input: Partial<ToastAlertSettings>): ToastAlertSettings {
  if (input.enabled !== undefined) setAppSetting('toast_alerts_enabled', input.enabled ? 'true' : 'false');
  if (input.minMatchScore !== undefined) setAppSetting('toast_min_match_score', String(input.minMatchScore));
  return getToastAlertSettings();
}

/**
 * Scan-completion alert summary for the Windows tray toasts (Upgrade 4.3): unread Inbox tenders
 * found in the last 24h at or above `toast_min_match_score`, active tenders closing within 24h,
 * and unacknowledged corrigenda. Item lists carry tender IDs so the tray can dedupe per tender.
 */
export function getDesktopAlertSummary(): DesktopAlertSummary {
  const settings = getToastAlertSettings();
  const highMatch = db
    .prepare(
      `SELECT id, title, match_score FROM tenders
       WHERE ${NOT_STAGING_SQL}
         AND pipeline_status = 'New Opportunity'
         AND COALESCE(viewed, 0) = 0
         AND COALESCE(match_score, 0) >= ?
         AND julianday(created_at) >= julianday('now', '-24 hours')
       ORDER BY match_score DESC, created_at DESC
       LIMIT 10`
    )
    .all(settings.minMatchScore) as { id: string; title: string; match_score: number | null }[];
  const highMatchNewCount = (
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM tenders
         WHERE ${NOT_STAGING_SQL}
           AND pipeline_status = 'New Opportunity'
           AND COALESCE(viewed, 0) = 0
           AND COALESCE(match_score, 0) >= ?
           AND julianday(created_at) >= julianday('now', '-24 hours')`
      )
      .get(settings.minMatchScore) as CountRow
  ).c;
  const urgent = db
    .prepare(
      `SELECT id, title, closing_date FROM tenders
       WHERE ${NOT_STAGING_SQL}
         AND closing_date IS NOT NULL
         AND julianday(closing_date) > julianday('now')
         AND julianday(closing_date) <= julianday('now', '+24 hours')
         AND pipeline_status IN ('Under Review', 'Preparing Bid', 'Watching')
       ORDER BY julianday(closing_date) ASC
       LIMIT 10`
    )
    .all() as { id: string; title: string; closing_date: string }[];
  const urgentCount = (
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM tenders
         WHERE ${NOT_STAGING_SQL}
           AND closing_date IS NOT NULL
           AND julianday(closing_date) > julianday('now')
           AND julianday(closing_date) <= julianday('now', '+24 hours')
           AND pipeline_status IN ('Under Review', 'Preparing Bid', 'Watching')`
      )
      .get() as CountRow
  ).c;
  const unackCorrigenda = (
    db.prepare('SELECT COUNT(*) AS c FROM corrigendum_logs WHERE is_acknowledged = 0').get() as CountRow
  ).c;
  return {
    enabled: settings.enabled,
    minMatchScore: settings.minMatchScore,
    highMatchNewCount,
    urgent24hCount: urgentCount,
    unacknowledgedCorrigendaCount: unackCorrigenda,
    highMatch: highMatch.map(r => ({ id: r.id, title: r.title, matchScore: Number(r.match_score ?? 0) })),
    urgent24h: urgent.map(r => ({ id: r.id, title: r.title, closingDate: r.closing_date }))
  };
}

export function getKpiStats() {
  // Staging rows (mid-ingest) are not counted until they are ready.
  const totalTracked = (db.prepare(`SELECT COUNT(*) as c FROM tenders WHERE ${NOT_STAGING_SQL}`).get() as CountRow).c;

  // Accurate Julian-day comparison handles both ISO 'T' and SQLite space formats cleanly
  const closingSoon = (
    db
      .prepare(
        `
    SELECT COUNT(*) as c FROM tenders
    WHERE ${NOT_STAGING_SQL}
    AND closing_date IS NOT NULL
    AND julianday(closing_date) > julianday('now')
    AND julianday(closing_date) <= julianday('now', '+3 days')
    AND pipeline_status NOT IN ('Won', 'Lost', 'Passed')
  `
      )
      .get() as CountRow
  ).c;

  // In active pipeline
  const inPipeline = (
    db
      .prepare(
        `
    SELECT COUNT(*) as c FROM tenders 
    WHERE pipeline_status IN ('Under Review', 'Preparing Bid', 'Submitted')
  `
      )
      .get() as CountRow
  ).c;

  // Unread opportunities currently waiting in Inbox ('New Opportunity' / 'Watching')
  const unreadInbox = (
    db
      .prepare(
        `
    SELECT COUNT(*) as c FROM tenders
    WHERE ${NOT_STAGING_SQL}
    AND pipeline_status IN ('New Opportunity', 'Watching')
    AND COALESCE(viewed, 0) = 0
  `
      )
      .get() as CountRow
  ).c;

  // Unacknowledged corrigenda
  const unackCorrigenda = (
    db
      .prepare(
        `
    SELECT COUNT(*) as c FROM corrigendum_logs 
    WHERE is_acknowledged = 0
  `
      )
      .get() as CountRow
  ).c;

  // Portals online
  const totalPortals = (db.prepare('SELECT COUNT(*) as c FROM portal_health').get() as CountRow).c;
  const onlinePortals = (
    db.prepare("SELECT COUNT(*) as c FROM portal_health WHERE status = 'online'").get() as CountRow
  ).c;
  const hitlRequiredCount = (
    db.prepare("SELECT COUNT(*) as c FROM portal_health WHERE status = 'hitl_required'").get() as CountRow
  ).c;

  return {
    totalTracked,
    closingSoon,
    inPipeline,
    unreadInbox,
    unackCorrigenda,
    totalPortals,
    onlinePortals,
    hitlRequiredCount,
    usdToPkrRate: getUsdToPkrRate()
  };
}

/**
 * Proactive closing alerts & daily digest summary (Plan B).
 * Queries active non-Passed/non-Won/non-Lost tenders closing within `withinHours` (default 48h),
 * unacknowledged corrigenda, and new matches discovered in the last 24h.
 */
type ClosingDigestRow = Pick<
  Tender,
  | 'id'
  | 'reference_no'
  | 'title'
  | 'organization'
  | 'portal_id'
  | 'portal_name'
  | 'pipeline_status'
  | 'closing_date_formatted'
  | 'direct_url'
  | 'is_bookmarked'
> & { closing_date: string };

export function getAlertsDigest(withinHours: number = 48): DigestSummary {
  const safeHours = Math.max(1, Math.min(336, Math.floor(withinHours) || 48));
  const nowMs = Date.now();

  const closingRows = db
    .prepare(
      `
    SELECT id, reference_no, title, organization, portal_id, portal_name,
           pipeline_status, closing_date, closing_date_formatted, direct_url, is_bookmarked
    FROM tenders
    WHERE ${NOT_STAGING_SQL}
      AND closing_date IS NOT NULL
      AND julianday(closing_date) > julianday('now')
      AND julianday(closing_date) <= julianday('now', ?)
      AND pipeline_status NOT IN ('Won', 'Lost', 'Passed')
    ORDER BY julianday(closing_date) ASC
    LIMIT 50
  `
    )
    .all(`+${safeHours} hours`) as ClosingDigestRow[];

  const closingSoon: DigestAlertItem[] = closingRows.map(r => {
    const closeMs = new Date(r.closing_date).getTime();
    const hoursRemaining = Math.max(0, Math.round(((closeMs - nowMs) / 3600000) * 10) / 10);
    return {
      id: r.id,
      reference_no: r.reference_no ?? null,
      title: r.title,
      organization: r.organization,
      portal_id: r.portal_id,
      portal_name: r.portal_name,
      pipeline_status: r.pipeline_status,
      closing_date: r.closing_date,
      closing_date_formatted: r.closing_date_formatted || 'Not Available',
      hours_remaining: hoursRemaining,
      direct_url: r.direct_url,
      is_bookmarked: Number(r.is_bookmarked || 0)
    };
  });

  const unackCorrigendaCount =
    (
      db
        .prepare(
          `
    SELECT COUNT(*) as c FROM corrigendum_logs WHERE is_acknowledged = 0
  `
        )
        .get() as CountRow
    ).c || 0;

  const newMatchesLast24hCount =
    (
      db
        .prepare(
          `
    SELECT COUNT(*) as c FROM tenders
    WHERE ${NOT_STAGING_SQL}
      AND julianday(created_at) >= julianday('now', '-24 hours')
  `
        )
        .get() as CountRow
    ).c || 0;

  return {
    generatedAt: new Date(nowMs).toISOString(),
    withinHours: safeHours,
    closingSoonCount: closingSoon.length,
    closingSoon,
    unacknowledgedCorrigendaCount: unackCorrigendaCount,
    newMatchesLast24hCount
  };
}

export interface DigestSmtpSettings {
  enabled: boolean;
  host: string;
  port: number;
  secure: boolean;
  user: string;
  hasPassword: boolean;
  from: string;
  to: string;
}

export interface DigestSmtpRuntimeConfig {
  enabled: boolean;
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
  to: string;
}

export interface DigestSettings {
  enabled: boolean;
  webhookUrl: string;
  withinHours: number;
  lastSentDatePkt: string | null;
  smtp: DigestSmtpSettings;
}

export interface UpdateDigestSettingsInput {
  enabled?: boolean;
  webhookUrl?: string;
  withinHours?: number;
  smtp?: Partial<{
    enabled: boolean;
    host: string;
    port: number;
    secure: boolean;
    user: string;
    pass: string | null;
    clearPassword: boolean;
    from: string;
    to: string;
  }>;
}

function clampSmtpPort(raw: unknown): number {
  const num = Number(raw);
  if (Number.isInteger(num) && num >= 1 && num <= 65535) return num;
  return 587;
}

/**
 * Returns full SMTP runtime configuration including stored password (for internal
 * scheduler/route delivery only — never serialize `pass` to HTTP responses).
 */
export function getDigestSmtpRuntimeConfig(): DigestSmtpRuntimeConfig {
  const enabled = getAppSetting('digest_smtp_enabled') === 'true';
  const host = (getAppSetting('digest_smtp_host') ?? process.env.SMTP_HOST ?? '').trim();
  const portRaw = getAppSetting('digest_smtp_port') ?? process.env.SMTP_PORT ?? '587';
  const port = clampSmtpPort(portRaw);
  const secureSetting = getAppSetting('digest_smtp_secure') ?? process.env.SMTP_SECURE;
  const secure =
    secureSetting !== null && secureSetting !== undefined
      ? secureSetting.trim().toLowerCase() === 'true'
      : port === 465;
  const user = (getAppSetting('digest_smtp_user') ?? process.env.SMTP_USER ?? '').trim();
  const pass = (getAppSetting('digest_smtp_pass') ?? process.env.SMTP_PASS ?? '').trim();
  const from = (getAppSetting('digest_smtp_from') ?? process.env.SMTP_FROM ?? user).trim();
  const to = (getAppSetting('digest_smtp_to') ?? process.env.SMTP_TO ?? '').trim();
  return { enabled, host, port, secure, user, pass, from, to };
}

export function getDigestSettings(): DigestSettings {
  const enabled = getAppSetting('digest_enabled') === 'true';
  const webhookUrl = getAppSetting('digest_webhook_url') || '';
  const hoursRaw = Number(getAppSetting('digest_within_hours') || '48');
  const withinHours = Number.isFinite(hoursRaw) && hoursRaw >= 1 && hoursRaw <= 336 ? Math.floor(hoursRaw) : 48;
  const lastSentDatePkt = getAppSetting('last_digest_sent_at');
  const runtimeSmtp = getDigestSmtpRuntimeConfig();
  return {
    enabled,
    webhookUrl,
    withinHours,
    lastSentDatePkt,
    smtp: {
      enabled: runtimeSmtp.enabled,
      host: runtimeSmtp.host,
      port: runtimeSmtp.port,
      secure: runtimeSmtp.secure,
      user: runtimeSmtp.user,
      hasPassword: Boolean(runtimeSmtp.pass),
      from: runtimeSmtp.from,
      to: runtimeSmtp.to
    }
  };
}

export function updateDigestSettings(input: UpdateDigestSettingsInput): DigestSettings {
  if (input.enabled !== undefined) {
    setAppSetting('digest_enabled', input.enabled ? 'true' : 'false');
  }
  if (input.webhookUrl !== undefined) {
    setAppSetting('digest_webhook_url', input.webhookUrl.trim() || null);
  }
  if (input.withinHours !== undefined) {
    const clamped = Math.max(1, Math.min(336, Math.floor(Number(input.withinHours) || 48)));
    setAppSetting('digest_within_hours', String(clamped));
  }
  if (input.smtp) {
    const s = input.smtp;
    if (s.enabled !== undefined) {
      setAppSetting('digest_smtp_enabled', s.enabled ? 'true' : 'false');
    }
    if (s.host !== undefined) {
      setAppSetting('digest_smtp_host', s.host.trim() || null);
    }
    if (s.port !== undefined) {
      setAppSetting('digest_smtp_port', String(clampSmtpPort(s.port)));
    }
    if (s.secure !== undefined) {
      setAppSetting('digest_smtp_secure', s.secure ? 'true' : 'false');
    }
    if (s.user !== undefined) {
      setAppSetting('digest_smtp_user', s.user.trim() || null);
    }
    if (s.clearPassword === true || s.pass === null) {
      setAppSetting('digest_smtp_pass', null);
    } else if (typeof s.pass === 'string' && s.pass.trim().length > 0) {
      setAppSetting('digest_smtp_pass', s.pass.trim());
    }
    if (s.from !== undefined) {
      setAppSetting('digest_smtp_from', s.from.trim() || null);
    }
    if (s.to !== undefined) {
      setAppSetting('digest_smtp_to', s.to.trim() || null);
    }
  }
  return getDigestSettings();
}

export async function backupDatabase(): Promise<{
  success: boolean;
  path?: string;
  bundlePath?: string;
  skipped?: boolean;
}> {
  const timestamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 8);
  const backupPath = path.resolve(BACKUPS_DIR, `tender_tracker_${timestamp}.db`);
  const bundlePath = path.resolve(BACKUPS_DIR, `tender_tracker_${timestamp}_bundle.zip`);

  // Skip if today's backup already exists
  if (fs.existsSync(backupPath)) {
    return { success: true, path: backupPath, ...(fs.existsSync(bundlePath) ? { bundlePath } : {}), skipped: true };
  }

  try {
    await db.backup(backupPath);
    console.log(`[Tender Tracker DB] Daily backup generated: ${backupPath}`);
    try {
      createFullBackupBundle({
        dbBackupPath: backupPath,
        firmVaultDir: FIRM_VAULT_DIR,
        proposalsDir: PROPOSALS_DIR,
        destZipPath: bundlePath
      });
    } catch (bundleErrCaught) {
      const bundleErr = asErrorLike(bundleErrCaught);
      console.warn('[Tender Tracker DB] Backup bundle note:', bundleErr?.message || String(bundleErr));
    }

    // Prune backups older than 15 days
    const files = fs.readdirSync(BACKUPS_DIR);
    const now = Date.now();
    for (const f of files) {
      if (!/\.(?:db|sqlite|zip)$/i.test(f)) continue;
      const filePath = path.resolve(BACKUPS_DIR, f);
      const stat = fs.statSync(filePath);
      if (stat.isFile() && now - stat.mtimeMs > 15 * 24 * 60 * 60 * 1000) {
        fs.unlinkSync(filePath);
      }
    }
    return { success: true, path: backupPath, ...(fs.existsSync(bundlePath) ? { bundlePath } : {}) };
  } catch (err) {
    console.error('Database backup failed:', err);
    return { success: false };
  }
}

export interface BackupInfo {
  name: string;
  created_at: string;
  size_bytes: number;
  bundle_name?: string;
}

export function listBackups(): BackupInfo[] {
  return fs
    .readdirSync(BACKUPS_DIR)
    .filter(f => f.endsWith('.db') || f.endsWith('.zip'))
    .map(name => {
      const stat = fs.statSync(path.resolve(BACKUPS_DIR, name));
      return { name, created_at: stat.mtime.toISOString(), size_bytes: stat.size };
    })
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

/** On-demand backup. Unlike the daily one, it never skips and keeps its own file name + full Vault/Proposal bundle. */
export async function backupNow(): Promise<BackupInfo | null> {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
  const name = `tender_tracker_${stamp}_manual.db`;
  const dbPath = path.resolve(BACKUPS_DIR, name);
  const bundleName = `tender_tracker_${stamp}_manual_bundle.zip`;
  const bundlePath = path.resolve(BACKUPS_DIR, bundleName);
  try {
    await db.backup(dbPath);
    try {
      createFullBackupBundle({
        dbBackupPath: dbPath,
        firmVaultDir: FIRM_VAULT_DIR,
        proposalsDir: PROPOSALS_DIR,
        destZipPath: bundlePath
      });
    } catch (bundleErrCaught) {
      const bundleErr = asErrorLike(bundleErrCaught);
      console.warn('[Tender Tracker DB] Manual bundle note:', bundleErr?.message || String(bundleErr));
    }
    const entry = listBackups().find(b => b.name === name) ?? null;
    if (!entry) return null;
    return fs.existsSync(bundlePath) ? { ...entry, bundle_name: bundleName } : entry;
  } catch (err) {
    console.error('Manual backup failed:', err);
    return null;
  }
}

export interface RestoreBackupResult {
  restoredFrom: string;
  safetyBackup: string;
  safetyBundle: string | null;
  vaultFiles: number;
  proposalFiles: number;
  manifestCreatedAt: string | null;
}

/** Raised for operator-correctable restore failures (corrupt/tampered bundle) → HTTP 400. */
export class BackupRestoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackupRestoreError';
  }
}

let restoreInProgress = false;

function writeEntriesUnder(root: string, prefix: string, entries: ZipEntry[]): void {
  fs.mkdirSync(root, { recursive: true });
  for (const entry of entries) {
    const rel = entry.path.slice(prefix.length);
    const target = resolveInsideRoot(root, rel);
    if (!target) throw new BackupRestoreError(`Unsafe entry path rejected: ${entry.path}`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, entry.data);
  }
}

/** Copies `srcDbPath` over the live database through the SQLite online-backup API (WAL-safe). */
async function overwriteLiveDatabase(srcDbPath: string): Promise<void> {
  const src = new Database(srcDbPath, { readonly: true, fileMustExist: true });
  try {
    await src.backup(DB_PATH);
  } finally {
    src.close();
  }
}

function swapDirectory(liveDir: string, stagedDir: string, parkedDir: string): void {
  if (fs.existsSync(liveDir)) fs.renameSync(liveDir, parkedDir);
  fs.renameSync(stagedDir, liveDir);
}

function unswapDirectory(liveDir: string, parkedDir: string): void {
  if (fs.existsSync(parkedDir)) {
    fs.rmSync(liveDir, { recursive: true, force: true });
    fs.renameSync(parkedDir, liveDir);
  }
}

/**
 * One-click restore from a verified `*_bundle.zip` (Upgrade 4.1).
 *
 * 1. Verifies CRC-32, the SHA-256 manifest and Zip-Slip safety before touching live data.
 * 2. Stages every file in a temp folder under `data/backups/` and runs `PRAGMA integrity_check`.
 * 3. Takes a `pre_restore` safety `.db` + `_bundle.zip` of the current state.
 * 4. Swaps `firm-vault/` and `proposals/` by directory rename and copies the database over the live
 *    connection with the SQLite backup API, then runs `postRestore` (schema migrations).
 * 5. On any failure after step 3 the directories are swapped back and the safety database re-applied.
 */
export async function restoreBackupBundle(
  bundleName: string,
  opts: { postRestore?: () => void; bundlePath?: string } = {}
): Promise<RestoreBackupResult> {
  if (restoreInProgress) throw new BackupRestoreError('Another restore is already running');
  restoreInProgress = true;
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
  const stagingRoot = path.resolve(BACKUPS_DIR, `.restore-staging-${stamp}-${process.pid}`);
  try {
    const zipPath = opts.bundlePath ?? path.resolve(BACKUPS_DIR, bundleName);
    let verified: VerifiedBackupBundle;
    try {
      verified = verifyBackupBundle(zipPath);
    } catch (errCaught) {
      throw new BackupRestoreError(asErrorLike(errCaught)?.message || 'Backup bundle failed verification');
    }

    // 2. Stage
    fs.mkdirSync(stagingRoot, { recursive: true });
    const stagedDb = path.resolve(stagingRoot, 'restore.db');
    fs.writeFileSync(stagedDb, verified.database.data);
    const stagedVault = path.resolve(stagingRoot, 'firm-vault');
    const stagedProposals = path.resolve(stagingRoot, 'proposals');
    writeEntriesUnder(stagedVault, 'firm-vault/', verified.vaultFiles);
    writeEntriesUnder(stagedProposals, 'proposals/', verified.proposalFiles);

    const probe = new Database(stagedDb, { readonly: true, fileMustExist: true });
    try {
      const check = probe.pragma('integrity_check', { simple: true });
      if (check !== 'ok') throw new BackupRestoreError('Bundle database failed SQLite integrity_check');
      const hasTenders = probe.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tenders'").get();
      if (!hasTenders) throw new BackupRestoreError('Bundle database is not a Tender Tracker database');
    } catch (errCaught) {
      if (errCaught instanceof BackupRestoreError) throw errCaught;
      throw new BackupRestoreError('Bundle database could not be opened');
    } finally {
      probe.close();
    }

    // 3. Safety snapshot of the current state
    const safetyName = `tender_tracker_${stamp}_pre_restore.db`;
    const safetyPath = path.resolve(BACKUPS_DIR, safetyName);
    const safetyBundleName = `tender_tracker_${stamp}_pre_restore_bundle.zip`;
    await db.backup(safetyPath);
    let safetyBundle: string | null = safetyBundleName;
    try {
      createFullBackupBundle({
        dbBackupPath: safetyPath,
        firmVaultDir: FIRM_VAULT_DIR,
        proposalsDir: PROPOSALS_DIR,
        destZipPath: path.resolve(BACKUPS_DIR, safetyBundleName)
      });
    } catch (errCaught) {
      safetyBundle = null;
      reportIgnoredError('BackupRestore', errCaught);
    }

    // 4. Swap
    const parkedVault = path.resolve(stagingRoot, 'previous-firm-vault');
    const parkedProposals = path.resolve(stagingRoot, 'previous-proposals');
    let vaultSwapped = false;
    let proposalsSwapped = false;
    let dbTouched = false;
    try {
      swapDirectory(FIRM_VAULT_DIR, stagedVault, parkedVault);
      vaultSwapped = true;
      swapDirectory(PROPOSALS_DIR, stagedProposals, parkedProposals);
      proposalsSwapped = true;
      dbTouched = true;
      await overwriteLiveDatabase(stagedDb);
      opts.postRestore?.();
    } catch (errCaught) {
      // 5. Roll back
      try {
        if (dbTouched) await overwriteLiveDatabase(safetyPath);
        if (proposalsSwapped) unswapDirectory(PROPOSALS_DIR, parkedProposals);
        if (vaultSwapped) unswapDirectory(FIRM_VAULT_DIR, parkedVault);
      } catch (rollbackErr) {
        reportIgnoredError('BackupRestore', rollbackErr);
      }
      throw errCaught;
    }

    console.log(`[Tender Tracker DB] Restored from ${path.basename(zipPath)} (safety copy: ${safetyName})`);
    return {
      restoredFrom: path.basename(zipPath),
      safetyBackup: safetyName,
      safetyBundle,
      vaultFiles: verified.vaultFiles.length,
      proposalFiles: verified.proposalFiles.length,
      manifestCreatedAt: verified.manifest.createdAt ?? null
    };
  } finally {
    restoreInProgress = false;
    try {
      fs.rmSync(stagingRoot, { recursive: true, force: true });
    } catch (errCaught) {
      reportIgnoredError('BackupRestore', errCaught);
    }
  }
}

export function getStorageStats() {
  const passed = db.prepare(`SELECT id FROM tenders WHERE pipeline_status = 'Passed'`).all() as { id: string }[];
  const passedBytes = passed.reduce((sum, t) => sum + getPathSizeBytes(path.resolve(DOSSIERS_DIR, t.id)), 0);
  const withDocs = db
    .prepare(`SELECT COUNT(*) AS n FROM tenders WHERE cached_dossiers IS NOT NULL AND cached_dossiers != '[]'`)
    .get() as { n: number };
  const awaitingScope = db
    .prepare(`SELECT COUNT(*) AS n FROM tenders WHERE ingestion_status = 'awaiting_scope'`)
    .get() as { n: number };
  return {
    total_bytes: getPathSizeBytes(DOSSIERS_DIR),
    passed_bytes: passedBytes,
    passed_tenders: passed.length,
    tenders_with_documents: withDocs.n,
    awaiting_scope_count: awaitingScope ? awaitingScope.n : 0
  };
}

/** Deletes saved documents for Passed tenders only. Returns the bytes freed. */
export function pruneDossiersForPassed(): { freed_bytes: number; tenders: number } {
  const passed = db.prepare(`SELECT id FROM tenders WHERE pipeline_status = 'Passed'`).all() as { id: string }[];
  let freed = 0;
  let count = 0;
  for (const { id } of passed) {
    const dir = resolveSafeSubdir(DOSSIERS_DIR, id);
    if (!dir || !fs.existsSync(dir)) continue;
    freed += getPathSizeBytes(dir);
    fs.rmSync(dir, { recursive: true, force: true });
    db.prepare(
      `UPDATE tenders SET cached_dossiers = '[]', slimmed_at = COALESCE(slimmed_at, CURRENT_TIMESTAMP) WHERE id = ?`
    ).run(id);
    count++;
  }
  return { freed_bytes: freed, tenders: count };
}

/**
 * Clear Tenders:
 * - unreviewedOnly = true: Preserves user-curated opportunities (Under Review, Preparing Bid, Submitted, Won) and bookmarks.
 * - unreviewedOnly = false: Complete factory wipe of all tenders.
 */
export function clearAllTenders(unreviewedOnly: boolean = false) {
  let ids: string[];
  if (unreviewedOnly) {
    const rows = db
      .prepare(
        `
      SELECT id FROM tenders WHERE pipeline_status IN ('New Opportunity', 'Passed') AND is_bookmarked = 0
    `
      )
      .all() as { id: string }[];
    ids = rows.map(r => r.id);
  } else {
    const rows = db.prepare('SELECT id FROM tenders').all() as { id: string }[];
    ids = rows.map(r => r.id);
  }

  deleteTenders(ids, 'user');
  if (!unreviewedOnly) {
    db.prepare('DELETE FROM deleted_tenders').run();
  }
  return true;
}

/**
 * Deletes daily Gemini Vision call counter rows in app_settings (`ingest_vision_calls_YYYY-MM-DD`)
 * older than `keepDays` days (docs/14 P2-7).
 */
export function pruneOldDailyVisionCounters(keepDays: number = 7): number {
  try {
    const cutoffDay = getPktDateKey(Date.now() - Math.max(1, keepDays) * 86400000);
    // Vision counters: ingest_vision_calls_YYYY-MM-DD; AI text counters: ingest_ai_text_calls_YYYY-MM-DD.
    return db
      .prepare(
        `
      DELETE FROM app_settings
      WHERE (key LIKE 'ingest_vision_calls_20%' OR key LIKE 'ingest_ai_text_calls_20%')
        AND substr(key, -10) < ?
    `
      )
      .run(cutoffDay).changes;
  } catch {
    return 0;
  }
}
