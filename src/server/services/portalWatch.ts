import {
  getAppSetting,
  getLatestPortalScanRuns,
  getPortalHealthList,
  getPortalListingStats,
  getPortalLayoutFlags,
  emptyPortalListingStats,
  setAppSetting
} from '../db/index.js';
import {
  derivePortalHealth,
  type PortalActivity,
  type PortalHealthState,
  type PortalWatchEvent
} from '../../shared/portalHealth.js';
import { reportIgnoredError } from '../../shared/errors.js';

/**
 * Portal health view: the activity numbers and state of every tracked portal, and the change log
 * that turns a portal going Blocked, Quiet or "Layout changed?" into one tray toast and one digest line.
 */

const STATES_KEY = 'portal_watch_states';
const EVENTS_KEY = 'portal_watch_events';
const MAX_EVENTS = 30;
const ALERT_STATES: ReadonlySet<PortalHealthState> = new Set(['blocked', 'quiet', 'layout_changed']);

export function buildPortalActivity(nowMs: number = Date.now()): PortalActivity[] {
  const nowIso = new Date(nowMs).toISOString();
  const stats = getPortalListingStats(nowIso);
  const runs = getLatestPortalScanRuns();
  const layoutFlags = getPortalLayoutFlags();
  return getPortalHealthList().map(p => {
    const s = stats.get(p.portal_id) ?? emptyPortalListingStats();
    const run = runs.get(p.portal_id);
    const layout = layoutFlags.get(p.portal_id);
    const input = {
      portal_id: p.portal_id,
      category: p.category,
      status: p.status,
      last_scan_at: p.last_scan_at,
      last_success_at: p.last_success_at ?? null,
      consecutive_zero_yields: p.consecutive_zero_yields || 0,
      pages_scanned: p.pages_scanned ?? null,
      pages_available: p.pages_available ?? null,
      quiet_after_days: p.quiet_after_days ?? null,
      activeDays: s.activeDays,
      lastNewListingAt: s.lastNewListingAt,
      recentRelevantOpen: s.recentRelevantOpen,
      recentMissingDocuments: s.recentMissingDocuments,
      layout_changed_at: layout?.changedAt ?? null,
      layout_note: layout?.note ?? null
    };
    return {
      ...input,
      portal_name: p.portal_name,
      last_error_code: p.last_error_code ?? null,
      last_error_message: p.last_error_message,
      listedLastScan: run ? run.latest.listed_count : null,
      lastGoodScanAt: run?.lastGoodAt ?? p.last_success_at ?? null,
      newThisWeek: s.newThisWeek,
      relevantOpen: s.relevantOpen,
      relevantWithDocuments: s.relevantWithDocuments,
      failedDocuments: s.failedDocuments,
      retryingDocuments: s.retryingDocuments,
      noticeOnly: s.noticeOnly,
      needsSignIn: s.needsSignIn,
      health: derivePortalHealth(input, nowMs)
    };
  });
}

function readJson<T>(key: string, fallback: T): T {
  const raw = getAppSetting(key);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch (err) {
    reportIgnoredError(`portalWatch.read:${key}`, err);
    return fallback;
  }
}

/** Recent Blocked/Quiet changes, newest first (tray toast and digest). */
export function getPortalWatchEvents(sinceMs: number = 0): PortalWatchEvent[] {
  return readJson<PortalWatchEvent[]>(EVENTS_KEY, []).filter(e => Date.parse(e.at) >= sinceMs);
}

/**
 * Compares each portal's state with the last saved one (`portal_watch_states`) and logs one event
 * when a portal turns Blocked or Quiet. A portal first seen in such a state is logged too; staying
 * in it logs nothing more. Returns the new events.
 */
export function recordPortalWatchChanges(nowMs: number = Date.now()): PortalWatchEvent[] {
  const previous = readJson<Record<string, PortalHealthState>>(STATES_KEY, {});
  const next: Record<string, PortalHealthState> = {};
  const fresh: PortalWatchEvent[] = [];
  const at = new Date(nowMs).toISOString();
  for (const p of buildPortalActivity(nowMs)) {
    next[p.portal_id] = p.health.state;
    if (ALERT_STATES.has(p.health.state) && previous[p.portal_id] !== p.health.state) {
      fresh.push({
        id: `${p.portal_id}:${p.health.state}:${at}`,
        portal_id: p.portal_id,
        portal_name: p.portal_name,
        state: p.health.state,
        line: p.health.line,
        at
      });
    }
  }
  setAppSetting(STATES_KEY, JSON.stringify(next));
  if (fresh.length) {
    setAppSetting(EVENTS_KEY, JSON.stringify([...fresh, ...getPortalWatchEvents()].slice(0, MAX_EVENTS)));
  }
  return fresh;
}
