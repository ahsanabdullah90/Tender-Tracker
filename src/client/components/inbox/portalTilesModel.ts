import type { Tender } from '../../../shared/types';
import {
  PPRA_PORTAL_IDS,
  needsAttention,
  type PortalActivity,
  type PortalHealthVerdict
} from '../../../shared/portalHealth';
import { isClosedUntracked, isTenderViewed } from './inboxFilters';
import { closesWithinWeek, type CategorySummary } from './inboxDashboardModel';

/**
 * Pure logic behind the Inbox home "By portal" view: one tile per portal (bubbles counted the same
 * way as the keyword-group tiles) plus a "Removed portals" tile for tenders whose portal is gone.
 */

/** Key of the tile for tenders whose portal is no longer in the portal list. */
export const REMOVED_PORTALS = '__removed_portals__';
export const REMOVED_PORTALS_LABEL = 'Removed portals';

export interface PortalTileSummary extends CategorySummary {
  /** Health verdict from GET /api/portals/activity; null for the Removed portals tile. */
  health: PortalHealthVerdict | null;
  attention: boolean;
  /** Open tenders with failed or retrying documents: what "Retry all missing" would re-queue (DR-4). */
  retryable: number;
}

function rank(tile: PortalTileSummary): number {
  const ppra = PPRA_PORTAL_IDS.indexOf(tile.key);
  if (ppra >= 0) return ppra;
  return tile.attention ? 100 : 200;
}

/**
 * Tiles for every portal in the activity list, ordered PPRA boards first (in PPRA_PORTAL_IDS
 * order), then portals that need attention, then by open tenders (most first). Closed tenders
 * are left out, like the keyword-group tiles. "Removed portals" comes last, only when it has tenders.
 */
export function computePortalTiles(
  tenders: readonly Tender[],
  activity: readonly PortalActivity[],
  opts: { viewedIds: ReadonlySet<string>; now: number }
): PortalTileSummary[] {
  const byKey = new Map<string, PortalTileSummary>();
  for (const p of activity) {
    byKey.set(p.portal_id, {
      key: p.portal_id,
      label: p.portal_name,
      open: 0,
      unread: 0,
      closingSoon: 0,
      health: p.health,
      attention: needsAttention(p.health.state),
      retryable: p.failedDocuments + p.retryingDocuments
    });
  }
  const removed: PortalTileSummary = {
    key: REMOVED_PORTALS,
    label: REMOVED_PORTALS_LABEL,
    open: 0,
    unread: 0,
    closingSoon: 0,
    health: null,
    attention: false,
    retryable: 0
  };
  for (const t of tenders) {
    if (isClosedUntracked(t, opts.now)) continue;
    const tile = byKey.get(t.portal_id) ?? removed;
    tile.open += 1;
    if (!isTenderViewed(t, opts.viewedIds)) tile.unread += 1;
    if (closesWithinWeek(t, opts.now)) tile.closingSoon += 1;
  }
  const tiles = Array.from(byKey.values()).sort(
    (a, b) => rank(a) - rank(b) || b.open - a.open || a.label.localeCompare(b.label)
  );
  if (removed.open > 0) tiles.push(removed);
  return tiles;
}

/** Tiles with open tenders, or that need attention, always show; the rest wait behind "Show empty". */
export function isAlwaysShownPortalTile(tile: PortalTileSummary): boolean {
  return tile.open > 0 || tile.attention;
}

/** True when the tender's portal is not in the current portal list (deleted portal). */
export function isRemovedPortalTender(t: Tender, knownPortalIds: ReadonlySet<string>): boolean {
  return !knownPortalIds.has(t.portal_id);
}

export type InboxGroupBy = 'track' | 'portal';
const GROUP_BY_KEY = 'tt_inbox_group_by';

/** How the Inbox home groups its tiles: by keyword group unless the operator last chose portals. */
export function readInboxGroupBy(): InboxGroupBy {
  try {
    return localStorage.getItem(GROUP_BY_KEY) === 'portal' ? 'portal' : 'track';
  } catch {
    /* storage unavailable (private mode): fall back to the default */
    return 'track';
  }
}

export function saveInboxGroupBy(groupBy: InboxGroupBy): void {
  try {
    localStorage.setItem(GROUP_BY_KEY, groupBy);
  } catch {
    /* storage unavailable: the choice just is not remembered */
  }
}
