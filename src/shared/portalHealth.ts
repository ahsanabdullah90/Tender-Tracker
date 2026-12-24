/**
 * Portal health ("is this portal still bringing tenders in?"): the activity numbers the server
 * gathers per portal (GET /api/portals/activity) and the pure rules that turn them into one state.
 * Shared by the Inbox "By portal" tiles, the Portals page, the Today "Portal watch" line and the
 * server's change alerts, so every screen agrees.
 */
import { getPktDateKey } from './pktDate.js';

export type PortalHealthState =
  | 'not_checked'
  | 'blocked'
  | 'page_empty'
  | 'layout_changed'
  | 'incomplete'
  | 'documents_failing'
  | 'quiet'
  | 'healthy';

export type PortalHealthTone = 'danger' | 'warn' | 'muted' | 'ok';

export interface PortalScanRun {
  portal_id: string;
  started_at: string;
  finished_at: string;
  outcome: 'ok' | 'blocked' | 'hitl' | 'error' | 'empty';
  error_code: string | null;
  listed_count: number;
  new_count: number;
  relevant_count: number;
  filtered_count: number;
  pages_read: number;
  pages_available: number | null;
  duration_ms: number;
  used_ai_fallback: boolean;
  /** Listings of the scan with a closing date, a reference and a document link (UP-3); null = not measured. */
  with_date_count?: number | null;
  with_ref_count?: number | null;
  with_doc_count?: number | null;
}

/** Everything the health rules read about one portal. */
export interface PortalActivityInput {
  portal_id: string;
  category: string;
  status: string;
  last_scan_at: string | null;
  last_success_at: string | null;
  consecutive_zero_yields: number;
  pages_scanned: number | null;
  pages_available: number | null;
  quiet_after_days: number | null;
  /** First-seen listing days (PKT `YYYY-MM-DD`) in the last 60 days, tenders and filtered-out alike. */
  activeDays: string[];
  lastNewListingAt: string | null;
  recentRelevantOpen: number;
  recentMissingDocuments: number;
  /** UP-3: when the drift alarm raised "Layout changed?" and what fell (null = no alarm). */
  layout_changed_at?: string | null;
  layout_note?: string | null;
}

export interface PortalHealthVerdict {
  state: PortalHealthState;
  tone: PortalHealthTone;
  /** Short chip label, e.g. "Quiet". */
  label: string;
  /** One status line, e.g. "Quiet for 9 days (usually 2)". */
  line: string;
  quietAfterDays: number;
  usualGapDays: number | null;
}

export interface PortalActivity extends PortalActivityInput {
  portal_name: string;
  last_error_code: string | null;
  last_error_message: string | null;
  listedLastScan: number | null;
  lastGoodScanAt: string | null;
  newThisWeek: number;
  relevantOpen: number;
  relevantWithDocuments: number;
  /** Open relevant tenders whose documents failed, whose portal published no files, or that need a portal sign-in. */
  failedDocuments: number;
  retryingDocuments: number;
  noticeOnly: number;
  needsSignIn: number;
  health: PortalHealthVerdict;
}

/** A portal turning Blocked or Quiet, logged once per change (tray toast, digest line). */
export interface PortalWatchEvent {
  id: string;
  portal_id: string;
  portal_name: string;
  state: PortalHealthState;
  line: string;
  at: string;
}

/** The eight statutory PPRA boards: listed first, and the only ones warned about incomplete scans. */
export const PPRA_PORTAL_IDS: readonly string[] = [
  'epms_ppra',
  'epads_federal',
  'punjab_eproc',
  'sppra',
  'kppra',
  'bppra',
  'gilgit',
  'ajk_ppra'
];

const DAY_MS = 86_400_000;
const MIN_ACTIVE_DAYS = 5;

