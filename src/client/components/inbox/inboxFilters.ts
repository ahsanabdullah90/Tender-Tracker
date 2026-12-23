import type { PortalHealth, Tender } from '../../../shared/types';
import { getPktDateKey } from '../../../shared/pktDate';
import {
  DEFAULT_PRIORITY_WEIGHTS,
  priorityScore,
  type LearnedPriorityAffinities,
  type PriorityWeights
} from './priority';
import { closesWithin, SOON_WINDOW_MS } from '../../utils/deadlineWindows';
import { withProfileQuery } from '../../utils/profileContext';

/** Tender and unread counts per portal, for the Inbox Portal dropdown. */
export interface PortalSummaryItem {
  portal_id: string;
  portal_name: string;
  total_count: number;
  unread_count: number;
}

/**
 * Pure Inbox list logic: closed-tender rule, portal summary, filters, sorting and triage order.
 * Kept free of React so it can be unit-tested and memoised with complete dependencies.
 */

export type InboxSortBy = 'urgency' | 'priority' | 'score' | 'fit' | 'newest';

const DAY_MS = 86_400_000;

/**
 * Closed = deadline passed, or undated and first published/seen over 90 days ago. Bookmarked,
 * flagged-for-review and Watching tenders are never treated as closed.
 */
export function isClosedUntracked(t: Tender, now: number): boolean {
  if (t.is_bookmarked || t.needs_review) return false;
  if (t.pipeline_status === 'Watching') return false;
  if (t.closing_date && new Date(t.closing_date).getTime() < now) return true;
  const seenAt = (t.publish_date_source === 'upload_folder' ? t.created_at : t.publish_date) || t.created_at;
  if (!t.closing_date && seenAt && now - new Date(seenAt).getTime() > 90 * DAY_MS) return true;
  return false;
}

export function isTenderViewed(t: Tender, viewedIds: ReadonlySet<string>): boolean {
  return Boolean(t.viewed) || viewedIds.has(t.id);
}

export function buildPortalNameMap(portals: PortalHealth[] | undefined): Map<string, string> {
  const map = new Map<string, string>();
  for (const p of portals || []) map.set(p.portal_id, p.portal_name);
  return map;
}

/** Per-portal totals and unread counts for the portal pills, most unread first. */
export function computePortalSummary(
  activeTenders: Tender[],
  opts: { showClosed: boolean; viewedIds: ReadonlySet<string>; portalNameById: Map<string, string>; now: number }
): PortalSummaryItem[] {
  const map = new Map<string, PortalSummaryItem>();
  for (const t of activeTenders) {
    if (!opts.showClosed && isClosedUntracked(t, opts.now)) continue;
    const pid = t.portal_id || 'other';
    const existing = map.get(pid);
    const isUnread = !isTenderViewed(t, opts.viewedIds);
    if (existing) {
      existing.total_count += 1;
      if (isUnread) existing.unread_count += 1;
    } else {
      map.set(pid, {
        portal_id: pid,
        portal_name: opts.portalNameById.get(pid) || t.portal_name || pid,
        total_count: 1,
        unread_count: isUnread ? 1 : 0
      });
    }
  }
  return Array.from(map.values()).sort((a, b) => b.unread_count - a.unread_count || b.total_count - a.total_count);
}

/** The "Closing within 3 days" filter: the same 72-hour window as the amber deadline chip. */
export function closesWithinSoonWindow(t: Tender, now: number): boolean {
  return closesWithin(t.closing_date, SOON_WINDOW_MS, now);
}

/**
 * True when moving the clock from `from` to `to` changes any time-based Inbox rule for these
 * tenders: a deadline passing, a deadline entering the 48-hour window, or an undated tender
 * reaching 90 days. Sorting only depends on these too (closed tenders keep their relative order),
 * so when nothing is crossed the list can keep its old `now` and skip re-filtering and re-rendering.
 */
export function deadlineBoundaryCrossed(tenders: readonly Tender[], from: number, to: number): boolean {
  if (to <= from) return false;
  // Inclusive at both ends: the rules use both < and <=, so a boundary counts once the clock reaches it.
  const crossed = (ms: number) => Number.isFinite(ms) && ms >= from && ms <= to;
  for (const t of tenders) {
    if (t.closing_date) {
      const close = new Date(t.closing_date).getTime();
      if (crossed(close) || crossed(close - SOON_WINDOW_MS)) return true;
    } else {
      const seenAt = (t.publish_date_source === 'upload_folder' ? t.created_at : t.publish_date) || t.created_at;
      if (seenAt && crossed(new Date(seenAt).getTime() + 90 * DAY_MS)) return true;
    }
  }
  return false;
}

