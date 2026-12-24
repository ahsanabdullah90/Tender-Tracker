import React, { useCallback, useMemo, useState } from 'react';
import { Archive, Calendar, Trash2 } from 'lucide-react';
import {
  Tender,
  CorrigendumLog,
  OpportunityStatus,
  DocumentQueueStatus,
  isPostSubmissionStatus
} from '../../shared/types';
import type { TriageContext } from '../../shared/triageTypes';
import { isBidOutcome, type BidOutcomeStatus } from '../../shared/bidOutcome';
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
import { EMPTY_VALUE, LoadErrorPanel, StatTile } from '../ui/panels';
import { WEEK_LABEL } from '../utils/deadlineWindows';
import { useTick } from '../utils/hooks';
import { Detail } from './inbox';
import { readMutationError } from './inbox/tenderActions';
import { BidOutcomeDialog } from './pipeline/BidOutcomeDialog';
import { TenderConfirmDialog } from './pipeline/TenderConfirmDialog';
import { useLatestRef, useResetOnChange } from '../utils/hooks';
import { PipelineArchivePanel } from './pipeline/PipelineArchivePanel';
import { STAGES, computePipelineAnalytics, stageOf } from './pipeline/pipelineModel';
import { useHydratedTender } from './pipeline/useHydratedTender';
import { Board, PipelineSkeleton } from './pipeline/PipelineBoard';
import { Gantt } from './pipeline/PipelineGantt';
import { withProfileQuery } from '../utils/profileContext';

type View = 'board' | 'gantt';

/** The Pass undo window: the server keeps a passed bid's cached files this long. */
const PASS_UNDO_MS = 120_000;

/** A PKR total, or the shared empty value when nothing is valued yet. */
const valueOrEmpty = (pkr: number) => (pkr > 0 ? formatPkrCompact(pkr) : EMPTY_VALUE);

interface PipelineScreenProps {
  tenders: Tender[];
  /** First-load state of `tenders`. Defaults to 'loaded' (data supplied directly). */
  loadState?: LoadState;
  loadError?: string | null;
  onRetry?: () => void;
  corrigenda: CorrigendumLog[];
  docQueue?: DocumentQueueStatus;
  onStatusChange: (tenderId: string, status: OpportunityStatus, context?: TriageContext) => Promise<void>;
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
  const [resultTarget, setResultTarget] = useState<{ tender: Tender; outcome: BidOutcomeStatus | null } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Tender | null>(null);
  const [updatingStatus, setUpdatingStatus] = useState(false);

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

