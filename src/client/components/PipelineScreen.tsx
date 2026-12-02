import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  Calendar,
  CalendarPlus,
  ExternalLink,
  MoveRight,
  Paperclip,
  RotateCw,
  TriangleAlert,
  Undo2
} from 'lucide-react';
import { Tender, CorrigendumLog, OpportunityStatus, DocumentQueueStatus } from '../../shared/types';
import { isSafeHttpUrl } from '../../shared/documentUtils';
import { DEFAULT_USD_TO_PKR_RATE, formatPkrCompact, parseEstimatedValue } from '../utils/format';
import {
  Button,
  Chip,
  DeadlineChip,
  DocStatusChip,
  EmptyState,
  LinkButton,
  LoadingRegion,
  MenuButton,
  Panel,
  Skeleton,
  SlideOver,
  Tabs,
  errorMessageOf,
  useToast,
  type LoadState
} from '../ui';
import { Detail, deadlineProvenance, getTenderDocProcessingState, useTick } from './inbox';
import { PassConfirmModal } from './pipeline/PassConfirmModal';
import { LostConfirmModal } from './pipeline/LostConfirmModal';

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

const ACTIVE_VALUE_STATUSES: readonly OpportunityStatus[] = ['Under Review', 'Preparing Bid', 'Submitted'];

/** Sums parsed PKR values per stage group for the Pipeline Analytics value cards (Upgrade 4.2). */
export function bidValueSummary(tenders: Tender[], usdToPkrRate: number = DEFAULT_USD_TO_PKR_RATE) {
  let activeValue = 0;
  let submittedValue = 0;
  let wonValue = 0;
  let valued = 0;
  let considered = 0;
  let approx = false;
  for (const t of tenders) {
    const isActive = ACTIVE_VALUE_STATUSES.includes(t.pipeline_status);
    const isWon = t.pipeline_status === 'Won';
    if (!isActive && !isWon) continue;
    considered++;
    const parsed = parseEstimatedValue(t.estimated_value, usdToPkrRate);
    if (!parsed) continue;
    valued++;
    if (parsed.approx) approx = true;
    if (isActive) activeValue += parsed.pkr;
    if (t.pipeline_status === 'Submitted') submittedValue += parsed.pkr;
    if (isWon) wonValue += parsed.pkr;
  }
  return { activeValue, submittedValue, wonValue, valued, considered, approx };
}

const STAGES: { status: OpportunityStatus; label: string; bar: string }[] = [
  { status: 'Under Review', label: 'Reviewing', bar: 'bg-ink-muted' },
  { status: 'Preparing Bid', label: 'Preparing bid', bar: 'bg-accent' },
  { status: 'Submitted', label: 'Submitted', bar: 'bg-warn' },
  { status: 'Won', label: 'Won', bar: 'bg-ok' },
  { status: 'Lost', label: 'Lost', bar: 'bg-danger' }
];

/** Board columns. Won and Lost share one Outcome column so the board stays four columns wide. */
export const BOARD_COLUMNS: { id: string; label: string; statuses: OpportunityStatus[]; bar: string }[] = [
  { id: 'Under Review', label: 'Reviewing', statuses: ['Under Review'], bar: 'bg-ink-muted' },
  { id: 'Preparing Bid', label: 'Preparing bid', statuses: ['Preparing Bid'], bar: 'bg-accent' },
  { id: 'Submitted', label: 'Submitted', statuses: ['Submitted'], bar: 'bg-warn' },
  { id: 'Outcome', label: 'Outcome', statuses: ['Won', 'Lost'], bar: 'bg-ok' }
];

const DAY = 86_400_000;
const stageOf = (s: OpportunityStatus) => STAGES.find(x => x.status === s);
const isOutcome = (s: OpportunityStatus) => s === 'Won' || s === 'Lost';

