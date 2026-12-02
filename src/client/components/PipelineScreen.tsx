import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Archive, Calendar, ExternalLink, RotateCw, TriangleAlert, Undo2 } from 'lucide-react';
import { Tender, CorrigendumLog, OpportunityStatus, DocumentQueueStatus } from '../../shared/types';
import { isSafeHttpUrl } from '../../shared/documentUtils';
import { DEFAULT_USD_TO_PKR_RATE, formatPkrCompact } from '../utils/format';
import {
  Button,
  EmptyState,
  LinkButton,
  Panel,
  SlideOver,
  Tabs,
  errorMessageOf,
  useToast,
  type LoadState
} from '../ui';
import { Detail, useTick } from './inbox';
import { PassConfirmModal } from './pipeline/PassConfirmModal';
import { useResetOnChange } from '../utils/hooks';
import { LostConfirmModal } from './pipeline/LostConfirmModal';
import { DAY, STAGES, bidValueSummary, isOutcome, stageOf, winRate } from './pipeline/pipelineModel.js';
import { Board, PipelineSkeleton } from './pipeline/PipelineBoard.js';
import { Gantt } from './pipeline/PipelineGantt.js';
export { BOARD_COLUMNS, bidValueSummary, winRate } from './pipeline/pipelineModel.js';
export { GANTT_RANGES } from './pipeline/PipelineGantt.js';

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
  onAcknowledgeCorrigendum: (logId: string) => Promise<void>;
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
}

export function PipelineScreen(props: PipelineScreenProps) {
  const { tenders, corrigenda } = props;
  const loadState: LoadState = props.loadState ?? 'loaded';
  const [view, setView] = useState<View>('board');
  const [openId, setOpenId] = useState<string | null>(props.focusId ?? null);
  const [showArchive, setShowArchive] = useState(false);
  const [passTarget, setPassTarget] = useState<Tender | null>(null);
  const [lostTarget, setLostTarget] = useState<Tender | null>(null);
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
    if (status === 'Passed') setPassTarget(tender);
    else if (status === 'Lost') setLostTarget(tender);
    else void handleStatusChange(tender.id, status);
  };

  // Stable handlers for the memoised cards, always calling the latest moveTender.
  const moveTenderRef = useRef(moveTender);
  useLayoutEffect(() => {
    moveTenderRef.current = moveTender;
  });
  const moveCard = useCallback(
    (tender: Tender, status: OpportunityStatus) => moveTenderRef.current(tender, status),
    []
  );
  const openCard = useCallback((tender: Tender) => setOpenId(tender.id), []);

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

  const working = tenders.filter(t => stageOf(t.pipeline_status));
  const passed = tenders.filter(t => t.pipeline_status === 'Passed');
  const open = tenders.find(t => t.id === openId) ?? null;

  const analytics = useMemo(() => {
    const activeBids = working.filter(t => !isOutcome(t.pipeline_status));
    const submittedCount = working.filter(t => t.pipeline_status === 'Submitted').length;
    const rate = winRate(working);
    const nowMs = analyticsNow;
    const closing7dCount = activeBids.filter(t => {
      if (!t.closing_date) return false;
      const ms = new Date(t.closing_date).getTime();
      return Number.isFinite(ms) && ms >= nowMs && ms <= nowMs + 7 * DAY;
    }).length;
    const domainCounts = new Map<string, number>();
    for (const t of working) {
      for (const d of t.domain_tracks || []) {
        domainCounts.set(d, (domainCounts.get(d) || 0) + 1);
      }
    }
    const topDomain = [...domainCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'None';
    return {
      activeCount: activeBids.length,
      submittedCount,
      wonCount: rate.won,
      lostCount: rate.lost,
      winRatePercent: rate.percent,
      closing7dCount,
      topDomain,
      value: bidValueSummary(working, props.usdToPkrRate ?? DEFAULT_USD_TO_PKR_RATE)
    };
  }, [working, analyticsNow, props.usdToPkrRate]);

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
      <Button size="sm" variant="danger" disabled={updatingStatus} onClick={() => setPassTarget(open)}>
        Pass
      </Button>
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
              if (!dragId) return;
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
              dragId ? 'outline-2 outline-dashed outline-accent' : ''
            } ${archiveDropOver ? 'bg-accent-soft' : ''}`}
          >
            <Archive className="h-4 w-4" /> {dragId ? 'Drop here to pass' : `Passed and archived (${passed.length})`}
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
          dragId={dragId}
          setDragId={setDragId}
        />
      ) : (
        <Gantt tenders={working} onOpen={openCard} onSetResultDate={props.onSetResultDate} />
      )}

      {showArchive && (
        <Panel>
          {passed.length === 0 ? (
            <EmptyState title="Nothing archived" />
          ) : (
            passed.map(t => (
              <div
                key={t.id}
                className="flex items-center justify-between gap-3 border-b border-line px-4 py-3 last:border-b-0"
              >
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold">{t.title}</div>
                  <div className="flex items-center gap-2 truncate text-body-sm text-ink-muted">
                    <span>{t.organization}</span>
                    <span>•</span>
                    <span>{t.portal_name}</span>
                    {t.reference_no && (
                      <>
                        <span>•</span>
                        <span className="font-mono">{t.reference_no}</span>
                      </>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {isSafeHttpUrl(t.direct_url) && (
                    <a
                      href={t.direct_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold text-accent hover:bg-accent-soft"
                    >
                      Open <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                  <Button
                    size="sm"
                    disabled={updatingStatus}
                    onClick={() => void handleStatusChange(t.id, 'New Opportunity')}
                  >
                    Reopen
                  </Button>
                </div>
              </div>
            ))
          )}
        </Panel>
      )}

      <SlideOver open={Boolean(open)} onClose={() => setOpenId(null)} title={open?.title ?? ''}>
        {open && (
          <div className="-mx-5 -my-4">
            <Detail
              tender={open}
              corrigenda={corrigenda}
              docQueue={props.docQueue}
              stageActions={stageButtons}
              onPass={() => setPassTarget(open)}
              onSetResultDate={date => props.onSetResultDate(open.id, date)}
              onAcknowledgeCorrigendum={props.onAcknowledgeCorrigendum}
              onSaveNotes={props.onSaveNotes}
              onToggleBookmark={() => props.onToggleBookmark(open.id)}
              onOpenVault={props.onOpenVault}
              onTenderUpdated={props.onTenderUpdated}
              onTenderDeleted={id => {
                setOpenId(null);
                props.onTenderDeleted?.(id);
              }}
              onOpenTender={props.onOpenTender}
            />
          </div>
        )}
      </SlideOver>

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
    </div>
  );
}