  /** After a Pass: Restore stays offered for 2 minutes, before the cached files are deleted. */
  const announcePass = (tender: Tender, from: OpportunityStatus) => {
    toast.success('Passed', `${tender.title}. Restore within 2 minutes, before cached files are deleted.`, {
      id: `pipeline-move-${tender.id}`,
      durationMs: PASS_UNDO_MS,
      action: {
        expiresAt: Date.now() + PASS_UNDO_MS,
        label: `Restore to ${labelOf(from)}`,
        onClick: () => {
          props.onStatusChange(tender.id, from).then(
            () => setOpenId(tender.id),
            err => toast.error("Couldn't restore the tender", errorMessageOf(err))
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

  /** Every board move (drag, Move to… menu, Alt+Arrow): Pass, Won, Lost and Cancelled ask first. */
  const moveTender = (tender: Tender, status: OpportunityStatus) => {
    if (status === tender.pipeline_status) return;
    if (status === 'Passed' && isPostSubmissionStatus(tender.pipeline_status)) {
      toast.info(
        "Submitted, Won, Lost and Cancelled bids can't be moved to Passed",
        'Use Delete if you need to permanently remove this bid.'
      );
      return;
    }
    if (status === 'Passed') setPassTarget(tender);
    else if (isBidOutcome(status)) setResultTarget({ tender, outcome: status });
    else void handleStatusChange(tender.id, status);
  };

  // Stable handlers for the memoised cards, always calling the latest moveTender.
  const moveTenderRef = useLatestRef(moveTender);
  const moveCard = useCallback(
    (tender: Tender, status: OpportunityStatus) => moveTenderRef.current(tender, status),
    [moveTenderRef]
  );
  const openCard = useCallback((tender: Tender) => setOpenId(tender.id), []);
  const recordResult = useCallback((tender: Tender) => setResultTarget({ tender, outcome: null }), []);
  const requestDeleteCard = useCallback((tender: Tender) => setDeleteTarget(tender), []);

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
            isBidOutcome(s.status) && open.pipeline_status !== s.status
              ? setResultTarget({ tender: open, outcome: s.status })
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
            href={withProfileQuery('/api/export/ics?scope=pipeline')}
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

      {working.length > 0 && (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label="Pipeline analytics">
            <StatTile
              label="Active bids"
              value={analytics.activeCount}
              hint={`${analytics.submittedCount} submitted`}
            />
            <StatTile
              label="Win rate"
              value={analytics.winRatePercent !== null ? `${analytics.winRatePercent}%` : EMPTY_VALUE}
              valueTestId="win-rate"
              hintTitle="Win rate counts won and lost bids. Passed tenders are not bids."
              hint={
                analytics.winRatePercent !== null
                  ? `${analytics.wonCount} won · ${analytics.lostCount} lost`
                  : 'No results recorded yet'
              }
            />
            <StatTile label={`Closing ${WEEK_LABEL}`} value={analytics.closing7dCount} hint="Active deadlines" />
            <StatTile label="Top keyword group" value={analytics.topDomain} hint="Most active" compactValue />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3" aria-label="Pipeline value">
            <StatTile
              label="Active pipeline value"
              value={analytics.value.valued > 0 ? formatPkrCompact(analytics.value.activeValue) : EMPTY_VALUE}
              valueTestId="active-pipeline-value"
              hintTestId="value-coverage"
              hintTitle={
                analytics.value.approx
                  ? 'USD estimates are converted at the USD→PKR rate set in Settings, so totals are approximate.'
                  : 'Estimated values parsed from the tender notices.'
              }
              hint={`${analytics.value.valued} of ${analytics.value.considered} bids valued${
                analytics.value.approx ? ' · approx. (USD converted)' : ''
              }`}
            />
            <StatTile
              label="Submitted value"
              value={valueOrEmpty(analytics.value.submittedValue)}
              valueTestId="submitted-value"
              hint="Bids awaiting a result"
            />
            <StatTile
              label="Won value"
              value={valueOrEmpty(analytics.value.wonValue)}
              valueTestId="won-value"
              hint="Contracts won"
            />
          </div>
        </>
      )}

      <Tabs
        label="Pipeline view"
        value={view}
        onChange={setView}
        items={[
          { id: 'board', label: 'Board' },
          { id: 'gantt', label: 'Gantt' }
        ]}
      />

      {loadState === 'loading' || loadState === 'idle' ? (
        <PipelineSkeleton />
      ) : loadState === 'error' ? (
        <LoadErrorPanel title="Couldn't load your Pipeline" message={props.loadError} onRetry={props.onRetry} />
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
          onRecordResult={recordResult}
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
        <TenderConfirmDialog
          kind="pass"
          tender={passTarget}
          isOpen={Boolean(passTarget)}
          onClose={() => setPassTarget(null)}
          onConfirm={async (tenderId, passReason) => {
            const passedTender = passTarget;
            await (passReason
              ? props.onStatusChange(tenderId, 'Passed', { pass_reason: passReason })
              : props.onStatusChange(tenderId, 'Passed'));
            setOpenId(null);
            setPassTarget(null);
            announcePass(passedTender, passedTender.pipeline_status);
          }}
        />
      )}

      {resultTarget && (
        <BidOutcomeDialog
          key={resultTarget.tender.id}
          tender={resultTarget.tender}
          initialOutcome={resultTarget.outcome}
          onClose={() => setResultTarget(null)}
          onConfirm={async (outcome, details) => {
            const target = resultTarget.tender;
            await props.onStatusChange(target.id, outcome, {
              outcome_score: details.score,
              outcome_winner: details.winner
            });
            announceMove(target, target.pipeline_status, outcome);
          }}
        />
      )}

      {deleteTarget && (
        <TenderConfirmDialog
          kind="delete"
          tender={deleteTarget}
          isOpen={Boolean(deleteTarget)}
          onClose={() => setDeleteTarget(null)}
          onConfirm={async (tenderId, deleteReason) => {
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