/** Days without a new listing before a portal counts as Quiet, until it has 5 active days of history. */
function defaultQuietDays(category: string): number {
  if (category === 'Regulatory') return 3;
  if (category === 'Tech & Skills' || category === 'Federal/Regional') return 21;
  if (category === 'Multilateral') return 14;
  return 7;
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * Quiet threshold: the operator's override, else 3x the median gap between active days over the
 * last 60 days, clamped to 3..30 days, else the category default while history is short.
 */
export function quietThreshold(
  activeDays: readonly string[],
  category: string,
  override?: number | null
): { days: number; usualGapDays: number | null } {
  const days = Array.from(new Set(activeDays)).sort();
  let usualGapDays: number | null = null;
  if (days.length >= 2) {
    const gaps: number[] = [];
    for (let i = 1; i < days.length; i++) gaps.push((Date.parse(days[i]) - Date.parse(days[i - 1])) / DAY_MS);
    usualGapDays = Math.max(1, Math.round(median(gaps)));
  }
  if (override && override > 0) return { days: Math.round(override), usualGapDays };
  if (days.length < MIN_ACTIVE_DAYS || usualGapDays === null) return { days: defaultQuietDays(category), usualGapDays };
  return { days: Math.min(30, Math.max(3, Math.round(3 * usualGapDays))), usualGapDays };
}

function daysAgoText(days: number): string {
  if (days <= 0) return 'today';
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

function shortDate(iso: string): string {
  const d = new Date(Date.parse(iso) + 5 * 3_600_000);
  return `${d.getUTCDate()} ${d.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' })}`;
}

/** Calendar days in Pakistan time between an instant and now (0 when in the future or unknown). SQLite`s
 * `YYYY-MM-DD HH:MM:SS` timestamps are read as UTC. */
function wholeDaysSince(iso: string | null, nowMs: number): number {
  const ms = iso ? Date.parse(iso.includes('T') ? iso : `${iso.replace(' ', 'T')}Z`) : NaN;
  if (!Number.isFinite(ms)) return 0;
  const diff = Date.parse(getPktDateKey(nowMs)) - Date.parse(getPktDateKey(ms));
  return Math.max(0, Math.round(diff / DAY_MS));
}

const LABELS: Record<PortalHealthState, string> = {
  not_checked: 'Not checked yet',
  blocked: 'Blocked',
  page_empty: 'Page empty',
  layout_changed: 'Layout changed?',
  incomplete: 'Incomplete scan',
  documents_failing: 'Documents failing',
  quiet: 'Quiet',
  healthy: 'Healthy'
};

function verdict(
  state: PortalHealthState,
  line: string,
  q: { days: number; usualGapDays: number | null }
): PortalHealthVerdict {
  const tone: PortalHealthTone =
    state === 'blocked' ? 'danger' : state === 'healthy' ? 'ok' : state === 'not_checked' ? 'muted' : 'warn';
  return { state, tone, label: LABELS[state], line, quietAfterDays: q.days, usualGapDays: q.usualGapDays };
}

/**
 * One state per portal; the worst one wins: Not checked yet (never scanned), Blocked (last scan
 * failed, was firewalled or needs a login), Page empty (3 scans in a row found nothing), Layout changed?
 * (the drift alarm: listings lost their closing date, reference or document link, UP-3), Incomplete
 * scan (a PPRA board read fewer pages than hold open tenders), Documents failing (2 or more relevant
 * open tenders from the last 14 days have no file), Quiet (no new listing for longer than usual),
 * then Healthy.
 */
export function derivePortalHealth(p: PortalActivityInput, nowMs: number): PortalHealthVerdict {
  const q = quietThreshold(p.activeDays, p.category, p.quiet_after_days);
  if (!p.last_scan_at) return verdict('not_checked', 'Not checked yet: run a scan', q);
  if (p.status === 'error' || p.status === 'hitl_required') {
    return verdict(
      'blocked',
      p.last_success_at ? `Blocked since ${shortDate(p.last_success_at)}` : 'Blocked: no scan has worked yet',
      q
    );
  }
  if (p.consecutive_zero_yields >= 3 || p.status === 'selector_broken') {
    return verdict('page_empty', `Page empty for ${Math.max(3, p.consecutive_zero_yields)} scans`, q);
  }
  if (p.layout_changed_at) {
    return verdict('layout_changed', `Fewer fields filled in: ${p.layout_note ?? 'the page may have changed'}`, q);
  }
  const read = p.pages_scanned ?? 0;
  if (PPRA_PORTAL_IDS.includes(p.portal_id) && p.pages_available && read < p.pages_available) {
    return verdict('incomplete', `Read ${read} of ${p.pages_available} pages of open tenders`, q);
  }
  if (p.recentMissingDocuments >= 2) {
    return verdict('documents_failing', `${p.recentMissingDocuments} of ${p.recentRelevantOpen} missing documents`, q);
  }
  if (p.lastNewListingAt) {
    const quietFor = wholeDaysSince(p.lastNewListingAt, nowMs);
    if (quietFor > q.days) {
      const usual = q.usualGapDays && p.activeDays.length >= MIN_ACTIVE_DAYS ? ` (usually ${q.usualGapDays})` : '';
      return verdict('quiet', `Quiet for ${quietFor} days${usual}`, q);
    }
    return verdict('healthy', `Last new listing ${daysAgoText(quietFor)}`, q);
  }
  return verdict('healthy', 'No listings yet', q);
}

/** States that need the operator's attention (Today "Portal watch", tile ordering). */
export function needsAttention(state: PortalHealthState): boolean {
  return state !== 'healthy' && state !== 'not_checked';
}