/** Won / (Won + Lost) as a whole percentage, or null when no bid has been decided yet. */
export function winRate(tenders: Pick<Tender, 'pipeline_status'>[]) {
  const won = tenders.filter(t => t.pipeline_status === 'Won').length;
  const lost = tenders.filter(t => t.pipeline_status === 'Lost').length;
  const decided = won + lost;
  return { won, lost, percent: decided > 0 ? Math.round((won / decided) * 100) : null };
}

/** Time between publish (or first seen) and closing, as a share already used. */
function elapsedShare(t: Tender) {
  if (!t.closing_date) return null;
  const end = new Date(t.closing_date).getTime();
  const start = new Date(t.publish_date || t.created_at).getTime();
  if (Number.isNaN(end) || Number.isNaN(start) || end <= start) return null;
  return Math.min(1, Math.max(0, (Date.now() - start) / (end - start)));
}

/** Forward order for Alt+Arrow moves on a card. Lost sits after Submitted, like Won. */
const KEY_ORDER: OpportunityStatus[] = ['Under Review', 'Preparing Bid', 'Submitted', 'Won'];

function adjacentStatus(current: OpportunityStatus, dir: 1 | -1): OpportunityStatus | null {
  const from = current === 'Lost' ? KEY_ORDER.indexOf('Won') : KEY_ORDER.indexOf(current);
  if (from < 0) return null;
  return KEY_ORDER[from + dir] ?? null;
}

/** Choices in a card's "Move to…" menu, in board order, ending with Pass. */
const MOVE_TARGETS: { status: OpportunityStatus; label: string }[] = [
  ...STAGES.map(s => ({ status: s.status, label: s.label })),
  { status: 'Passed', label: 'Pass (not bidding)' }
];

/** Time-used bar on an open card; updates itself each minute so the board does not have to. */
function ElapsedBar({ tender }: { tender: Tender }) {
  useTick(60_000);
  const share = elapsedShare(tender);
  if (share === null) return null;
  const urgent = tender.closing_date ? new Date(tender.closing_date).getTime() - Date.now() < DAY : false;
  return (
    <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-chip" aria-hidden="true">
      <div
        className={`h-full rounded-full ${urgent ? 'bg-danger' : 'bg-accent'}`}
        style={{ width: `${Math.round(share * 100)}%` }}
      />
    </div>
  );
}

interface CardProps {
  tender: Tender;
  docQueue?: DocumentQueueStatus;
  /** These three take the tender (or its id), so one stable function serves every card. */
  onOpen: (t: Tender) => void;
  onMove: (t: Tender, status: OpportunityStatus) => void;
  onDragChange: (id: string | null) => void;
  dragging: boolean;
}

