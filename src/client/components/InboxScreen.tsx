import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Archive, CircleHelp, Download, Inbox, Plus, RotateCw, Search, Trash2, TriangleAlert, X } from 'lucide-react';
import {
  Tender,
  DomainTrack,
  CorrigendumLog,
  OpportunityStatus,
  PortalHealth,
  DocumentQueueStatus,
  isInboxTenderStatus
} from '../../shared/types';
import { isSafeHttpUrl } from '../../shared/documentUtils';
import {
  Button,
  Dialog,
  EmptyState,
  IconButton,
  LinkButton,
  LoadingRegion,
  Panel,
  Skeleton,
  errorMessageOf,
  useToast,
  type LoadState
} from '../ui';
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
  onManageKeywords?: () => void;
  onOpenVault?: () => void;
  portals?: PortalHealth[];
  docQueue?: DocumentQueueStatus;
  /** Header-right controls supplied by App (notification bell). */
  headerActions?: React.ReactNode;
}

// At lg+ the split fills the space left under the toolbars (never less than 16rem; the column scrolls below that).
// At >=1920px the list is 420-640px wide and the wider detail pane splits into reading + Documents/Notes columns.
const SPLIT_GRID_CLASS =
  'grid items-start gap-4 lg:min-h-64 lg:flex-1 lg:grid-cols-[minmax(340px,2fr)_3fr] lg:grid-rows-[minmax(0,1fr)] lg:items-stretch min-[120rem]:grid-cols-[minmax(420px,min(30%,640px))_minmax(0,1fr)]';
const SPLIT_PANE_CLASS = 'lg:min-h-0';
const SKELETON_ROWS = 6;

