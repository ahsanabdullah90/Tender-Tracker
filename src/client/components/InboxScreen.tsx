import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Tender,
  DomainTrack,
  CorrigendumLog,
  OpportunityStatus,
  PortalHealth,
  DocumentQueueStatus,
  isInboxTenderStatus
} from '../../shared/types';
import { Panel, errorMessageOf, useToast, type LoadState } from '../ui';
import { DeadlineRunway, Detail, AddTenderModal } from './inbox';
import { TenderList } from './inbox/TenderList';
import { useBoundaryClock } from './inbox/detailHelpers';
import { DeadlineStripToggle, countRunwayTenders, useDeadlineStripOpen } from './inbox/DeadlineRunway';
import { apiMutate } from '../utils/apiClient';
import { useLatestRef } from '../utils/hooks';
import {
  type InboxSortBy,
  type PortalSummaryItem,
  buildInboxCsvExportUrl,
  buildPortalNameMap,
  closesWithin48h,
  computePortalSummary,
  deadlineBoundaryCrossed,
  filterInboxTenders,
  isClosedUntracked,
  orderForTriage,
  sortInboxTenders
} from './inbox/inboxFilters';
import { InboxFilterBar } from './inbox/InboxFilterBar';
import { ShortcutsDialog } from './inbox/ShortcutsDialog';
import { UndoToast } from './inbox/UndoToast';
import {
  HiddenClosedBanner,
  InboxEmpty,
  InboxLoadError,
  InboxSkeleton,
  SPLIT_GRID_CLASS,
  SPLIT_PANE_CLASS
} from './inbox/InboxStates';
import { BulkConfirmDialog, useInboxBulkActions } from './inbox/InboxBulkActions';
import { useInboxKeyboard } from './inbox/useInboxKeyboard';
import { InboxToolbar } from './inbox/InboxToolbar';
import { useInboxShortlist } from './inbox/useInboxShortlist';

export { Detail, getTenderDocProcessingState, deadlineProvenance, humanReviewReason, asList, useTick } from './inbox';

export interface InboxScreenProps {
  tenders: Tender[];
  /** First-load state of `tenders`. Defaults to 'loaded' (data supplied directly). */
  loadState?: LoadState;
  loadError?: string | null;
  onRetry?: () => void;
  tracks: DomainTrack[];
  corrigenda: CorrigendumLog[];
  selectedTrack: string;
  onSelectTrack: (name: string) => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  bookmarkedOnly: boolean;
  onToggleBookmarked: () => void;
  corrigendumOnly: boolean;
  onToggleCorrigendum: () => void;
  onStatusChange: (tenderId: string, status: OpportunityStatus) => Promise<void>;
  onAcknowledgeCorrigendum: (logId: string) => Promise<void>;
  onSaveNotes: (tenderId: string, notes: string) => Promise<void>;
  onSetResultDate?: (tenderId: string, date: string | null) => Promise<void> | void;
  onToggleBookmark: (tenderId: string) => void;
  onMarkViewed?: (tenderId: string) => void;
  focusId?: string | null;
  onFocusConsumed?: () => void;
  onTenderUpdated?: (tender: Tender) => void;
  onTenderCreated?: (tender: Tender) => void;
  onTenderDeleted?: (tenderId: string) => void;
  /** Opens any tender by id (Agency History links in the detail pane). */
  onOpenTender?: (tenderId: string) => void;
  onRefreshTenders?: () => void;
  onManageKeywords?: () => void;
  onOpenVault?: () => void;
  portals?: PortalHealth[];
  docQueue?: DocumentQueueStatus;
  /** Header-right controls supplied by App (notification bell). */
  headerActions?: React.ReactNode;
}