/** Memoised: a card re-renders only when its own tender, queue state or drag state changes. */
const Card = memo(function Card({ tender, docQueue, onOpen, onMove, onDragChange, dragging }: CardProps) {
  const open = tender.pipeline_status === 'Under Review' || tender.pipeline_status === 'Preparing Bid';
  const provenance = deadlineProvenance(tender);
  const docState = getTenderDocProcessingState(tender, docQueue);
  return (
    <div
      draggable
      data-testid="pipeline-card"
      data-tender-id={tender.id}
      onDragStart={e => {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', tender.id);
        onDragChange(tender.id);
      }}
      onDragEnd={() => onDragChange(null)}
      className={`group relative ${dragging ? 'opacity-50' : ''}`}
    >
      <button
        onClick={() => onOpen(tender)}
        onKeyDown={e => {
          if (!e.altKey || (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft')) return;
          const next = adjacentStatus(tender.pipeline_status, e.key === 'ArrowRight' ? 1 : -1);
          if (!next) return;
          e.preventDefault();
          onMove(tender, next);
        }}
        aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
        className="block w-full cursor-pointer rounded-lg border border-line bg-surface p-3 pr-10 text-left hover:border-accent"
      >
        <div className="line-clamp-2 text-sm font-semibold leading-snug">{tender.title}</div>
        <div className="mt-1 truncate text-body-sm text-ink-muted">{tender.organization}</div>
        {open && <ElapsedBar tender={tender} />}

        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {tender.pipeline_status === 'Won' ? (
              <Chip tone="ok">Won</Chip>
            ) : tender.pipeline_status === 'Lost' ? (
              <Chip tone="danger">Lost</Chip>
            ) : (
              <DeadlineChip closingDate={tender.closing_date} />
            )}
            {Boolean(tender.needs_review) && <Chip tone="danger">Review</Chip>}
            <DocStatusChip
              kind={docState.kind}
              shortLabel={docState.shortLabel}
              title={docState.bannerTitle}
              testId="card-doc-status"
            />
            {provenance.tone !== 'neutral' && (
              <span title={provenance.title}>
                <Chip tone={provenance.tone}>{provenance.label}</Chip>
              </span>
            )}
          </div>
          <span className="flex items-center gap-1.5">
            {docState.savedCount > 0 && (
              <span
                className="inline-flex items-center gap-0.5 font-mono text-xs text-ink-muted"
                title={`${docState.savedCount} saved document(s)`}
              >
                <Paperclip className="h-3.5 w-3.5" />
                {docState.savedCount}
              </span>
            )}
            {Boolean(tender.has_corrigendum) && <TriangleAlert className="h-4 w-4 text-warn" aria-label="Amended" />}
          </span>
        </div>
      </button>
      <div className="absolute right-1.5 top-1.5">
        <MenuButton
          label={`Move ${tender.title} to…`}
          triggerTitle="Move to…"
          triggerContent={<MoveRight aria-hidden="true" className="h-4 w-4" />}
          triggerClassName="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-ink-muted hover:bg-surface-2 hover:text-ink"
          menuClassName="min-w-48"
          items={MOVE_TARGETS.filter(m => m.status !== tender.pipeline_status).map(m => ({
            id: m.status,
            label: m.label,
            tone: m.status === 'Passed' || m.status === 'Lost' ? ('danger' as const) : undefined,
            onSelect: () => onMove(tender, m.status)
          }))}
        />
      </div>
    </div>
  );
});

function sortCards(list: Tender[]) {
  return list.sort((a, b) => {
    if (Boolean(a.needs_review) !== Boolean(b.needs_review)) {
      return a.needs_review ? -1 : 1;
    }
    return (
      (a.closing_date ? new Date(a.closing_date).getTime() : Infinity) -
      (b.closing_date ? new Date(b.closing_date).getTime() : Infinity)
    );
  });
}

interface BoardProps {
  tenders: Tender[];
  docQueue?: DocumentQueueStatus;
  onOpen: (t: Tender) => void;
  onMove: (t: Tender, status: OpportunityStatus) => void;
  dragId: string | null;
  setDragId: (id: string | null) => void;
}

/** One drop target: a stage column, or the Won / Lost halves of the Outcome column. */
function DropZone({
  status,
  label,
  cards,
  props
}: {
  status: OpportunityStatus;
  label?: string;
  cards: Tender[];
  props: BoardProps;
}) {
  const [over, setOver] = useState(false);
  const dragged = props.dragId ? props.tenders.find(t => t.id === props.dragId) : undefined;
  const canDrop = Boolean(dragged && dragged.pipeline_status !== status);
  return (
    <div
      data-testid={`drop-${status}`}
      onDragOver={e => {
        if (!canDrop) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (!over) setOver(true);
      }}
      onDragLeave={e => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={e => {
        e.preventDefault();
        setOver(false);
        if (dragged && canDrop) props.onMove(dragged, status);
        props.setDragId(null);
      }}
      className={`flex min-h-16 flex-col gap-3 rounded-lg transition-colors ${
        over ? 'bg-accent-soft outline-2 outline-dashed outline-accent' : ''
      }`}
    >
      {label && (
        <h3 className="flex items-center gap-2 px-1 text-xs font-semibold text-ink-muted">
          {label} <span className="font-mono">{cards.length}</span>
        </h3>
      )}
      {cards.length === 0 ? (
        <div className="rounded-lg border border-dashed border-line px-3 py-6 text-center text-ink-muted">
          Drop a tender here
        </div>
      ) : (
        cards.map(t => (
          <Card
            key={t.id}
            tender={t}
            docQueue={props.docQueue}
            onOpen={props.onOpen}
            onMove={props.onMove}
            onDragChange={props.setDragId}
            dragging={props.dragId === t.id}
          />
        ))
      )}
    </div>
  );
}

function Board(props: BoardProps) {
  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-[repeat(4,minmax(0,420px))]">
      {BOARD_COLUMNS.map(stage => {
        const count = props.tenders.filter(t => stage.statuses.includes(t.pipeline_status)).length;
        const zone = (status: OpportunityStatus) => sortCards(props.tenders.filter(t => t.pipeline_status === status));
        return (
          <section
            key={stage.id}
            aria-labelledby={`col-${stage.id.replace(/\s+/g, '-')}`}
            className="flex flex-col gap-3 rounded-xl bg-surface-2 p-3"
          >
            <div className="flex items-center gap-2 px-1">
              <span className={`h-2 w-2 rounded-full ${stage.bar}`} />
              <h2 id={`col-${stage.id.replace(/\s+/g, '-')}`} className="text-sm font-bold">
                {stage.label}
              </h2>
              <span className="font-mono text-xs text-ink-muted" aria-label={`${count} tenders`}>
                {count}
              </span>
            </div>
            {stage.statuses.length === 1 ? (
              <DropZone status={stage.statuses[0]} cards={zone(stage.statuses[0])} props={props} />
            ) : (
              stage.statuses.map(s => (
                <DropZone key={s} status={s} label={stageOf(s)?.label} cards={zone(s)} props={props} />
              ))
            )}
          </section>
        );
      })}
    </div>
  );
}
/** Placeholder board columns shown until the first Pipeline load finishes. */
function PipelineSkeleton() {
  return (
    <LoadingRegion
      label="Loading pipeline…"
      className="grid gap-4 md:grid-cols-2 xl:grid-cols-[repeat(4,minmax(0,420px))]"
    >
      {BOARD_COLUMNS.map(stage => (
        <div key={stage.id} className="flex flex-col gap-3 rounded-xl bg-surface-2 p-3">
          <div className="flex items-center gap-2 px-1">
            <span className={`h-2 w-2 rounded-full ${stage.bar}`} />
            <span className="text-sm font-bold">{stage.label}</span>
          </div>
          {[0, 1].map(i => (
            <div
              key={i}
              data-testid="pipeline-card-skeleton"
              className="space-y-2 rounded-lg border border-line bg-surface p-3"
            >
              <Skeleton className="h-4 w-4/5" />
              <Skeleton className="h-3 w-1/2" />
              <Skeleton className="mt-2 h-1.5 w-full rounded-full" />
            </div>
          ))}
        </div>
      ))}
    </LoadingRegion>
  );
}

const formatAxisLabel = (ms: number) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

interface GanttRowProps {
  tender: Tender;
  onOpen: (t: Tender) => void;
  onSetResultDate: (tenderId: string, date: string | null) => void;
  pct: (ms: number) => number;
  inAxis: (ms: number) => boolean;
}

/** Label column width; rem so it grows with the Display size setting. */
const GANTT_LABEL_COL = 'grid-cols-[15rem_1fr]';

function GanttRow({ tender: t, onOpen, onSetResultDate, pct, inAxis }: GanttRowProps) {
  const stage = stageOf(t.pipeline_status)!;
  const [editing, setEditing] = useState(false);
  const from = new Date(t.publish_date || t.created_at).getTime();
  const resultAt = t.result_expected_date ? new Date(t.result_expected_date).getTime() : null;
  const closeAt = t.closing_date ? new Date(t.closing_date).getTime() : null;
  const hasResult = resultAt !== null && !Number.isNaN(resultAt);
  const canSetResult = !isOutcome(t.pipeline_status);
  return (
    <div className={`group grid ${GANTT_LABEL_COL} items-center border-b border-line last:border-b-0`}>
      <button onClick={() => onOpen(t)} className="min-w-0 cursor-pointer px-4 py-3 text-left hover:bg-surface-2">
        <div className="truncate text-sm font-semibold">{t.title}</div>
        <div className="mt-0.5 flex items-center gap-2 text-xs text-ink-muted">
          <span className={`h-2 w-2 rounded-full ${stage.bar}`} />
          {stage.label}
        </div>
      </button>
      <div className="relative h-12 border-l border-line">
        {hasResult && resultAt >= from && (
          <div
            className={`absolute top-1/2 h-3 -translate-y-1/2 rounded-full ${stage.bar} opacity-80`}
            style={{ left: `${pct(from)}%`, width: `${Math.max(1, pct(resultAt) - pct(from))}%` }}
            title={`${formatAxisLabel(from)} to ${formatAxisLabel(resultAt)}`}
          />
        )}
        {closeAt !== null && inAxis(closeAt) && (
          <span
            className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rotate-45 border-2 border-surface bg-danger"
            style={{ left: `${pct(closeAt)}%` }}
            title={`Closes ${formatAxisLabel(closeAt)}`}
          />
        )}
        {canSetResult && (
          <div className="absolute right-2 top-1/2 z-20 -translate-y-1/2">
            {editing ? (
              <input
                type="date"
                autoFocus
                aria-label={`Expected result date for ${t.title}`}
                defaultValue={t.result_expected_date?.slice(0, 10) ?? ''}
                onChange={e => {
                  if (e.target.value) {
                    onSetResultDate(t.id, e.target.value);
                    setEditing(false);
                  }
                }}
                onBlur={() => setEditing(false)}
                onKeyDown={e => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    setEditing(false);
                  }
                }}
                className="h-8 rounded-lg border border-line bg-surface px-2 font-mono text-xs"
              />
            ) : (
              <button
                type="button"
                onClick={() => setEditing(true)}
                aria-label={`${hasResult ? 'Change' : 'Set'} expected result date for ${t.title}`}
                title={hasResult ? 'Change expected result date' : 'Set expected result date'}
                className={`inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md bg-surface text-ink-muted hover:bg-surface-2 hover:text-ink focus-visible:opacity-100 ${
                  hasResult ? 'opacity-0 group-hover:opacity-100' : 'opacity-60 group-hover:opacity-100'
                }`}
              >
                <CalendarPlus aria-hidden="true" className="h-4 w-4" />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export const GANTT_RANGES = [5, 8, 12] as const;
type GanttWeeks = (typeof GANTT_RANGES)[number];
const GANTT_WEEKS_KEY = 'tt_gantt_weeks';

function readGanttWeeks(): GanttWeeks {
  try {
    const n = Number(localStorage.getItem(GANTT_WEEKS_KEY));
    return (GANTT_RANGES as readonly number[]).includes(n) ? (n as GanttWeeks) : 5;
  } catch {
    /* storage unavailable (private mode): fall back to the default range */
    return 5;
  }
}

interface GanttProps {
  tenders: Tender[];
  onOpen: (t: Tender) => void;
  onSetResultDate: (tenderId: string, date: string | null) => void;
}

function Gantt({ tenders, onOpen, onSetResultDate }: GanttProps) {
  const [weeks, setWeeks] = useState<GanttWeeks>(readGanttWeeks);
  // Starts on the Monday of the current week.
  const start = useMemo(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return d.getTime();
  }, []);
  const chooseWeeks = (w: GanttWeeks) => {
    setWeeks(w);
    try {
      localStorage.setItem(GANTT_WEEKS_KEY, String(w));
    } catch {
      /* storage unavailable: the choice lasts for this visit only */
    }
  };
  const span = weeks * 7 * DAY;
  const pct = (ms: number) => Math.min(100, Math.max(0, ((ms - start) / span) * 100));
  const inAxis = (ms: number) => ms >= start && ms <= start + span;
  useTick(60_000); // keeps the Today line current
  const today = pct(Date.now());

  const active = tenders.filter(t => stageOf(t.pipeline_status));
  const dated = active
    .filter(t => t.closing_date)
    .sort((a, b) => new Date(a.closing_date!).getTime() - new Date(b.closing_date!).getTime());
  const undated = active.filter(t => !t.closing_date);

  if (active.length === 0) {
    return (
      <Panel>
        <EmptyState title="Nothing to chart yet" body="Tenders you track from the Inbox will show up here." />
      </Panel>
    );
  }

  const row = (t: Tender) => (
    <GanttRow key={t.id} tender={t} onOpen={onOpen} onSetResultDate={onSetResultDate} pct={pct} inAxis={inAxis} />
  );

  return (
    <Panel className="overflow-hidden">
      <div className={`grid ${GANTT_LABEL_COL} border-b border-line bg-surface-2 text-xs font-semibold text-ink-muted`}>
        <div className="flex items-center justify-between gap-2 px-4 py-1.5">
          <span>Tender</span>
          <div role="group" aria-label="Timeline range" className="flex rounded-md border border-line bg-surface">
            {GANTT_RANGES.map(w => (
              <button
                key={w}
                type="button"
                aria-pressed={weeks === w}
                aria-label={`${w} weeks`}
                onClick={() => chooseWeeks(w)}
                className={`cursor-pointer px-2 py-1 font-mono text-2xs first:rounded-l-md last:rounded-r-md ${
                  weeks === w ? 'bg-accent text-accent-ink' : 'text-ink-muted hover:bg-surface-2'
                }`}
              >
                {w}w
              </button>
            ))}
          </div>
        </div>
        <div className="relative h-9 overflow-hidden">
          {Array.from({ length: weeks }, (_, i) => (
            <span
              key={i}
              className="absolute top-2.5 whitespace-nowrap pl-2"
              style={{ left: `${(i / weeks) * 100}%` }}
              data-testid="gantt-axis-label"
            >
              {formatAxisLabel(start + i * 7 * DAY)}
            </span>
          ))}
        </div>
      </div>
      <div className="relative">
        {/* Today line, drawn over the timeline column only. */}
        <div className="pointer-events-none absolute inset-y-0 left-[15rem] right-0 z-10" aria-hidden="true">
          <div className="absolute inset-y-0 w-px bg-accent" style={{ left: `${today}%` }}>
            <span className="absolute -top-0 left-1 rounded bg-accent px-1 text-2xs font-semibold text-accent-ink">
              Today
            </span>
          </div>
        </div>
        {dated.map(row)}
        {undated.length > 0 && (
          <>
            <div className="border-b border-line bg-surface-2 px-4 py-1.5 text-xs font-bold uppercase tracking-wider text-ink-muted">
              No deadline stated
            </div>
            {undated.map(row)}
          </>
        )}
      </div>
      <div className="flex flex-wrap gap-5 border-t border-line px-4 py-2 text-xs text-ink-muted">
        <span className="flex items-center gap-2">
          <span className="h-2.5 w-2.5 rotate-45 bg-danger" /> Closing date
        </span>
        <span className="flex items-center gap-2">
          <span className="h-2.5 w-6 rounded-full bg-accent opacity-80" /> Start to expected result
        </span>
        <span className="flex items-center gap-2">
          <CalendarPlus aria-hidden="true" className="h-3.5 w-3.5" /> Set or change the expected result date
        </span>
      </div>
    </Panel>
  );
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

  useEffect(() => {
    if (props.focusId) {
      setOpenId(props.focusId);
    }
  }, [props.focusId]);

  const working = tenders.filter(t => stageOf(t.pipeline_status));
  const passed = tenders.filter(t => t.pipeline_status === 'Passed');
  const open = tenders.find(t => t.id === openId) ?? null;

  const analytics = useMemo(() => {
    const activeBids = working.filter(t => !isOutcome(t.pipeline_status));
    const submittedCount = working.filter(t => t.pipeline_status === 'Submitted').length;
    const rate = winRate(working);
    const nowMs = Date.now();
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
  }, [working, props.usdToPkrRate]);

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
