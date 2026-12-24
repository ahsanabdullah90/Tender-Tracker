import { useMemo } from 'react';
import type { Tender } from '../../../shared/types';
import type { LearnedPriorityAffinities, PriorityWeights } from '../../../shared/priorityModel';
import { countRunwayTenders } from './DeadlineRunway';
import {
  type InboxSortBy,
  closesWithinSoonWindow,
  computePortalSummary,
  filterInboxTenders,
  isClosedUntracked,
  orderForTriage,
  sortInboxTenders
} from './inboxFilters';

interface InboxListModelInput {
  listTenders: Tender[];
  scopeTenders: (tenders: Tender[]) => Tender[];
  portalNameById: Map<string, string>;
  viewedIds: Set<string>;
  now: number;
  sortBy: InboxSortBy;
  priorityWeights: PriorityWeights;
  priorityAffinities: LearnedPriorityAffinities | null;
  showClosedTenders: boolean;
  unreadOnly: boolean;
  closingSoonOnly: boolean;
  watchingOnly: boolean;
  selectedPortalId: string;
  selectedRunwayDate: string | null;
}

/**
 * The Inbox list pipeline: scope, per-portal counts, category filters, closed tenders, triage order.
 * Split out of InboxScreen.tsx (GOV-10); the screen keeps the state and the side effects.
 */
export function useInboxListModel(input: InboxListModelInput) {
  const {
    listTenders,
    scopeTenders,
    portalNameById,
    viewedIds,
    now,
    sortBy,
    priorityWeights,
    priorityAffinities,
    showClosedTenders,
    unreadOnly,
    closingSoonOnly,
    watchingOnly,
    selectedPortalId,
    selectedRunwayDate
  } = input;
  const activeTenders = useMemo(() => scopeTenders(listTenders), [listTenders, scopeTenders]);
  const runwayCount = useMemo(() => countRunwayTenders(activeTenders), [activeTenders]);

  const portalSummary = useMemo(
    () => computePortalSummary(activeTenders, { showClosed: showClosedTenders, viewedIds, portalNameById, now }),
    [activeTenders, showClosedTenders, viewedIds, portalNameById, now]
  );

  // Tenders closing within 48 hours (proactive urgent triage queue)
  const closingSoonCount = useMemo(
    () => activeTenders.filter(t => closesWithinSoonWindow(t, now)).length,
    [activeTenders, now]
  );

  const watchingCount = useMemo(
    () => activeTenders.filter(t => t.pipeline_status === 'Watching').length,
    [activeTenders]
  );

  // Tenders matching active category filters
  const filteredTenders = useMemo(
    () =>
      filterInboxTenders(activeTenders, {
        unreadOnly,
        closingSoonOnly,
        watchingOnly,
        selectedPortalId,
        selectedRunwayDate,
        viewedIds,
        now
      }),
    [activeTenders, unreadOnly, closingSoonOnly, watchingOnly, now, viewedIds, selectedPortalId, selectedRunwayDate]
  );

  // Closed tenders in the current filter, hidden unless "Show closed" is on.
  const hiddenClosedTenders = useMemo(
    () => filteredTenders.filter(t => isClosedUntracked(t, now)),
    [filteredTenders, now]
  );

  const displayTenders = useMemo(
    () => (showClosedTenders ? filteredTenders : filteredTenders.filter(t => !isClosedUntracked(t, now))),
    [filteredTenders, showClosedTenders, now]
  );

  // Tenders flagged for review (e.g. a corrigendum moved the deadline earlier) always come first.
  const { ordered, firstNoDeadlineId } = useMemo(
    () => orderForTriage(sortInboxTenders(displayTenders, sortBy, now, priorityWeights, priorityAffinities), sortBy),
    [displayTenders, sortBy, now, priorityWeights, priorityAffinities]
  );

  const expiredTenders = useMemo(() => {
    return ordered.filter(t => t.closing_date && new Date(t.closing_date).getTime() <= now);
  }, [ordered, now]);

  return {
    activeTenders,
    runwayCount,
    portalSummary,
    closingSoonCount,
    watchingCount,
    hiddenClosedTenders,
    displayTenders,
    ordered,
    firstNoDeadlineId,
    expiredTenders
  };
}