export function InboxScreen(props: InboxScreenProps) {
  const { tenders, tracks, corrigenda, selectedTrack, searchQuery, bookmarkedOnly, corrigendumOnly } = props;
  const loadState: LoadState = props.loadState ?? 'loaded';

  const [sortBy, setSortBy] = useState<InboxSortBy>('urgency');
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [runwayOpen, toggleRunway] = useDeadlineStripOpen();
  const [selectedId, setSelectedId] = useState<string | null>(props.focusId ?? null);
  const [selectedPortalId, setSelectedPortalId] = useState<string>('All');
  const [selectedRunwayDate, setSelectedRunwayDate] = useState<string | null>(null);
  const [showClosedTenders, setShowClosedTenders] = useState(false);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [urgent48hOnly, setUrgent48hOnly] = useState(false);
  const [watchingOnly, setWatchingOnly] = useState(false);
  const [viewedIds, setViewedIds] = useState<Set<string>>(() => new Set());
  const [deletedIds, setDeletedIds] = useState<Set<string>>(() => new Set());

  // Undo Toast state
  const [undoItem, setUndoItem] = useState<{ tender: Tender; status: OpportunityStatus } | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Manual Tender Modal state
  const [addingManual, setAddingManual] = useState(false);

  // Moves only when a deadline, 48-hour window or 90-day cut-off is crossed, so the list is not
  // re-filtered, re-sorted and re-rendered every 30 seconds for nothing.
  const deadlineCrossed = useCallback(
    (from: number, to: number) => deadlineBoundaryCrossed(tenders, from, to),
    [tenders]
  );
  const now = useBoundaryClock(deadlineCrossed, 30_000);
  const toast = useToast();
  const { shortlisting, runShortlist } = useInboxShortlist(props.onRefreshTenders);

  // A focus request (from the command palette or Today) is an event from the parent: apply it, then
  // tell the parent it was consumed, which must happen after render.
  const { focusId, onFocusConsumed } = props;
  useEffect(() => {
    if (focusId) {
      const target = tenders.find(t => t.id === focusId);
      if (target) {
        // oxlint-disable-next-line react/set-state-in-effect -- applies a one-shot focus event, then acknowledges it
        setWatchingOnly(target.pipeline_status === 'Watching');
      }
      setSelectedId(focusId);
      onFocusConsumed?.();
    }
  }, [focusId, tenders, onFocusConsumed]);

  useEffect(
    () => () => {
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    },
    []
  );

  const markViewed = (id: string) => {
    setViewedIds(prev => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    props.onMarkViewed?.(id);
  };

  // One stable click handler for every row (TenderRow is memoised), always calling the latest markViewed.
  const markViewedRef = useLatestRef(markViewed);
  const selectRow = useCallback(
    (id: string) => {
      setSelectedId(id);
      markViewedRef.current(id);
    },
    [markViewedRef]
  );

  // Base list of live Inbox tenders excluding manually deleted and pipeline-stage items
  const activeTenders = useMemo(() => {
    return tenders.filter(t => !deletedIds.has(t.id) && isInboxTenderStatus(t.pipeline_status));
  }, [tenders, deletedIds]);
  const runwayCount = useMemo(() => countRunwayTenders(activeTenders), [activeTenders]);

  const portalNameById = useMemo(() => buildPortalNameMap(props.portals), [props.portals]);

  // Dynamic portal summary computed directly from active tenders
  const portalSummary: PortalSummaryItem[] = useMemo(
    () => computePortalSummary(activeTenders, { showClosed: showClosedTenders, viewedIds, portalNameById, now }),
    [activeTenders, showClosedTenders, viewedIds, portalNameById, now]
  );

  // A portal filter whose portal has no tenders left falls back to All (adjusted during render).
  if (selectedPortalId !== 'All' && !portalSummary.some(p => p.portal_id === selectedPortalId)) {
    setSelectedPortalId('All');
  }

  // Tenders closing within 48 hours (proactive urgent triage queue)
  const urgent48hCount = useMemo(() => activeTenders.filter(t => closesWithin48h(t, now)).length, [activeTenders, now]);

  const watchingCount = useMemo(
    () => activeTenders.filter(t => t.pipeline_status === 'Watching').length,
    [activeTenders]
  );

  // Tenders matching active category filters
  const filteredTenders = useMemo(
    () =>
      filterInboxTenders(activeTenders, {
        unreadOnly,
        urgent48hOnly,
        watchingOnly,
        selectedPortalId,
        selectedRunwayDate,
        viewedIds,
        now
      }),
    [activeTenders, unreadOnly, urgent48hOnly, watchingOnly, now, viewedIds, selectedPortalId, selectedRunwayDate]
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

  const sorted = useMemo(() => sortInboxTenders(displayTenders, sortBy, now), [displayTenders, sortBy, now]);

  // Tenders flagged for review (e.g. a corrigendum moved the deadline earlier) always come first.
  const { ordered, firstNoDeadlineId } = useMemo(() => orderForTriage(sorted, sortBy), [sorted, sortBy]);

  const expiredTenders = useMemo(() => {
    return ordered.filter(t => t.closing_date && new Date(t.closing_date).getTime() <= now);
  }, [ordered, now]);

  // Maintain active selection
  const selected = ordered.find(t => t.id === selectedId) ?? null;
  if (!selected && ordered.length > 0) {
    // Adjusted during render, so the first row and its detail appear in the same paint.
    setSelectedId(ordered[0].id);
  }

  // Quick Action Handler (Track / Pass)
  const act = (tender: Tender, status: OpportunityStatus) => {
    const prevSelectedId = selectedId;
    const index = ordered.findIndex(t => t.id === tender.id);
    const next = ordered[index + 1] ?? ordered[index - 1] ?? null;
    setSelectedId(next ? next.id : null);
    markViewed(tender.id);

    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);

    setUndoItem({ tender, status });
    undoTimerRef.current = setTimeout(() => {
      setUndoItem(null);
    }, 6000);

    const res = props.onStatusChange(tender.id, status);
    if (res && typeof res.then === 'function') {
      void res.catch(err => {
        if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
        setUndoItem(null);
        setSelectedId(prevSelectedId);
        toast.error(`Couldn't move the tender to ${status}`, errorMessageOf(err));
      });
    }
  };

  const handleUndo = async () => {
    if (!undoItem) return;
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);

    const revertedTender = undoItem.tender;
    setUndoItem(null);

    try {
      await props.onStatusChange(revertedTender.id, revertedTender.pipeline_status);
    } catch (err) {
      toast.error("Couldn't undo the move", errorMessageOf(err));
      return;
    }
    setWatchingOnly(revertedTender.pipeline_status === 'Watching');
    setSelectedId(revertedTender.id);
  };

  const bulk = useInboxBulkActions({
    onStatusChange: props.onStatusChange,
    onDeleted: id => {
      setDeletedIds(prev => new Set(prev).add(id));
      props.onTenderDeleted?.(id);
    }
  });

  useInboxKeyboard({
    disabled: addingManual,
    ordered,
    selectedId,
    selected,
    onMove: next => {
      setSelectedId(next.id);
      markViewed(next.id);
    },
    onAct: act,
    onToggleBookmark: props.onToggleBookmark,
    onFocusSearch: () => searchInputRef.current?.focus(),
    onOpenShortcuts: () => setShortcutsOpen(true)
  });

  const activeFilters =
    (selectedTrack !== 'All' ? 1 : 0) +
    (selectedPortalId !== 'All' ? 1 : 0) +
    (selectedRunwayDate !== null ? 1 : 0) +
    (bookmarkedOnly ? 1 : 0) +
    (corrigendumOnly ? 1 : 0) +
    (unreadOnly ? 1 : 0) +
    (urgent48hOnly ? 1 : 0) +
    (watchingOnly ? 1 : 0);
  const filtering = activeFilters > 0 || searchQuery.trim() !== '';

  const exportCsvUrl = buildInboxCsvExportUrl({
    selectedTrack,
    selectedPortalId,
    searchQuery,
    bookmarkedOnly,
    corrigendumOnly,
    unreadOnly,
    watchingOnly
  });

  const clearAllFilters = () => {
    setSelectedPortalId('All');
    setSelectedRunwayDate(null);
    if (selectedTrack !== 'All') props.onSelectTrack('All');
    if (bookmarkedOnly) props.onToggleBookmarked();
    if (corrigendumOnly) props.onToggleCorrigendum();
    if (unreadOnly) setUnreadOnly(false);
    if (urgent48hOnly) setUrgent48hOnly(false);
    if (watchingOnly) setWatchingOnly(false);
    if (searchQuery) props.onSearchChange('');
  };

  const totalUnreadAll = portalSummary.reduce((sum, p) => sum + (p.unread_count || 0), 0);

  return (
    <div className="flex flex-1 flex-col p-6 lg:min-h-0">
      {/* 1. Top Toolbar */}
      <InboxToolbar
        count={ordered.length}
        searchQuery={searchQuery}
        onSearchChange={props.onSearchChange}
        searchInputRef={searchInputRef}
        expiredCount={expiredTenders.length}
        archivingExpired={bulk.archivingExpired}
        bulkBusy={bulk.bulkBusy}
        onArchiveExpired={() => bulk.requestBulk('archive', expiredTenders)}
        exportCsvUrl={exportCsvUrl}
        onAddTender={() => setAddingManual(true)}
        onRunShortlist={() => void runShortlist()}
        shortlisting={shortlisting}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        headerActions={props.headerActions}
      />

      {/* 2. One filter row: portal, domain, quick toggles, active-filter chips, sort */}
      <div className="mb-3 space-y-2">
        <InboxFilterBar
          portalSummary={portalSummary}
          selectedPortalId={selectedPortalId}
          onSelectPortal={setSelectedPortalId}
          tracks={tracks}
          selectedTrack={selectedTrack}
          onSelectTrack={props.onSelectTrack}
          onManageKeywords={props.onManageKeywords}
          urgent48hCount={urgent48hCount}
          urgent48hOnly={urgent48hOnly}
          onToggleUrgent48h={() => setUrgent48hOnly(v => !v)}
          watchingCount={watchingCount}
          watchingOnly={watchingOnly}
          onToggleWatching={() => setWatchingOnly(v => !v)}
          unreadCount={totalUnreadAll}
          unreadOnly={unreadOnly}
          onToggleUnread={() => setUnreadOnly(v => !v)}
          bookmarkedOnly={bookmarkedOnly}
          onToggleBookmarked={props.onToggleBookmarked}
          corrigendumOnly={corrigendumOnly}
          onToggleCorrigendum={props.onToggleCorrigendum}
          selectedRunwayDate={selectedRunwayDate}
          onClearRunwayDate={() => setSelectedRunwayDate(null)}
          searchQuery={searchQuery}
          onClearSearch={() => props.onSearchChange('')}
          filtering={filtering}
          onClearAll={clearAllFilters}
          sortBy={sortBy}
          onSortChange={setSortBy}
          showClosedTenders={showClosedTenders}
          onToggleShowClosed={() => setShowClosedTenders(v => !v)}
          hiddenClosedCount={hiddenClosedTenders.length}
          trailing={<DeadlineStripToggle count={runwayCount} open={runwayOpen} onToggle={toggleRunway} />}
        />

        {/* 3. 15-day closing-dates strip, collapsed by default (state remembered in localStorage) */}
        {runwayOpen ? (
          <div>
            <DeadlineRunway
              tenders={activeTenders}
              selectedDate={selectedRunwayDate}
              onSelectDate={setSelectedRunwayDate}
            />
          </div>
        ) : null}
      </div>

      <ShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />

      {/* 5. Main Triage Split Workspace */}
      {loadState === 'loading' || loadState === 'idle' ? (
        <InboxSkeleton />
      ) : loadState === 'error' ? (
        <InboxLoadError message={props.loadError} onRetry={props.onRetry} />
      ) : ordered.length === 0 ? (
        <InboxEmpty
          filtering={filtering}
          hiddenClosedCount={hiddenClosedTenders.length}
          showClosedTenders={showClosedTenders}
          onShowClosed={() => setShowClosedTenders(true)}
        />
      ) : (
        <div className={SPLIT_GRID_CLASS}>
          <Panel testId="tender-list-pane" className={`overflow-y-auto ${SPLIT_PANE_CLASS}`}>
            {hiddenClosedTenders.length > 0 && !showClosedTenders && (
              <HiddenClosedBanner
                count={hiddenClosedTenders.length}
                deleting={bulk.deletingClosed}
                disabled={bulk.bulkBusy}
                onDelete={() => bulk.requestBulk('delete', hiddenClosedTenders)}
                onShowClosed={() => setShowClosedTenders(true)}
              />
            )}

            <TenderList
              tenders={ordered}
              firstNoDeadlineId={firstNoDeadlineId}
              selectedId={selected?.id ?? null}
              viewedIds={viewedIds}
              docQueue={props.docQueue}
              onSelect={selectRow}
            />
          </Panel>

          <Panel testId="tender-detail-pane" className={`overflow-hidden ${SPLIT_PANE_CLASS}`}>
            {selected && (
              <Detail
                tender={selected}
                corrigenda={corrigenda}
                docQueue={props.docQueue}
                onTrack={() => act(selected, 'Under Review')}
                onWatch={() => act(selected, selected.pipeline_status === 'Watching' ? 'New Opportunity' : 'Watching')}
                onPass={() => act(selected, 'Passed')}
                onSetResultDate={date => {
                  if (props.onSetResultDate) {
                    void props.onSetResultDate(selected.id, date);
                  } else {
                    void apiMutate(`/api/tenders/${selected.id}/result-date`, 'PATCH', { date })
                      .then(() => props.onTenderUpdated?.({ ...selected, result_expected_date: date }))
                      .catch(err => toast.error("Couldn't save the result date", errorMessageOf(err)));
                  }
                }}
                onAcknowledgeCorrigendum={props.onAcknowledgeCorrigendum}
                onSaveNotes={props.onSaveNotes}
                onToggleBookmark={() => props.onToggleBookmark(selected.id)}
                onOpenVault={props.onOpenVault}
                onTenderUpdated={props.onTenderUpdated}
                onTenderDeleted={id => {
                  setDeletedIds(prev => new Set(prev).add(id));
                  props.onTenderDeleted?.(id);
                }}
                onOpenTender={props.onOpenTender}
              />
            )}
          </Panel>
        </div>
      )}

      {/* Floating 6-Second Undo Toast */}
      {undoItem && <UndoToast item={undoItem} onUndo={handleUndo} />}

      {/* Confirmation for bulk Delete now / Archive expired */}
      <BulkConfirmDialog
        pending={bulk.confirmBulk}
        onCancel={bulk.cancelBulk}
        onConfirm={() => void bulk.confirmAndRun()}
      />

      {/* Manual Tender Modal */}
      <AddTenderModal
        open={addingManual}
        onClose={() => setAddingManual(false)}
        onTenderCreated={tender => {
          props.onTenderCreated?.(tender);
          setSelectedId(tender.id);
        }}
      />
    </div>
  );
}
