import fs from 'fs';
import { getPktDateKey } from '../../../shared/pktDate.js';
import { DEFAULT_USD_TO_PKR_RATE } from '../../../shared/currency.js';
import { getChildSizesAsync, getPathSizeBytes, resolveSafeSubdir } from '../../domain/fileUtils.js';
import { db, DOSSIERS_DIR } from '../connection.js';
import { deleteTenders, NOT_FIT_REVIEW_SQL, NOT_STAGING_SQL } from './tenderLifecycleRepo.js';
import { getAppSetting, setAppSetting } from './appSettingsRepo.js';
import { countFilteredTenders } from './filteredTendersRepo.js';
import { passedInEveryProfileSql } from './profileStateRepo.js';
import { countReviewTenders, getFitEngine } from './tenderFitRepo.js';
import { getAiDailySpendCapUsd } from './aiConfigRepo.js';
import { getTodayCappedSpendUsd } from './aiUsageRepo.js';
import type { DesktopAlertSummary, KpiStats } from '../../../shared/types.js';
import type { CountRow } from '../rowTypes.js';
export { getAppSetting, setAppSetting, listAppSettingsWithPrefix } from './appSettingsRepo.js';
export { getAlertsDigest, getNewMatchIdsLast24h } from './digestRepo.js';
export {
  backupDatabase,
  listBackups,
  getLatestDailyBackupTimestamp,
  backupNow,
  rotateBackups,
  vacuumLiveDatabase,
  deleteSafetyBackup,
  BackupRestoreError,
  restoreBackupBundle,
  recoverInterruptedRestore,
  isRestoreInProgress
} from './backupRepo.js';
export { SAFETY_DIR, createSafetyBackup, pruneSafetyFolder, writeCompactBundle } from './backupCompactRepo.js';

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
const DEFAULT_TOAST_MIN_MATCH_SCORE = 80;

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
  // COUNT(*) OVER () is the full count before LIMIT, so each list and its total is one query.
  const highMatch = db
    .prepare(
      `SELECT id, title, match_score, COUNT(*) OVER () AS total FROM tenders_ps AS tenders
       WHERE ${NOT_STAGING_SQL}
         AND pipeline_status = 'New Opportunity'
         AND COALESCE(fit_review, 0) = 0
         AND COALESCE(viewed, 0) = 0
         AND COALESCE(match_score, 0) >= ?
         AND julianday(created_at) >= julianday('now', '-24 hours')
       ORDER BY match_score DESC, created_at DESC
       LIMIT 10`
    )
    .all(settings.minMatchScore) as { id: string; title: string; match_score: number | null; total: number }[];
  const urgent = db
    .prepare(
      `SELECT id, title, closing_date, COUNT(*) OVER () AS total FROM tenders_ps AS tenders
       WHERE ${NOT_STAGING_SQL}
         AND closing_date IS NOT NULL
         AND julianday(closing_date) > julianday('now')
         AND julianday(closing_date) <= julianday('now', '+24 hours')
         AND pipeline_status IN ('Under Review', 'Planned', 'Preparing Bid', 'Watching')
       ORDER BY julianday(closing_date) ASC
       LIMIT 10`
    )
    .all() as { id: string; title: string; closing_date: string; total: number }[];
  const unackCorrigenda = (
    db.prepare('SELECT COUNT(*) AS c FROM corrigendum_logs WHERE is_acknowledged = 0').get() as CountRow
  ).c;
  return {
    enabled: settings.enabled,
    minMatchScore: settings.minMatchScore,
    highMatchNewCount: highMatch[0]?.total ?? 0,
    urgent24hCount: urgent[0]?.total ?? 0,
    unacknowledgedCorrigendaCount: unackCorrigenda,
    highMatch: highMatch.map(r => ({ id: r.id, title: r.title, matchScore: Number(r.match_score ?? 0) })),
    urgent24h: urgent.map(r => ({ id: r.id, title: r.title, closingDate: r.closing_date }))
  };
}