/** Placeholder list/detail split shown until the first Inbox load finishes. */
function InboxSkeleton() {
  return (
    <LoadingRegion label="Loading tenders…" className={SPLIT_GRID_CLASS}>
      <Panel className={`overflow-hidden ${SPLIT_PANE_CLASS}`}>
        {Array.from({ length: SKELETON_ROWS }, (_, i) => (
          <div
            key={i}
            data-testid="tender-row-skeleton"
            className="space-y-2 border-b border-line px-4 py-3.5 last:border-b-0"
          >
            <Skeleton className="h-4 w-4/5" />
            <Skeleton className="h-3 w-1/2" />
            <div className="flex gap-2 pt-1">
              <Skeleton className="h-5 w-24 rounded-full" />
              <Skeleton className="h-5 w-16 rounded-full" />
            </div>
          </div>
        ))}
      </Panel>
      <Panel className={`hidden space-y-3 p-6 lg:block ${SPLIT_PANE_CLASS}`}>
        <Skeleton className="h-6 w-3/4" />
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="mt-6 h-24 w-full" />
        <Skeleton className="h-4 w-2/3" />
      </Panel>
    </LoadingRegion>
  );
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
  const [deletingClosed, setDeletingClosed] = useState(false);
  const [archivingExpired, setArchivingExpired] = useState(false);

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

  useEffect(() => {
    return () => {
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    };
  }, []);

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

  // Bulk actions run only after a confirmation dialog. The affected tenders are captured when the
  // dialog opens so the count the operator confirmed is exactly what gets changed.
  const [confirmBulk, setConfirmBulk] = useState<{ kind: 'delete' | 'archive'; tenders: Tender[] } | null>(null);
  const bulkBusy = deletingClosed || archivingExpired;

  const runBulk = async (
    targets: Tender[],
    apply: (t: Tender) => Promise<unknown>,
    onSuccess?: (t: Tender) => void
  ): Promise<{ ok: number; failed: number; firstError: unknown }> => {
    let ok = 0;
    let failed = 0;
    let firstError: unknown = null;
    for (const t of targets) {
      try {
        await apply(t);
        ok++;
        onSuccess?.(t);
      } catch (err) {
        failed++;
        firstError ??= err;
      }
    }
    return { ok, failed, firstError };
  };

  const reportBulk = (
    verb: string,
    baseVerb: string,
    total: number,
    result: { ok: number; failed: number; firstError: unknown }
  ) => {
    const noun = (n: number) => `${n} tender${n === 1 ? '' : 's'}`;
    if (result.failed === 0) {
      toast.success(`${verb} ${noun(result.ok)}`);
    } else if (result.ok === 0) {
      toast.error(`Couldn't ${baseVerb} ${noun(total)}`, errorMessageOf(result.firstError));
    } else {
      toast.error(
        `${verb} ${result.ok} of ${noun(total)}`,
        `${result.failed} failed: ${errorMessageOf(result.firstError)}`
      );
    }
  };

  const handleDeleteHiddenClosed = async (targets: Tender[]) => {
    if (targets.length === 0) return;
    setDeletingClosed(true);
    try {
      const result = await runBulk(
        targets,
        async t => {
          try {
            await apiMutate(`/api/tenders/${t.id}`, 'DELETE');
          } catch (err) {
            console.error(`Failed to delete closed tender ${t.id}:`, err);
            throw err;
          }
        },
        t => {
          setDeletedIds(prev => new Set(prev).add(t.id));
          props.onTenderDeleted?.(t.id);
        }
      );
      reportBulk('Deleted', 'delete', targets.length, result);
    } finally {
      setDeletingClosed(false);
    }
  };

  const handleArchiveExpired = async (targets: Tender[]) => {
    if (archivingExpired || targets.length === 0) return;
    setArchivingExpired(true);
    try {
      const result = await runBulk(targets, t => props.onStatusChange(t.id, 'Passed'));
      reportBulk('Archived', 'archive', targets.length, result);
    } finally {
      setArchivingExpired(false);
    }
  };

  const confirmAndRunBulk = async () => {
    if (!confirmBulk) return;
    const { kind, tenders: targets } = confirmBulk;
    setConfirmBulk(null);
    if (kind === 'delete') await handleDeleteHiddenClosed(targets);
    else await handleArchiveExpired(targets);
  };

  // Keyboard Navigation: one window listener that always runs the latest handler.
  const handleGlobalKey = (e: KeyboardEvent) => {
    if (addingManual || e.metaKey || e.ctrlKey || e.altKey) return;
    const target = e.target as HTMLElement | null;
    if (
      (target instanceof Element && target.closest('[role="dialog"]')) ||
      document.querySelector('[role="dialog"][aria-modal="true"]')
    )
      return;
    const tag = target?.tagName?.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return;

    if (e.key === '/') {
      e.preventDefault();
      searchInputRef.current?.focus();
      return;
    }

    if (e.key === '?') {
      e.preventDefault();
      setShortcutsOpen(true);
      return;
    }

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'j' || e.key === 'k') {
      e.preventDefault();
      const isDown = e.key === 'ArrowDown' || e.key === 'j';
      const i = ordered.findIndex(t => t.id === selectedId);
      const next = ordered[isDown ? i + 1 : i - 1];
      if (next) {
        setSelectedId(next.id);
        markViewed(next.id);
        const rowEl = document.querySelector(`[data-tender-id="${next.id}"]`) as HTMLElement | null;
        rowEl?.scrollIntoView?.({ block: 'nearest' });
      }
      return;
    }

    if (!selected) return;

    if (e.key === 't' || e.key === 'T') {
      e.preventDefault();
      act(selected, 'Under Review');
    } else if (e.key === 'p' || e.key === 'P') {
      e.preventDefault();
      act(selected, 'Passed');
    } else if (e.key === 'b' || e.key === 'B') {
      e.preventDefault();
      props.onToggleBookmark(selected.id);
    } else if ((e.key === 'o' || e.key === 'O') && isSafeHttpUrl(selected.direct_url)) {
      e.preventDefault();
      window.open(selected.direct_url, '_blank', 'noopener,noreferrer');
    }
  };
  const handleGlobalKeyRef = useLatestRef(handleGlobalKey);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => handleGlobalKeyRef.current(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleGlobalKeyRef]);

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
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-bold">Inbox</h1>
        <span className="font-mono text-sm text-ink-muted">{ordered.length}</span>

        <div className="relative ml-auto w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
          <input
            ref={searchInputRef}
            value={searchQuery}
            onChange={e => props.onSearchChange(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Escape') {
                if (searchQuery) props.onSearchChange('');
                searchInputRef.current?.blur();
              }
            }}
            placeholder="Search tenders"
            aria-label="Search tenders"
            className="h-10 w-full rounded-lg border border-line bg-surface pl-9 pr-8 placeholder:text-ink-muted"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => props.onSearchChange('')}
              aria-label="Clear search"
              className="absolute right-1 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md text-ink-muted hover:text-ink"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {expiredTenders.length > 0 && (
          <Button
            variant="ghost"
            onClick={() => setConfirmBulk({ kind: 'archive', tenders: expiredTenders })}
            disabled={bulkBusy}
            title="Move all expired tenders in the current Inbox view to Passed"
          >
            <Archive className="h-4 w-4" />
            {archivingExpired ? 'Archiving…' : `Archive expired (${expiredTenders.length})`}
          </Button>
        )}

        <LinkButton href={exportCsvUrl} download title="Export filtered Inbox tenders to CSV">
          <Download aria-hidden="true" className="h-4 w-4" />
          Export CSV
        </LinkButton>

        <Button onClick={() => setAddingManual(true)}>
          <Plus className="h-4 w-4" />
          Add tender
        </Button>

        <IconButton
          label="Keyboard shortcuts"
          title="Keyboard shortcuts (?)"
          variant="secondary"
          onClick={() => setShortcutsOpen(true)}
        >
          <CircleHelp aria-hidden="true" className="h-4 w-4" />
        </IconButton>

        {props.headerActions}
      </div>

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
        <Panel className="flex-1">
          <EmptyState
            icon={<TriangleAlert className="h-8 w-8 text-danger" />}
            title="Couldn't load your Inbox"
            body={
              props.loadError
                ? `${props.loadError} Check that Tender Tracker is still running, then try again.`
                : 'Check that Tender Tracker is still running, then try again.'
            }
            action={
              props.onRetry ? (
                <Button variant="primary" onClick={props.onRetry}>
                  <RotateCw className="h-4 w-4" />
                  Retry
                </Button>
              ) : undefined
            }
          />
        </Panel>
      ) : ordered.length === 0 ? (
        <Panel className="flex-1">
          <EmptyState
            icon={<Inbox className="h-8 w-8" />}
            title={filtering ? 'Nothing matches these filters' : 'Your Inbox is clear'}
            body={
              hiddenClosedTenders.length > 0 && !showClosedTenders
                ? `${hiddenClosedTenders.length} closed tender(s) are hidden because their deadline has passed.`
                : filtering
                  ? 'Try removing a filter or clearing the search.'
                  : 'New tenders from your portals will appear here after the next scan.'
            }
            action={
              hiddenClosedTenders.length > 0 && !showClosedTenders ? (
                <Button variant="ghost" onClick={() => setShowClosedTenders(true)}>
                  Show closed
                </Button>
              ) : undefined
            }
          />
        </Panel>
      ) : (
        <div className={SPLIT_GRID_CLASS}>
          <Panel testId="tender-list-pane" className={`overflow-y-auto ${SPLIT_PANE_CLASS}`}>
            {/* Auto-hidden Closed Tenders Banner */}
            {hiddenClosedTenders.length > 0 && !showClosedTenders && (
              <div className="flex items-center justify-between border-b border-line bg-surface-2 px-4 py-2 text-xs">
                <span className="text-ink-muted">
                  <Archive aria-hidden="true" className="mr-1 inline h-3.5 w-3.5 align-[-3px]" />
                  <strong className="text-ink font-semibold">{hiddenClosedTenders.length}</strong> closed tender(s)
                  hidden
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    variant="link-danger"
                    size="inline"
                    onClick={() => setConfirmBulk({ kind: 'delete', tenders: hiddenClosedTenders })}
                    disabled={bulkBusy}
                  >
                    {deletingClosed ? 'Deleting…' : 'Delete now'}
                  </Button>
                  <span aria-hidden="true" className="text-line">
                    •
                  </span>
                  <Button variant="link" size="inline" onClick={() => setShowClosedTenders(true)}>
                    Show closed
                  </Button>
                </div>
              </div>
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
                onTenderUpdated={updated => {
                  props.onTenderUpdated?.(updated);
                }}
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
      <Dialog
        open={Boolean(confirmBulk)}
        onClose={() => setConfirmBulk(null)}
        title={
          confirmBulk?.kind === 'delete'
            ? `Delete ${confirmBulk.tenders.length} closed tender${confirmBulk.tenders.length === 1 ? '' : 's'}?`
            : `Archive ${confirmBulk?.tenders.length ?? 0} expired tender${confirmBulk?.tenders.length === 1 ? '' : 's'}?`
        }
        subtitle={confirmBulk?.kind === 'delete' ? 'This cannot be undone.' : undefined}
        icon={
          <div
            className={`flex h-10 w-10 items-center justify-center rounded-xl ${
              confirmBulk?.kind === 'delete' ? 'bg-danger-soft text-danger' : 'bg-warn-soft text-warn'
            }`}
          >
            {confirmBulk?.kind === 'delete' ? <Trash2 className="h-5 w-5" /> : <Archive className="h-5 w-5" />}
          </div>
        }
        footer={
          <>
            <Button autoFocus onClick={() => setConfirmBulk(null)}>
              Cancel
            </Button>
            <Button
              variant={confirmBulk?.kind === 'delete' ? 'danger' : 'primary'}
              onClick={() => void confirmAndRunBulk()}
            >
              {confirmBulk?.kind === 'delete' ? 'Delete permanently' : 'Move to Passed'}
            </Button>
          </>
        }
      >
        {confirmBulk?.kind === 'delete' ? (
          <p className="text-ink-muted">
            The closed tenders hidden from this Inbox view, and their saved documents, will be permanently removed from
            this computer. They are added to the suppression list, so future scans will not import them again.
          </p>
        ) : (
          <p className="text-ink-muted">
            The expired tenders in this Inbox view will move to <strong className="text-ink">Passed</strong>. Their
            notes are kept, but cached documents are cleaned up after a short grace period. You can reopen them from
            Pipeline → Passed and archived.
          </p>
        )}
      </Dialog>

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
