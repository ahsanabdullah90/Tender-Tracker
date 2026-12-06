import { useEffect, useMemo, useRef, useState } from 'react';
import type { DomainTrack, Tender } from '../../../shared/types';
import type { InboxSortBy } from './inboxFilters';
import {
  OTHER_CATEGORY,
  computeCategorySummary,
  pickTopPicks,
  readInboxHomeView,
  saveInboxHomeView,
  type InboxHomeView
} from './inboxDashboardModel';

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
}

/**
 * Inbox home state: whether the Top picks + categories dashboard shows, the client-side "Other"
 * category, the dashboard's data, and the navigation between the dashboard and the list.
 * The dashboard shows only with no group, search, bookmark or amendment filter active.
 */
export function useInboxHome(d: InboxHomeDeps) {
  const [homeView, setHomeView] = useState<InboxHomeView>(() => (d.startOnDashboard ? readInboxHomeView() : 'list'));
  const [otherOnly, setOtherOnly] = useState(false);
  // Tenders shown in Top picks this session, so a later Track/Pass is logged as a top pick.
  const shownTopPicks = useRef<Set<string>>(new Set());

  const categoryOpen = d.selectedTrack !== 'All' || otherOnly;
  const showDashboard =
    homeView === 'dashboard' && !categoryOpen && !d.searchQuery.trim() && !d.bookmarkedOnly && !d.corrigendumOnly;

  const { inboxTenders, tracks, viewedIds, now } = d;
  const categories = useMemo(
    () => (showDashboard ? computeCategorySummary(inboxTenders, tracks, { viewedIds, now }) : []),
    [showDashboard, inboxTenders, tracks, viewedIds, now]
  );
  const topPicks = useMemo(
    () => (showDashboard ? pickTopPicks(inboxTenders, { viewedIds, now }) : []),
    [showDashboard, inboxTenders, viewedIds, now]
  );
  useEffect(() => {
    for (const p of topPicks) shownTopPicks.current.add(p.tender.id);
  }, [topPicks]);

  /** Opens a category tile: the list of that group, best priority first. */
  const openCategory = (key: string) => {
    d.setSortBy('priority');
    if (key === OTHER_CATEGORY) setOtherOnly(true);
    else d.onSelectTrack(key);
  };

  /** "All categories" (dashboard) or "All tenders" (flat list); the choice is remembered. */
  const goHome = (view: InboxHomeView) => {
    setHomeView(view);
    saveInboxHomeView(view);
    setOtherOnly(false);
    if (view === 'dashboard') {
      if (d.selectedTrack !== 'All') d.onSelectTrack('All');
      if (d.searchQuery) d.onSearchChange('');
    }
  };

  return {
    setHomeView,
    otherOnly,
    setOtherOnly,
    showDashboard,
    categoryOpen,
    categories,
    topPicks,
    shownTopPicks,
    openCategory,
    goHome
  };
}
