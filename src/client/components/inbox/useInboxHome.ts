import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DomainTrack, Tender } from '../../../shared/types';
import { activePriorityParams, type PriorityModelStatus } from './priority';
import { usePortalActivity } from '../../utils/usePortalActivity';
import { useRetryMissing } from '../../utils/useRetryMissing';
import { useSupportDesk } from '../../utils/useSupportDesk';
import type { InboxSortBy } from './inboxFilters';
import {
  OTHER_CATEGORY,
  OTHER_CATEGORY_LABEL,
  computeCategorySummary,
  isOtherCategoryTender,
  pickTopPicks,
  readInboxHomeView,
  saveInboxHomeView,
  type InboxHomeView
} from './inboxDashboardModel';
import {
  REMOVED_PORTALS,
  REMOVED_PORTALS_LABEL,
  computePortalTiles,
  isRemovedPortalTender,
  readInboxGroupBy,
  saveInboxGroupBy,
  type InboxGroupBy
} from './portalTilesModel';

interface InboxHomeDeps {
  startOnDashboard: boolean;
  inboxTenders: Tender[];
  tracks: DomainTrack[];
  viewedIds: ReadonlySet<string>;
  now: number;
  selectedTrack: string;
  searchQuery: string;
  bookmarkedOnly: boolean;
  corrigendumOnly: boolean;
  onSelectTrack: (name: string) => void;
  onSearchChange: (q: string) => void;
  setSortBy: (sort: InboxSortBy) => void;
  priorityModel?: PriorityModelStatus | null;
}

/**
 * Inbox home state: whether the Top picks + categories dashboard shows, its "By keyword group |
 * By portal" grouping, the client-side "Other" and "Removed portals" buckets, the portal filter,
 * the dashboard's data, and the navigation between the dashboard and the list. The dashboard shows
 * only with no group, portal, search, bookmark or amendment filter active.
 */
export function useInboxHome(d: InboxHomeDeps) {
  const [homeView, setHomeView] = useState<InboxHomeView>(() => (d.startOnDashboard ? readInboxHomeView() : 'list'));
  const [groupBy, setGroupByState] = useState<InboxGroupBy>(readInboxGroupBy);
  const [otherOnly, setOtherOnly] = useState(false);
  const [removedPortalsOnly, setRemovedPortalsOnly] = useState(false);
  const [selectedPortalId, setSelectedPortalId] = useState<string>('All');
  // Tenders shown in Top picks this session, so a later Track/Pass is logged as a top pick.
  const shownTopPicks = useRef<Set<string>>(new Set());

  const categoryOpen = d.selectedTrack !== 'All' || otherOnly || removedPortalsOnly || selectedPortalId !== 'All';
  const showDashboard =
    homeView === 'dashboard' && !categoryOpen && !d.searchQuery.trim() && !d.bookmarkedOnly && !d.corrigendumOnly;

  const [activityRefresh, setActivityRefresh] = useState(0);
  const activity = usePortalActivity(showDashboard && groupBy === 'portal', activityRefresh);
  const { retry: retryMissing, busyId: retryingPortalId } = useRetryMissing(() => setActivityRefresh(n => n + 1));
  const supportDesk = useSupportDesk(showDashboard && groupBy === 'portal', activityRefresh);
  const knownPortalIds = useMemo(() => new Set((activity ?? []).map(p => p.portal_id)), [activity]);

  const { inboxTenders, tracks, viewedIds, now, priorityModel } = d;
  const { weights: priorityWeights, affinities: priorityAffinities } = activePriorityParams(priorityModel);
  const categories = useMemo(
    () => (showDashboard ? computeCategorySummary(inboxTenders, tracks, { viewedIds, now }) : []),
    [showDashboard, inboxTenders, tracks, viewedIds, now]
  );
  const portalTiles = useMemo(
    () => (showDashboard && activity ? computePortalTiles(inboxTenders, activity, { viewedIds, now }) : []),
    [showDashboard, activity, inboxTenders, viewedIds, now]
  );
  const topPicks = useMemo(
    () =>
      showDashboard
        ? pickTopPicks(inboxTenders, { viewedIds, now, weights: priorityWeights, affinities: priorityAffinities })
        : [],
    [showDashboard, inboxTenders, viewedIds, now, priorityWeights, priorityAffinities]
  );
  useEffect(() => {
    for (const p of topPicks) shownTopPicks.current.add(p.tender.id);
  }, [topPicks]);

  const setGroupBy = (next: InboxGroupBy) => {
    setGroupByState(next);
    saveInboxGroupBy(next);
  };

  /** Opens a category tile: the list of that group, best priority first. */
  const openCategory = (key: string) => {
    d.setSortBy('priority');
    if (key === OTHER_CATEGORY) setOtherOnly(true);
    else d.onSelectTrack(key);
  };

  /** Opens a portal tile: the list filtered to that portal (or to removed portals), best priority first. */
  const openPortal = (key: string) => {
    d.setSortBy('priority');
    if (key === REMOVED_PORTALS) setRemovedPortalsOnly(true);
    else setSelectedPortalId(key);
  };

  /** Keeps only the open "Other" or "Removed portals" bucket's tenders (others pass through). */
  const scopeTenders = useCallback(
    (list: Tender[]): Tender[] => {
      if (otherOnly) return list.filter(t => isOtherCategoryTender(t, tracks));
      if (removedPortalsOnly) return list.filter(t => isRemovedPortalTender(t, knownPortalIds));
      return list;
    },
    [otherOnly, removedPortalsOnly, tracks, knownPortalIds]
  );

  /** Heading of the back bar above the list. */
  const listTitle = (portalName: (id: string) => string): string => {
    if (otherOnly) return OTHER_CATEGORY_LABEL;
    if (removedPortalsOnly) return REMOVED_PORTALS_LABEL;
    if (d.selectedTrack !== 'All') return d.selectedTrack;
    if (selectedPortalId !== 'All') {
      return activity?.find(p => p.portal_id === selectedPortalId)?.portal_name ?? portalName(selectedPortalId);
    }
    return 'All tenders';
  };

  /** "All categories" (dashboard) or "All tenders" (flat list); the choice is remembered. */
  const goHome = (view: InboxHomeView) => {
    setHomeView(view);
    saveInboxHomeView(view);
    setOtherOnly(false);
    setRemovedPortalsOnly(false);
    if (view === 'dashboard') {
      setSelectedPortalId('All');
      if (d.selectedTrack !== 'All') d.onSelectTrack('All');
      if (d.searchQuery) d.onSearchChange('');
    }
  };

  return {
    setHomeView,
    otherOnly,
    setOtherOnly,
    removedPortalsOnly,
    setRemovedPortalsOnly,
    selectedPortalId,
    setSelectedPortalId,
    groupBy,
    setGroupBy,
    showDashboard,
    categoryOpen,
    categories,
    portalTiles,
    portalTilesLoading: groupBy === 'portal' && activity === null,
    topPicks,
    shownTopPicks,
    openCategory,
    openPortal,
    retryMissing,
    retryingPortalId,
    supportDesk,
    scopeTenders,
    listTitle,
    goHome
  };
}
