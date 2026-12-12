import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Archive, Calendar, RotateCw, Trash2, TriangleAlert, Undo2 } from 'lucide-react';
import {
  Tender,
  CorrigendumLog,
  OpportunityStatus,
  DocumentQueueStatus,
  isPostSubmissionStatus
} from '../../shared/types';
import { DEFAULT_USD_TO_PKR_RATE, formatPkrCompact } from '../utils/format';
import { apiMutate } from '../utils/apiClient';
import {
  Button,
  EmptyState,
  LinkButton,
  DetailModal,
  Panel,
  Tabs,
  errorMessageOf,
  useToast,
  type LoadState
} from '../ui';
import { Detail, useTick } from './inbox';
import { DeleteTenderModal } from './inbox/DeleteTenderModal';
import { readMutationError } from './inbox/tenderActions';
import { PassConfirmModal } from './pipeline/PassConfirmModal';
import { useLatestRef, useResetOnChange } from '../utils/hooks';
import { LostConfirmModal } from './pipeline/LostConfirmModal';
import { PipelineArchivePanel } from './pipeline/PipelineArchivePanel';
import { STAGES, computePipelineAnalytics, stageOf } from './pipeline/pipelineModel';
import { useHydratedTender } from './pipeline/useHydratedTender';
import { Board, PipelineSkeleton } from './pipeline/PipelineBoard';
import { Gantt } from './pipeline/PipelineGantt';
export { BOARD_COLUMNS, bidValueSummary, winRate } from './pipeline/pipelineModel';
export { GANTT_RANGES } from './pipeline/PipelineGantt';

type View = 'board' | 'gantt';

interface PipelineScreenProps {
  tenders: Tender[];
  /** First-load state of `tenders`. Defaults to 'loaded' (data supplied directly). */
  loadState?: LoadState;
  loadError?: string | null;
  onRetry?: () => void;
  corrigenda: CorrigendumLog[];
  docQueue?: DocumentQueueStatus;
  onStatusChange: (tenderId: string, status: OpportunityStatus) => Promise<void>;
  onSaveNotes: (tenderId: string, notes: string) => Promise<void>;
  onToggleBookmark: (tenderId: string) => void;
  onSetResultDate: (tenderId: string, date: string | null) => void;
  onTenderUpdated?: (tender: Tender) => void;
  onTenderDeleted?: (tenderId: string) => void;
  /** Opens any tender by id (Agency History links in the detail pane). */
  onOpenTender?: (tenderId: string) => void;
  onOpenVault?: () => void;
  focusId?: string | null;
  /** Header-right controls supplied by App (notification bell). */
  headerActions?: React.ReactNode;
  /** Operator USD→PKR rate for valuing USD bids (Upgrade 4.2, `usd_to_pkr_rate`). */
  usdToPkrRate?: number;
  /** True when `tenders` came from `fields=summary` and should hydrate on card open (CL-4). */
  summaryList?: boolean;
}

