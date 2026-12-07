import fs from 'fs';
import path from 'path';
import { getPktDateKey } from '../../../shared/pktDate.js';
import { DEFAULT_USD_TO_PKR_RATE } from '../../../shared/currency.js';
import { CLAUDE_DEFAULT_MODEL } from '../../../shared/aiTools.js';
import { getPathSizeBytes, resolveSafeSubdir } from '../../domain/fileUtils.js';
import { db, DOSSIERS_DIR } from '../connection.js';
import { deleteTenders, NOT_STAGING_SQL } from './tenderLifecycleRepo.js';
import { getAppSetting, setAppSetting } from './appSettingsRepo.js';
import { countFilteredTenders } from './filteredTendersRepo.js';
import type { DesktopAlertSummary } from '../../../shared/types.js';
import type { CountRow } from '../rowTypes.js';
export { getAppSetting, setAppSetting, listAppSettingsWithPrefix } from './appSettingsRepo.js';
export {
  getAlertsDigest,
  type DigestSmtpSettings,
  type DigestSmtpRuntimeConfig,
  type DigestSettings,
  type UpdateDigestSettingsInput,
  getDigestSmtpRuntimeConfig,
  getDigestSettings,
  updateDigestSettings
} from './digestRepo.js';
export {
  backupDatabase,
  type BackupInfo,
  listBackups,
  backupNow,
  type RestoreBackupResult,
  BackupRestoreError,
  restoreBackupBundle
} from './backupRepo.js';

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
export const DEFAULT_DEEPSEEK_MODEL = 'deepseek-flash';
export const DEFAULT_OPENCODE_GO_BASE_URL = 'https://opencode.ai/zen/go/v1';
export const DEFAULT_ANTHROPIC_BASE_URL = 'https://api.anthropic.com/v1';
export const DEFAULT_ANTHROPIC_MODEL = CLAUDE_DEFAULT_MODEL;

function usableKey(value: string | null | undefined, placeholder: string): string | null {
  return value && value.trim() && value !== placeholder ? value.trim() : null;
}

function getTextAiBaseUrl(): string {
  const raw = getAppSetting('deepseek_base_url') || process.env.DEEPSEEK_BASE_URL || DEFAULT_DEEPSEEK_BASE_URL;
  return raw.trim().replace(/\/+$/, '');
}

/** True when the shared Text AI engine itself points at Anthropic (the pre-dedicated-key way to use Claude). */
export function isTextAiEngineAnthropic(): boolean {
  return getTextAiBaseUrl().toLowerCase().includes('anthropic.com');
}

export function getDeepSeekApiKey(): string | null {
  const own =
    usableKey(getAppSetting('deepseek_api_key'), 'MY_DEEPSEEK_API_KEY') ??
    usableKey(process.env.DEEPSEEK_API_KEY, 'MY_DEEPSEEK_API_KEY');
  if (own) return own;
  // ANTHROPIC_API_KEY fills the shared slot only when that engine is Anthropic, so it is never sent to DeepSeek.
  return isTextAiEngineAnthropic() ? usableKey(process.env.ANTHROPIC_API_KEY, 'MY_ANTHROPIC_API_KEY') : null;
}

export function getDeepSeekConfig(): {
  apiKey: string | null;
  baseUrl: string;
  model: string;
} {
  const rawModel = getAppSetting('deepseek_model') || process.env.DEEPSEEK_MODEL || DEFAULT_DEEPSEEK_MODEL;
  return {
    apiKey: getDeepSeekApiKey(),
    baseUrl: getTextAiBaseUrl(),
    model: rawModel.trim() || DEFAULT_DEEPSEEK_MODEL
  };
}

/** Where the Claude key comes from: its own sealed setting, the legacy Anthropic Text AI engine, or the env. */
export type AnthropicKeySource = 'own' | 'text_ai' | 'env' | null;

export interface AnthropicConfig {
  apiKey: string | null;
  keySource: AnthropicKeySource;
  baseUrl: string;
  model: string;
}

/**
 * Dedicated Anthropic Claude key (`anthropic_api_key`, sealed) and model (`anthropic_model`).
 * Back-compat: with no own key, a Text AI engine already pointed at api.anthropic.com lends its key,
 * then `ANTHROPIC_API_KEY` is used.
 */
export function getAnthropicConfig(): AnthropicConfig {
  const model = (getAppSetting('anthropic_model') || '').trim() || DEFAULT_ANTHROPIC_MODEL;
  const base = { baseUrl: DEFAULT_ANTHROPIC_BASE_URL, model };
  const own = usableKey(getAppSetting('anthropic_api_key'), 'MY_ANTHROPIC_API_KEY');
  if (own) return { ...base, apiKey: own, keySource: 'own' };
  const legacy = isTextAiEngineAnthropic() ? usableKey(getAppSetting('deepseek_api_key'), 'MY_DEEPSEEK_API_KEY') : null;
  if (legacy) return { ...base, apiKey: legacy, keySource: 'text_ai' };
  const env = usableKey(process.env.ANTHROPIC_API_KEY, 'MY_ANTHROPIC_API_KEY');
  return { ...base, apiKey: env, keySource: env ? 'env' : null };
}

export function setAnthropicConfig(input: { apiKey?: string | null; model?: string | null }): AnthropicConfig {
  if (input.apiKey !== undefined) setAppSetting('anthropic_api_key', input.apiKey?.trim() || null);
  if (input.model !== undefined) setAppSetting('anthropic_model', input.model?.trim().slice(0, 160) || null);
  return getAnthropicConfig();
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
    usdToPkrRate: getUsdToPkrRate(),
    filteredOut: countFilteredTenders()
  };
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
    db.prepare("DELETE FROM app_settings WHERE key = 'domain_tracks_user_cleared'").run();
  }
  return true;
}

/**
 * Deletes daily AI/Vision counter rows in app_settings (`ingest_vision_calls_YYYY-MM-DD`,
 * `ingest_ai_text_calls_YYYY-MM-DD`, `ai_keyword_calls_YYYY-MM-DD`) older than `keepDays` days
 * (docs/14 P2-7).
 */
export function pruneOldDailyVisionCounters(keepDays: number = 7): number {
  try {
    const cutoffDay = getPktDateKey(Date.now() - Math.max(1, keepDays) * 86400000);
    // Vision: ingest_vision_calls_YYYY-MM-DD; AI text: ingest_ai_text_calls_YYYY-MM-DD; keyword: ai_keyword_calls_YYYY-MM-DD.
    // Matching `_20%` keeps config/cache keys such as `ai_keyword_calls_per_day` and `ai_keyword_cache:*` untouched.
    return db
      .prepare(
        `
      DELETE FROM app_settings
      WHERE (
        key LIKE 'ingest_vision_calls_20%'
        OR key LIKE 'ingest_ai_text_calls_20%'
        OR key LIKE 'ai_keyword_calls_20%'
      )
        AND substr(key, -10) < ?
    `
      )
      .run(cutoffDay).changes;
  } catch {
    return 0;
  }
}
