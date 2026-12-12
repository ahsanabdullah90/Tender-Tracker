import type { DomainTrack, Tender } from '../../../shared/types';
import { isClosedUntracked, isTenderViewed } from './inboxFilters';
import {
  DEFAULT_PRIORITY_WEIGHTS,
  priorityScore,
  type LearnedPriorityAffinities,
  type PriorityWeights
} from './priority';

/**
 * Pure logic behind the Inbox home view: the category tiles (one per keyword group plus
 * "Other") and the Top picks strip. Free of React so it can be unit-tested.
 */

/** Key of the bucket for tenders that match no current keyword group. */
export const OTHER_CATEGORY = '__other__';
export const OTHER_CATEGORY_LABEL = 'Other';
export const TOP_PICKS_LIMIT = 8;
const CLOSING_SOON_MS = 7 * 86_400_000;

export interface CategorySummary {
  /** Keyword group name, or OTHER_CATEGORY. */
  key: string;
  label: string;
  open: number;
  unread: number;
  closingSoon: number;
}

interface SummaryOpts {
  viewedIds: ReadonlySet<string>;
  now: number;
}

/** The current keyword groups a tender belongs to; empty means it goes in "Other". */
export function tenderCategories(t: Tender, groupNames: ReadonlySet<string>): string[] {
  return (t.domain_tracks || []).filter(name => groupNames.has(name));
}

export function closesWithinWeek(t: Tender, now: number): boolean {
  if (!t.closing_date) return false;
  const ms = new Date(t.closing_date).getTime();
  return Number.isFinite(ms) && ms > now && ms <= now + CLOSING_SOON_MS;
}

/**
 * Open tenders, unread and closing-within-7-days counts per keyword group, in the order of the
 * groups list, with "Other" last. A tender in several groups counts in each; read state is per
 * tender, so opening it clears it from every group at once.
 */
export function computeCategorySummary(tenders: readonly Tender[], tracks: readonly DomainTrack[], opts: SummaryOpts) {
  const groupNames = new Set(tracks.map(t => t.name));
  const byKey = new Map<string, CategorySummary>();
  for (const tr of tracks) byKey.set(tr.name, { key: tr.name, label: tr.name, open: 0, unread: 0, closingSoon: 0 });
  byKey.set(OTHER_CATEGORY, { key: OTHER_CATEGORY, label: OTHER_CATEGORY_LABEL, open: 0, unread: 0, closingSoon: 0 });

  for (const t of tenders) {
    if (isClosedUntracked(t, opts.now)) continue;
    const groups = tenderCategories(t, groupNames);
    const unread = !isTenderViewed(t, opts.viewedIds);
    const soon = closesWithinWeek(t, opts.now);
    for (const key of groups.length ? groups : [OTHER_CATEGORY]) {
      const s = byKey.get(key);
      if (!s) continue;
      s.open += 1;
      if (unread) s.unread += 1;
      if (soon) s.closingSoon += 1;
    }
  }
  return Array.from(byKey.values());
}

/** True when the tender belongs in the "Other" bucket (no current keyword group). */
export function isOtherCategoryTender(t: Tender, tracks: readonly DomainTrack[]): boolean {
  return tenderCategories(t, new Set(tracks.map(tr => tr.name))).length === 0;
}

/**
 * The highest-priority unread, open New Opportunity tenders (Watching ones are already decided),
 * best first; ties go to the sooner deadline.
 */
export function pickTopPicks(
  tenders: readonly Tender[],
  opts: SummaryOpts & { limit?: number; weights?: PriorityWeights; affinities?: LearnedPriorityAffinities | null }
): { tender: Tender; score: number }[] {
  const weights = opts.weights ?? DEFAULT_PRIORITY_WEIGHTS;
  const affinities = opts.affinities ?? null;
  const closeAt = (t: Tender) => (t.closing_date ? new Date(t.closing_date).getTime() || Infinity : Infinity);
  return tenders
    .filter(
      t =>
        t.pipeline_status === 'New Opportunity' && !isClosedUntracked(t, opts.now) && !isTenderViewed(t, opts.viewedIds)
    )
    .map(tender => ({ tender, score: priorityScore(tender, opts.now, weights, affinities) }))
    .filter(p => p.score > 0)
    .sort((a, b) => b.score - a.score || closeAt(a.tender) - closeAt(b.tender))
    .slice(0, opts.limit ?? TOP_PICKS_LIMIT);
}

/** Tenders "Pass all seen" moves to Passed: read, still New Opportunity, and not bookmarked. */
export function passSeenTargets(tenders: readonly Tender[], viewedIds: ReadonlySet<string>): Tender[] {
  return tenders.filter(
    t => t.pipeline_status === 'New Opportunity' && !t.is_bookmarked && isTenderViewed(t, viewedIds)
  );
}

/** Accessible label for a category tile's bubbles, e.g. "12 unread, 3 closing this week". */
export function categoryBubbleLabel(s: Pick<CategorySummary, 'unread' | 'closingSoon' | 'open'>): string {
  return `${s.unread} unread, ${s.closingSoon} closing this week, ${s.open} open`;
}

export type InboxHomeView = 'dashboard' | 'list';
const VIEW_KEY = 'tt_inbox_view';

/** Where the Inbox opens: the categories dashboard unless the operator last chose "All tenders". */
export function readInboxHomeView(): InboxHomeView {
  try {
    return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'dashboard';
  } catch {
    /* storage unavailable (private mode): fall back to the default */
    return 'dashboard';
  }
}

export function saveInboxHomeView(view: InboxHomeView): void {
  try {
    localStorage.setItem(VIEW_KEY, view);
  } catch {
    /* storage unavailable: the choice just is not remembered */
  }
}
