import { AlertMarker } from '../alerts/AlertMarker';
import { memo, useState } from 'react';
import { MoveRight, Paperclip, Trash2 } from 'lucide-react';
import {
  Tender,
  OpportunityStatus,
  DocumentQueueStatus,
  isPostSubmissionStatus,
  isPreSubmissionStatus
} from '../../../shared/types';
import { Button, Chip, DeadlineChip, DocStatusChip, LoadingRegion, MenuButton, Skeleton } from '../../ui';
import { deadlineProvenance, getTenderDocProcessingState } from '../inbox/detailHelpers';
import { useTick } from '../../utils/hooks';
import { BOARD_COLUMNS, DAY, MOVE_TARGETS, adjacentStatus, elapsedShare, stageOf } from './pipelineModel';

/** Kanban board view of the pipeline: cards, drop zones and the loading skeleton. */

/** Time-used bar on an open card; updates itself each minute so the board does not have to. */
function ElapsedBar({ tender }: { tender: Tender }) {
  const now = useTick(60_000);
  const share = elapsedShare(tender);
  if (share === null) return null;
  const urgent = tender.closing_date ? new Date(tender.closing_date).getTime() - now < DAY : false;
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
  /** Whether the document queue is working on this tender (a boolean, so SSE updates skip unchanged cards). */
  inActiveQueue?: boolean;
  /** These five take the tender (or its id), so one stable function serves every card. */
  onOpen: (t: Tender) => void;
  onMove: (t: Tender, status: OpportunityStatus) => void;
  onDelete?: (t: Tender) => void;
  onRecordResult?: (t: Tender) => void;
  onDragChange: (id: string | null) => void;
  dragging: boolean;
}

/** Memoised: a card re-renders only when its own tender, queue state or drag state changes. */
const Card = memo(function Card({
  tender,
  inActiveQueue = false,
  onOpen,
  onMove,
  onDelete,
  onRecordResult,
  onDragChange,
  dragging
}: CardProps) {
  const open = isPreSubmissionStatus(tender.pipeline_status);
  const postSubmission = isPostSubmissionStatus(tender.pipeline_status);
  const provenance = deadlineProvenance(tender);
  const docState = getTenderDocProcessingState(tender, inActiveQueue);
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
            ) : tender.pipeline_status === 'Cancelled' ? (
              <Chip>Cancelled</Chip>
            ) : (
              <DeadlineChip closingDate={tender.closing_date} />
            )}
            {Boolean(tender.needs_review) && (
              <Chip tone="danger" title="A change (such as an amendment) needs checking">
                Check change
              </Chip>
            )}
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
            {tender.checklist_summary &&
              tender.checklist_summary.total - tender.checklist_summary.na > 0 &&
              (() => {
                const activeTotal = tender.checklist_summary!.total - tender.checklist_summary!.na;
                const ready = tender.checklist_summary!.ready;
                return (
                  <Chip tone={ready === activeTotal ? 'ok' : 'neutral'} title="Submission checklist readiness">
                    {ready}/{activeTotal} ready
                  </Chip>
                );
              })()}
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
            <AlertMarker tenderId={tender.id} amended={Boolean(tender.has_corrigendum)} />
          </span>
        </div>
      </button>
      {tender.pipeline_status === 'Submitted' && onRecordResult && (
        <Button size="sm" className="mt-1 w-full" onClick={() => onRecordResult(tender)}>
          Record result
        </Button>
      )}
      <div className="absolute right-1.5 top-1.5">
        <MenuButton
          label={`Move ${tender.title} to…`}
          triggerTitle="Move to…"
          triggerContent={<MoveRight aria-hidden="true" className="h-4 w-4" />}
          triggerClassName="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-ink-muted hover:bg-surface-2 hover:text-ink"
          menuClassName="min-w-48"
          items={[
            ...MOVE_TARGETS.filter(
              m => m.status !== tender.pipeline_status && !(postSubmission && m.status === 'Passed')
            ).map(m => ({
              id: m.status,
              label: m.label,
              tone: m.status === 'Passed' || m.status === 'Lost' ? ('danger' as const) : undefined,
              onSelect: () => onMove(tender, m.status)
            })),
            ...(postSubmission && onDelete
              ? [
                  {
                    id: 'delete',
                    label: 'Delete bid…',
                    icon: <Trash2 className="h-4 w-4" />,
                    tone: 'danger' as const,
                    onSelect: () => onDelete(tender)
                  }
                ]
              : [])
          ]}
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

export interface BoardProps {
  tenders: Tender[];
  docQueue?: DocumentQueueStatus;
  onOpen: (t: Tender) => void;
  onMove: (t: Tender, status: OpportunityStatus) => void;
  onDelete?: (t: Tender) => void;
  /** Asks for the result of a Submitted bid. */
  onRecordResult?: (t: Tender) => void;
  dragId: string | null;
  setDragId: (id: string | null) => void;
}

/** One drop target: a stage column, or the Won / Lost / Cancelled parts of the Closed column. */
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
            inActiveQueue={props.docQueue?.activeTenderIds?.includes(t.id) ?? false}
            onOpen={props.onOpen}
            onMove={props.onMove}
            onDelete={props.onDelete}
            onRecordResult={props.onRecordResult}
            onDragChange={props.setDragId}
            dragging={props.dragId === t.id}
          />
        ))
      )}
    </div>
  );
}

export function Board(props: BoardProps) {
  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-[repeat(5,minmax(0,360px))]">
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
export function PipelineSkeleton() {
  return (
    <LoadingRegion
      label="Loading pipeline…"
      className="grid gap-4 md:grid-cols-2 xl:grid-cols-[repeat(5,minmax(0,360px))]"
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