export function getKpiStats() {
  // One pass per table. Staging rows (mid-ingest) are not counted until they are ready; julianday
  // handles both ISO 'T' and SQLite space date formats.
  const tenderCounts = db
    .prepare(
      `
    SELECT
      COALESCE(SUM(CASE WHEN ${NOT_STAGING_SQL} THEN 1 ELSE 0 END), 0) AS totalTracked,
      COALESCE(SUM(CASE WHEN ${NOT_STAGING_SQL}
        AND closing_date IS NOT NULL
        AND julianday(closing_date) > julianday('now')
        AND julianday(closing_date) <= julianday('now', '+3 days')
        AND pipeline_status IN ('New Opportunity', 'Watching', 'Under Review', 'Planned', 'Preparing Bid')
        AND ${NOT_FIT_REVIEW_SQL} THEN 1 ELSE 0 END), 0) AS closingSoon,
      COALESCE(SUM(CASE WHEN pipeline_status IN ('Under Review', 'Planned', 'Preparing Bid', 'Submitted')
        THEN 1 ELSE 0 END), 0) AS inPipeline,
      COALESCE(SUM(CASE WHEN ${NOT_STAGING_SQL}
        AND pipeline_status IN ('New Opportunity', 'Watching')
        AND COALESCE(viewed, 0) = 0
        AND ${NOT_FIT_REVIEW_SQL} THEN 1 ELSE 0 END), 0) AS unreadInbox
    FROM tenders_ps AS tenders
  `
    )
    .get() as { totalTracked: number; closingSoon: number; inPipeline: number; unreadInbox: number };

  const unackCorrigenda = (
    db.prepare('SELECT COUNT(*) as c FROM corrigendum_logs WHERE is_acknowledged = 0').get() as CountRow
  ).c;

  const portalCounts = db
    .prepare(
      `SELECT COUNT(*) AS totalPortals,
         COALESCE(SUM(CASE WHEN status = 'online' THEN 1 ELSE 0 END), 0) AS onlinePortals,
         COALESCE(SUM(CASE WHEN status = 'hitl_required' THEN 1 ELSE 0 END), 0) AS hitlRequiredCount
       FROM portal_health`
    )
    .get() as { totalPortals: number; onlinePortals: number; hitlRequiredCount: number };

  return {
    ...tenderCounts,
    unackCorrigenda,
    ...portalCounts,
    usdToPkrRate: getUsdToPkrRate(),
    filteredOut: countFilteredTenders(),
    fitCheck: { active: getFitEngine().state === 'ok', review: countReviewTenders() },
    aiSpend: getAiSpendStatus()
  };
}

/** Today's non-Claude AI spend against the daily cap; capReached means DeepSeek and Gemini features are paused until midnight PKT (F2-4, F2-25). */
function getAiSpendStatus(): NonNullable<KpiStats['aiSpend']> {
  const capUsd = getAiDailySpendCapUsd();
  const spentUsd = getTodayCappedSpendUsd();
  return { capUsd, spentUsd, capReached: capUsd > 0 && spentUsd >= capUsd };
}

/** Folder sizes under DOSSIERS_DIR, walked asynchronously and reused for a few minutes (DA-8). */
let storageSizeCache: { at: number; sizes: Map<string, number> } | null = null;
let storageSizeRefresh: Promise<void> | null = null;
const STORAGE_SIZE_TTL_MS = 5 * 60_000;

/** Re-walks the document folder once (concurrent callers share the walk). */
function refreshStorageSizes(): Promise<void> {
  storageSizeRefresh ??= getChildSizesAsync(DOSSIERS_DIR)
    .then(sizes => {
      storageSizeCache = { at: Date.now(), sizes };
    })
    .finally(() => {
      storageSizeRefresh = null;
    });
  return storageSizeRefresh;
}

/** Drops the cached folder sizes so the next read walks the folder again. */
function invalidateStorageSizes(): void {
  storageSizeCache = null;
}

export async function getStorageStats() {
  // The first read waits for the walk; later reads use the cached sizes and refresh in the background.
  if (!storageSizeCache) await refreshStorageSizes();
  else if (Date.now() - storageSizeCache.at > STORAGE_SIZE_TTL_MS) void refreshStorageSizes();
  const sizes = storageSizeCache?.sizes ?? new Map<string, number>();
  const passed = db.prepare(`SELECT id FROM tenders WHERE ${passedInEveryProfileSql('tenders')}`).all() as {
    id: string;
  }[];
  const passedBytes = passed.reduce((sum, t) => sum + (sizes.get(t.id) ?? 0), 0);
  const withDocs = db
    .prepare(`SELECT COUNT(*) AS n FROM tenders WHERE cached_dossiers IS NOT NULL AND cached_dossiers != '[]'`)
    .get() as { n: number };
  const awaitingScope = db
    .prepare(`SELECT COUNT(*) AS n FROM tenders WHERE ingestion_status = 'awaiting_scope'`)
    .get() as { n: number };
  return {
    total_bytes: [...sizes.values()].reduce((sum, n) => sum + n, 0),
    passed_bytes: passedBytes,
    passed_tenders: passed.length,
    tenders_with_documents: withDocs.n,
    awaiting_scope_count: awaitingScope ? awaitingScope.n : 0
  };
}

/** Deletes saved documents for Passed tenders only. Returns the bytes freed. */
export function pruneDossiersForPassed(): { freed_bytes: number; tenders: number } {
  const passed = db.prepare(`SELECT id FROM tenders WHERE ${passedInEveryProfileSql('tenders')}`).all() as {
    id: string;
  }[];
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
  if (count > 0) invalidateStorageSizes();
  return { freed_bytes: freed, tenders: count };
}

/**
 * Clear Tenders:
 * - unreviewedOnly = true: Preserves user-curated opportunities (Under Review, Planned, Preparing Bid, Submitted, Won) and bookmarks.
 * - unreviewedOnly = false: Complete factory wipe of all tenders.
 */
export function clearAllTenders(unreviewedOnly: boolean = false) {
  let ids: string[];
  if (unreviewedOnly) {
    const rows = db
      .prepare(
        `
      SELECT id FROM tenders WHERE NOT EXISTS (SELECT 1 FROM tender_profile_state s WHERE s.tender_id = tenders.id AND (s.stage NOT IN ('New Opportunity', 'Passed') OR s.is_starred = 1))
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