export function PipelineScreen(props: PipelineScreenProps) {
  const { tenders, corrigenda } = props;
  const loadState: LoadState = props.loadState ?? 'loaded';
  const [view, setView] = useState<View>('board');
  const [openId, setOpenId] = useState<string | null>(props.focusId ?? null);
  const [showArchive, setShowArchive] = useState(false);
  const [passTarget, setPassTarget] = useState<Tender | null>(null);
  const [lostTarget, setLostTarget] = useState<Tender | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Tender | null>(null);
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [lastPassed, setLastPassed] = useState<{ tender: Tender; previousStatus: OpportunityStatus } | null>(null);
  const passUndoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const toast = useToast();

  const [dragId, setDragId] = useState<string | null>(null);
  const [archiveDropOver, setArchiveDropOver] = useState(false);

  const labelOf = (s: OpportunityStatus) => stageOf(s)?.label ?? s;

  /** Toast after a move, with Undo putting the tender back where it was. */
  const announceMove = (tender: Tender, from: OpportunityStatus, to: OpportunityStatus) => {
    toast.success(`Moved to ${labelOf(to)}`, tender.title, {
      id: `pipeline-move-${tender.id}`,
      durationMs: 8000,
      action: {
        label: 'Undo',
        onClick: () => {
          props.onStatusChange(tender.id, from).then(
            () => toast.info(`Moved back to ${labelOf(from)}`, tender.title, { id: `pipeline-move-${tender.id}` }),
            err => toast.error("Couldn't undo the move", errorMessageOf(err))
          );
        }
      }
    });
  };

  const handleStatusChange = async (id: string, status: Tender['pipeline_status']) => {
    if (updatingStatus) return;
    const tender = tenders.find(t => t.id === id);
    const from = tender?.pipeline_status;
    setUpdatingStatus(true);
    try {
      await props.onStatusChange(id, status);
      if (tender && from && from !== status && status !== 'New Opportunity') announceMove(tender, from, status);
    } catch (err) {
      toast.error(`Couldn't move the tender to ${status}`, errorMessageOf(err));
    } finally {
      setUpdatingStatus(false);
    }
  };

  /** Every board move (drag, Move to… menu, Alt+Arrow): Pass and Lost ask first. */
  const moveTender = (tender: Tender, status: OpportunityStatus) => {
    if (status === tender.pipeline_status) return;
    if (status === 'Passed' && isPostSubmissionStatus(tender.pipeline_status)) {
      toast.info(
        "Submitted, Won, and Lost bids can't be moved to Passed",
        'Use Delete if you need to permanently remove this bid.'
      );
      return;
    }
    if (status === 'Passed') setPassTarget(tender);
    else if (status === 'Lost') setLostTarget(tender);
    else void handleStatusChange(tender.id, status);
  };

  // Stable handlers for the memoised cards, always calling the latest moveTender.
  const moveTenderRef = useLatestRef(moveTender);
  const moveCard = useCallback(
    (tender: Tender, status: OpportunityStatus) => moveTenderRef.current(tender, status),
    [moveTenderRef]
  );
  const openCard = useCallback((tender: Tender) => setOpenId(tender.id), []);
  const requestDeleteCard = useCallback((tender: Tender) => setDeleteTarget(tender), []);

  useEffect(() => {
    return () => {
      if (passUndoTimerRef.current) clearTimeout(passUndoTimerRef.current);
    };
  }, []);

  // A new focus request (Today, command palette) opens that card.
  useResetOnChange(props.focusId, focusId => {
    if (focusId) setOpenId(focusId);
  });
  const analyticsNow = useTick(5 * 60_000);

  const working = useMemo(() => tenders.filter(t => stageOf(t.pipeline_status)), [tenders]);
  const passed = useMemo(() => tenders.filter(t => t.pipeline_status === 'Passed'), [tenders]);
  const open = tenders.find(t => t.id === openId) ?? null;
  const { tender: detailTender, updateHydrated } = useHydratedTender(open, Boolean(props.summaryList));

  const analytics = useMemo(
    () => computePipelineAnalytics(working, analyticsNow, props.usdToPkrRate ?? DEFAULT_USD_TO_PKR_RATE),
    [working, analyticsNow, props.usdToPkrRate]
  );

  const openIsPostSubmission = open ? isPostSubmissionStatus(open.pipeline_status) : false;
  const draggedTender = dragId ? tenders.find(t => t.id === dragId) : null;
  const canDropToPassed = Boolean(draggedTender && !isPostSubmissionStatus(draggedTender.pipeline_status));

  const stageButtons = open && (
    <>
      {STAGES.map(s => (
        <Button
          key={s.status}
          size="sm"
          variant={open.pipeline_status === s.status ? 'primary' : 'secondary'}
          aria-pressed={open.pipeline_status === s.status}
          disabled={updatingStatus}
          onClick={() =>
            s.status === 'Lost' && open.pipeline_status !== 'Lost'
              ? setLostTarget(open)
              : void handleStatusChange(open.id, s.status)
          }
        >
          {s.label}
        </Button>
      ))}
      {openIsPostSubmission ? (
        <Button size="sm" variant="danger" disabled={updatingStatus} onClick={() => setDeleteTarget(open)}>
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Delete
        </Button>
      ) : (
        <Button size="sm" variant="danger" disabled={updatingStatus} onClick={() => setPassTarget(open)}>
          Pass
        </Button>
      )}
    </>
  );

  return (
    <div className="flex flex-1 flex-col gap-4 p-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-bold">Pipeline</h1>
        <span className="font-mono text-sm text-ink-muted">{working.length}</span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <LinkButton
            href="/api/export/ics?scope=pipeline"
            download
            title="Download your pipeline deadlines as a calendar file (.ics)"
          >
            <Calendar aria-hidden="true" className="h-4 w-4 text-accent" /> Export .ics
          </LinkButton>
          <button
            type="button"
            aria-expanded={showArchive}
            onClick={() => setShowArchive(s => !s)}
            data-testid="drop-Passed"
            onDragOver={e => {
              if (!canDropToPassed) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              if (!archiveDropOver) setArchiveDropOver(true);
            }}
            onDragLeave={() => setArchiveDropOver(false)}
            onDrop={e => {
              e.preventDefault();
              setArchiveDropOver(false);
              const dragged = tenders.find(t => t.id === dragId);
              setDragId(null);
              if (dragged) moveTender(dragged, 'Passed');
            }}
            className={`inline-flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold text-accent hover:bg-accent-soft ${
              canDropToPassed ? 'outline-2 outline-dashed outline-accent' : ''
            } ${archiveDropOver ? 'bg-accent-soft' : ''}`}
          >
            <Archive className="h-4 w-4" />{' '}
            {canDropToPassed ? 'Drop here to pass' : `Passed and archived (${passed.length})`}
          </button>
          {props.headerActions}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label="Pipeline analytics">
        <Panel className="p-3">
          <div className="text-xs text-ink-muted">Active bids</div>
          <div className="mt-1 font-mono text-lg font-bold">{analytics.activeCount}</div>
          <div className="text-2xs text-ink-muted">{analytics.submittedCount} submitted</div>
        </Panel>
        <Panel className="p-3">
          <div className="text-xs text-ink-muted">Win rate</div>
          <div className="mt-1 font-mono text-lg font-bold" data-testid="win-rate">
            {analytics.winRatePercent !== null ? `${analytics.winRatePercent}%` : '—'}
          </div>
          <div
            className="text-2xs text-ink-muted"
            title="Win rate counts won and lost bids. Passed tenders are not bids."
          >
            {analytics.winRatePercent !== null
              ? `${analytics.wonCount} won · ${analytics.lostCount} lost`
              : 'No results recorded yet'}
          </div>
        </Panel>
        <Panel className="p-3">
          <div className="text-xs text-ink-muted">Closing ≤7d</div>
          <div className="mt-1 font-mono text-lg font-bold">{analytics.closing7dCount}</div>
          <div className="text-2xs text-ink-muted">Active deadlines</div>
        </Panel>
        <Panel className="p-3">
          <div className="text-xs text-ink-muted">Top Track</div>
          <div className="mt-1 truncate text-sm font-bold">{analytics.topDomain}</div>
          <div className="text-2xs text-ink-muted">Most active sector</div>
        </Panel>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3" aria-label="Pipeline value">
        <Panel className="p-3">
          <div className="text-xs text-ink-muted">Active pipeline value</div>
          <div className="mt-1 font-mono text-lg font-bold" data-testid="active-pipeline-value">
            {analytics.value.valued > 0 ? formatPkrCompact(analytics.value.activeValue) : '—'}
          </div>
          <div
            className="text-2xs text-ink-muted"
            data-testid="value-coverage"
            title={
              analytics.value.approx
                ? 'USD estimates are converted at the USD→PKR rate set in Settings, so totals are approximate.'
                : 'Estimated values parsed from the tender notices.'
            }
          >
            {analytics.value.valued} of {analytics.value.considered} bids valued
            {analytics.value.approx ? ' · approx. (USD converted)' : ''}
          </div>
        </Panel>
        <Panel className="p-3">
          <div className="text-xs text-ink-muted">Submitted value</div>
          <div className="mt-1 font-mono text-lg font-bold" data-testid="submitted-value">
            {formatPkrCompact(analytics.value.submittedValue)}
          </div>
          <div className="text-2xs text-ink-muted">Bids awaiting a result</div>
        </Panel>
        <Panel className="p-3">
          <div className="text-xs text-ink-muted">Won value</div>
          <div className="mt-1 font-mono text-lg font-bold" data-testid="won-value">
            {formatPkrCompact(analytics.value.wonValue)}
          </div>
          <div className="text-2xs text-ink-muted">Contracts won</div>
        </Panel>
      </div>

      <Tabs
        label="Pipeline view"
        value={view}
        onChange={setView}
        items={[
          { id: 'board', label: 'Board' },
          { id: 'gantt', label: 'Gantt' }
        ]}
      />

      {lastPassed && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface-2 px-4 py-2.5 text-xs"
        >
          <span>
            Passed <strong className="font-semibold text-ink">{lastPassed.tender.title}</strong>. Undo within 2 minutes
            before cached files are deleted.
          </span>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={async () => {
                const restore = lastPassed;
                if (passUndoTimerRef.current) clearTimeout(passUndoTimerRef.current);
                setLastPassed(null);
                try {
                  await props.onStatusChange(restore.tender.id, restore.previousStatus);
                } catch (err) {
                  toast.error("Couldn't restore the tender", errorMessageOf(err));
                  return;
                }
                setOpenId(restore.tender.id);
              }}
            >
              <Undo2 className="h-3.5 w-3.5" /> Restore to {lastPassed.previousStatus}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setLastPassed(null)}>
              Dismiss
            </Button>
          </div>
        </div>
      )}

      {loadState === 'loading' || loadState === 'idle' ? (
        <PipelineSkeleton />
      ) : loadState === 'error' ? (
        <Panel>
          <EmptyState
            icon={<TriangleAlert className="h-8 w-8 text-danger" />}
            title="Couldn't load your Pipeline"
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
      ) : working.length === 0 && view === 'board' ? (
        <Panel>
          <EmptyState
            title="No tenders in your pipeline"
            body="Choose Track this bid on a tender in the Inbox and it will appear here."
          />
        </Panel>
      ) : view === 'board' ? (
        <Board
          tenders={working}
          docQueue={props.docQueue}
          onOpen={openCard}
          onMove={moveCard}
          onDelete={requestDeleteCard}
          dragId={dragId}
          setDragId={setDragId}
        />
      ) : (
        <Gantt tenders={working} onOpen={openCard} onSetResultDate={props.onSetResultDate} />
      )}

      {showArchive && (
        <PipelineArchivePanel
          passed={passed}
          disabled={updatingStatus}
          onReopen={tenderId => void handleStatusChange(tenderId, 'New Opportunity')}
        />
      )}

      <DetailModal
        open={Boolean(detailTender)}
        onClose={() => setOpenId(null)}
        title={detailTender?.title ?? ''}
        testId="pipeline-tender-detail"
      >
        {detailTender && (
          <Detail
            tender={detailTender}
            corrigenda={corrigenda}
            docQueue={props.docQueue}
            stageActions={stageButtons}
            onPass={openIsPostSubmission ? undefined : () => setPassTarget(detailTender)}
            onSetResultDate={date => props.onSetResultDate(detailTender.id, date)}
            onSaveNotes={props.onSaveNotes}
            onToggleBookmark={() => props.onToggleBookmark(detailTender.id)}
            onOpenVault={props.onOpenVault}
            onTenderUpdated={updated => {
              updateHydrated(updated);
              props.onTenderUpdated?.(updated);
            }}
            onTenderDeleted={id => {
              setOpenId(null);
              props.onTenderDeleted?.(id);
            }}
            onOpenTender={props.onOpenTender}
          />
        )}
      </DetailModal>

      {passTarget && (
        <PassConfirmModal
          tender={passTarget}
          isOpen={Boolean(passTarget)}
          onClose={() => setPassTarget(null)}
          onConfirmPass={async tenderId => {
            const passedTender = passTarget;
            await props.onStatusChange(tenderId, 'Passed');
            setOpenId(null);
            setPassTarget(null);
            if (passUndoTimerRef.current) clearTimeout(passUndoTimerRef.current);
            setLastPassed({ tender: passedTender, previousStatus: passedTender.pipeline_status });
            passUndoTimerRef.current = setTimeout(() => {
              passUndoTimerRef.current = null;
              setLastPassed(null);
            }, 120_000);
          }}
        />
      )}

      {lostTarget && (
        <LostConfirmModal
          key={lostTarget.id}
          tender={lostTarget}
          isOpen={Boolean(lostTarget)}
          onClose={() => setLostTarget(null)}
          onConfirmLost={async tenderId => {
            const target = lostTarget;
            await props.onStatusChange(tenderId, 'Lost');
            setLostTarget(null);
            announceMove(target, target.pipeline_status, 'Lost');
          }}
        />
      )}

      {deleteTarget && (
        <DeleteTenderModal
          tender={deleteTarget}
          isOpen={Boolean(deleteTarget)}
          onClose={() => setDeleteTarget(null)}
          onConfirmDelete={async (tenderId, deleteReason) => {
            const target = deleteTarget;
            try {
              await apiMutate(
                `/api/tenders/${tenderId}`,
                'DELETE',
                deleteReason ? { reason: deleteReason } : undefined
              );
            } catch (err) {
              throw new Error(readMutationError(err, 'Failed to delete tender'), { cause: err });
            }
            if (openId === tenderId) setOpenId(null);
            setDeleteTarget(null);
            props.onTenderDeleted?.(tenderId);
            toast.info('Bid deleted', target.title);
          }}
        />
      )}
    </div>
  );
}
