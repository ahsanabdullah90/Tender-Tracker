import fs from 'fs';
import {
  DATA_DIR,
  QUICK_CHECK_KEY,
  getAiConnectionConfig,
  getAiDailySpendCapUsd,
  getAppSetting,
  getDocumentQueueBreakdown,
  getLatestDailyBackupTimestamp,
  getOldestWaitingDocumentJobAt,
  getTodayAiSpendUsd,
  isDailySpendCapReached,
  listClients,
  runQuickCheck,
  seedClients,
  setAppSetting
} from '../db/index.js';
import { AI_PROVIDER_IDS, AI_PROVIDER_LABELS } from '../../shared/aiTools.js';
import {
  deriveHealthReport,
  healthNoticeLine,
  type HealthNotice,
  type HealthReport,
  type QuickCheckResult
} from '../../shared/healthReport.js';
import { PPRA_PORTAL_IDS } from '../../shared/portalHealth.js';
import { getPktDateKey } from '../../shared/pktDate.js';
import { reportIgnoredError } from '../../shared/errors.js';
import { SYNC_LAST_PULL_AT_KEY, SYNC_LAST_PUSH_AT_KEY } from './onedriveSync.js';
import { buildPortalActivity } from './portalWatch.js';
import { readLastCrash } from './crashGuard.js';
import { readRestoreDrill } from './restoreDrill.js';

/**
 * UP-2: gathers the facts behind the Health page, runs the once-a-day database check and hands the tray at most one
 * red notice a day. The green/amber/red rules are in `shared/healthReport.ts`.
 */

const NOTICE_DAY_KEY = 'health_notice_day';
/** Start-up catch-up jobs (missed backup, first scan) get this long before anything red reaches the tray. */
const NOTICE_WARMUP_SECONDS = 10 * 60;
/** The tray polls up to every 10 seconds; the notice facts are gathered at most this often. */
const NOTICE_CACHE_MS = 10 * 60_000;

function readQuickCheck(): QuickCheckResult | null {
  const raw = getAppSetting(QUICK_CHECK_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<QuickCheckResult>;
    if (typeof parsed.at !== 'string' || typeof parsed.ok !== 'boolean') return null;
    return { at: parsed.at, ok: parsed.ok, detail: parsed.detail ?? null };
  } catch (err) {
    reportIgnoredError('HealthReport.quickCheck', err);
    return null;
  }
}

/**
 * Runs `PRAGMA quick_check` unless it already passed today (Pakistan time). A failure is saved only when a second run
 * fails too, and is checked again at the next call instead of the next day (H-1). Returns null when not due.
 */
export function runDailyQuickCheck(
  opts: { nowMs?: number; check?: () => { ok: boolean; detail: string | null } } = {}
): QuickCheckResult | null {
  const nowMs = opts.nowMs ?? Date.now();
  const last = readQuickCheck();
  if (last?.ok && getPktDateKey(last.at) === getPktDateKey(nowMs)) return null;
  const check = opts.check ?? runQuickCheck;
  const startedAt = performance.now();
  const first = check();
  const tookMs = Math.round(performance.now() - startedAt);
  console.log(`[Tender Tracker DB] Daily quick_check: ${first.ok ? 'ok' : 'failed'} in ${tookMs} ms.`);
  const result: QuickCheckResult = { at: new Date(nowMs).toISOString(), ...(first.ok ? first : check()) };
  if (!result.ok) console.error('[Tender Tracker DB] Daily quick_check found a problem:', result.detail);
  setAppSetting(QUICK_CHECK_KEY, JSON.stringify(result));
  return result;
}

function readDisk(): { freeBytes: number; totalBytes: number } | null {
  try {
    const s = fs.statfsSync(DATA_DIR);
    return { freeBytes: s.bavail * s.bsize, totalBytes: s.blocks * s.bsize };
  } catch (err) {
    reportIgnoredError('HealthReport.disk', err);
    return null;
  }
}

function latestOf(...times: (string | null)[]): string | null {
  return times.reduce<string | null>((best, t) => (t && (!best || Date.parse(t) > Date.parse(best)) ? t : best), null);
}

/** New clients are added first, so the quiet count does not wait for the Portals page to be opened. */
function readClients(nowMs: number): { total: number; quiet: string[] } | undefined {
  try {
    seedClients();
    const clients = listClients(nowMs);
    return { total: clients.length, quiet: clients.filter(c => c.quiet).map(c => c.name) };
  } catch (err) {
    reportIgnoredError('HealthReport.clients', err);
    return undefined;
  }
}

export function buildHealthReport(nowMs: number = Date.now()): HealthReport {
  const queue = getDocumentQueueBreakdown();
  return deriveHealthReport({
    nowMs,
    portals: buildPortalActivity(nowMs),
    keyPortalIds: PPRA_PORTAL_IDS,
    documents: {
      waiting: queue.pending,
      processing: queue.processing,
      failed: queue.failed,
      oldestWaitingAt: getOldestWaitingDocumentJobAt()
    },
    ai: {
      // Only whether a key exists leaves this function, never the key.
      connections: AI_PROVIDER_IDS.map(id => ({
        id,
        name: AI_PROVIDER_LABELS[id],
        hasKey: Boolean(getAiConnectionConfig(id).apiKey)
      })),
      spentTodayUsd: getTodayAiSpendUsd(),
      capUsd: getAiDailySpendCapUsd(),
      capReached: isDailySpendCapReached()
    },
    lastBackupAt: getLatestDailyBackupTimestamp(nowMs),
    lastSyncAt: latestOf(getAppSetting(SYNC_LAST_PUSH_AT_KEY), getAppSetting(SYNC_LAST_PULL_AT_KEY)),
    disk: readDisk(),
    quickCheck: readQuickCheck(),
    lastCrash: readLastCrash(),
    clients: readClients(nowMs),
    restoreDrill: readRestoreDrill()
  });
}

let noticeCache: { at: number; line: string | null } | null = null;

/** Today's red notice for the tray, or null when nothing is red, it was already shown today, or the app just started. */
export function getHealthNotice(
  opts: { nowMs?: number; uptimeSeconds?: number; report?: () => HealthReport } = {}
): HealthNotice | null {
  const nowMs = opts.nowMs ?? Date.now();
  if ((opts.uptimeSeconds ?? process.uptime()) < NOTICE_WARMUP_SECONDS) return null;
  const day = getPktDateKey(nowMs);
  if (getAppSetting(NOTICE_DAY_KEY) === day) return null;
  if (!noticeCache || Math.abs(nowMs - noticeCache.at) >= NOTICE_CACHE_MS) {
    noticeCache = { at: nowMs, line: healthNoticeLine((opts.report ?? (() => buildHealthReport(nowMs)))()) };
  }
  return noticeCache.line ? { day, line: noticeCache.line } : null;
}

/**
 * The tray claims the day before it shows the notice, and shows it only when the claim succeeds. The claim is saved,
 * so restarting the tray or the app cannot show a second one that day.
 */
export function claimHealthNotice(nowMs: number = Date.now()): boolean {
  const day = getPktDateKey(nowMs);
  if (getAppSetting(NOTICE_DAY_KEY) === day) return false;
  setAppSetting(NOTICE_DAY_KEY, day);
  return true;
}