export interface InboxListFilters {
  unreadOnly: boolean;
  closingSoonOnly: boolean;
  watchingOnly: boolean;
  selectedPortalId: string;
  selectedRunwayDate: string | null;
  viewedIds: ReadonlySet<string>;
  now: number;
}

/** Applies the Inbox's client-side filters (unread, ≤48h, Watching, portal, runway day). */
export function filterInboxTenders(tenders: Tender[], f: InboxListFilters): Tender[] {
  return tenders.filter(t => {
    if (f.unreadOnly && isTenderViewed(t, f.viewedIds)) return false;
    if (f.closingSoonOnly && !closesWithinSoonWindow(t, f.now)) return false;
    if (f.watchingOnly ? t.pipeline_status !== 'Watching' : t.pipeline_status === 'Watching') return false;
    if (f.selectedPortalId !== 'All' && t.portal_id !== f.selectedPortalId) return false;
    if (f.selectedRunwayDate !== null && (!t.closing_date || getPktDateKey(t.closing_date) !== f.selectedRunwayDate)) {
      return false;
    }
    return true;
  });
}

/** Sorts by priority, best match, AI fit, newest, or urgency (soonest open deadline, then closed, then undated). */
export function sortInboxTenders(
  tenders: Tender[],
  sortBy: InboxSortBy,
  now: number,
  weights: PriorityWeights = DEFAULT_PRIORITY_WEIGHTS,
  affinities: LearnedPriorityAffinities | null = null
): Tender[] {
  const list = [...tenders];
  if (sortBy === 'priority') {
    const scores = new Map(list.map(t => [t.id, priorityScore(t, now, weights, affinities)]));
    return list.sort((a, b) => (scores.get(b.id) ?? 0) - (scores.get(a.id) ?? 0));
  }
  if (sortBy === 'score') return list.sort((a, b) => (b.match_score || 0) - (a.match_score || 0));
  if (sortBy === 'fit') return list.sort((a, b) => (b.fit_score ?? -1) - (a.fit_score ?? -1));
  if (sortBy === 'newest') {
    const time = (t: Tender) => {
      const at = t.publish_date || t.created_at;
      if (!at) return 0;
      const ms = new Date(at).getTime();
      return Number.isFinite(ms) ? ms : 0;
    };
    return list.sort((a, b) => time(b) - time(a));
  }
  const rank = (t: Tender) => {
    if (!t.closing_date) return Infinity;
    const at = new Date(t.closing_date).getTime();
    if (!Number.isFinite(at)) return Infinity;
    return at < now ? Number.MAX_SAFE_INTEGER - (now - at) : at;
  };
  return list.sort((a, b) => rank(a) - rank(b));
}

/**
 * Final triage order: flagged-for-review tenders first; under urgency sort, undated tenders
 * are grouped after dated ones and the first undated id is returned for the section divider.
 */
export function orderForTriage(
  sorted: Tender[],
  sortBy: InboxSortBy
): { ordered: Tender[]; firstNoDeadlineId: string | undefined } {
  const withDeadline = sorted.filter(t => t.closing_date);
  const noDeadline = sorted.filter(t => !t.closing_date);
  const base = sortBy === 'urgency' ? [...withDeadline, ...noDeadline] : sorted;
  return {
    ordered: [...base.filter(t => t.needs_review), ...base.filter(t => !t.needs_review)],
    firstNoDeadlineId: sortBy === 'urgency' ? noDeadline[0]?.id : undefined
  };
}

export interface InboxExportFilters {
  selectedTrack: string;
  selectedPortalId: string;
  searchQuery: string;
  bookmarkedOnly: boolean;
  corrigendumOnly: boolean;
  unreadOnly: boolean;
  watchingOnly: boolean;
}

export function buildInboxCsvExportUrl(f: InboxExportFilters): string {
  const params = new URLSearchParams({ scope: 'inbox' });
  if (f.selectedTrack !== 'All') params.set('track', f.selectedTrack);
  if (f.selectedPortalId !== 'All') params.set('portal', f.selectedPortalId);
  if (f.searchQuery.trim()) params.set('search', f.searchQuery.trim());
  if (f.bookmarkedOnly) params.set('bookmarkedOnly', 'true');
  if (f.corrigendumOnly) params.set('corrigendumOnly', 'true');
  if (f.unreadOnly) params.set('unreadOnly', 'true');
  if (f.watchingOnly) params.set('watchingOnly', 'true');
  return withProfileQuery(`/api/export/csv?${params.toString()}`);
}
