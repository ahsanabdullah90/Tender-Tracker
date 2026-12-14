import { useEffect, useRef, useState } from 'react';
import { CalendarPlus } from 'lucide-react';
import { Tender } from '../../../shared/types';
import type { TenderMilestone, UpcomingMilestoneItem } from '../../../shared/bidControlTypes';
import { apiJson } from '../../utils/apiClient';
import { EmptyState, Panel } from '../../ui';
import { useTick } from '../../utils/hooks';
import { DAY, isOutcome, stageOf } from './pipelineModel';
import { SECTION_LABEL_CLASS } from '../../ui/panels';

/** Gantt view of the pipeline: per-tender timeline rows on a 5, 8 or 12 week axis. */

const formatAxisLabel = (ms: number) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

interface GanttRowProps {
  tender: Tender;
  milestones?: TenderMilestone[];
  onOpen: (t: Tender) => void;
  onSetResultDate: (tenderId: string, date: string | null) => void;
  pct: (ms: number) => number;
  inAxis: (ms: number) => boolean;
}

/** Label column width; rem so it grows with the Display size setting. */
const GANTT_LABEL_COL = 'grid-cols-[15rem_1fr]';

function GanttRow({ tender: t, milestones = [], onOpen, onSetResultDate, pct, inAxis }: GanttRowProps) {
  const stage = stageOf(t.pipeline_status)!;
  const [editing, setEditing] = useState(false);
  const skipSave = useRef(false);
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
        {milestones.map(m => {
          const ms = new Date(m.due_at).getTime();
          if (Number.isNaN(ms) || !inAxis(ms)) return null;
          return (
            <span
              key={m.id}
              data-testid="gantt-milestone-marker"
              className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-surface bg-warn"
              style={{ left: `${pct(ms)}%` }}
              title={`${m.title} · ${formatAxisLabel(ms)}`}
            />
          );
        })}
        {canSetResult && (
          <div className="absolute right-2 top-1/2 z-20 -translate-y-1/2">
            {editing ? (
              <input
                type="date"
                autoFocus
                aria-label={`Expected result date for ${t.title}`}
                defaultValue={t.result_expected_date?.slice(0, 10) ?? ''}
                onBlur={e => {
                  // Save when the field is left, not on the first keystroke of a typed date.
                  const value = e.currentTarget.value;
                  const cancelled = skipSave.current;
                  skipSave.current = false;
                  if (!cancelled && value && value !== (t.result_expected_date?.slice(0, 10) ?? ''))
                    onSetResultDate(t.id, value);
                  setEditing(false);
                }}
                onKeyDown={e => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                  if (e.key === 'Escape') {
                    skipSave.current = true;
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

const GANTT_RANGES = [5, 8, 12] as const;
export type GanttWeeks = (typeof GANTT_RANGES)[number];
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

export interface GanttProps {
  tenders: Tender[];
  onOpen: (t: Tender) => void;
  onSetResultDate: (tenderId: string, date: string | null) => void;
}

export function Gantt({ tenders, onOpen, onSetResultDate }: GanttProps) {
  const [weeks, setWeeks] = useState<GanttWeeks>(readGanttWeeks);
  const [milestonesByTender, setMilestonesByTender] = useState<Map<string, TenderMilestone[]>>(new Map());
  useEffect(() => {
    let active = true;
    apiJson<{ milestones: UpcomingMilestoneItem[] }>('/api/tenders/milestones/upcoming?days=90')
      .then(res => {
        if (!active || !Array.isArray(res?.milestones)) return;
        const grouped = new Map<string, TenderMilestone[]>();
        for (const item of res.milestones) {
          const list = grouped.get(item.milestone.tender_id) ?? [];
          list.push(item.milestone);
          grouped.set(item.milestone.tender_id, list);
        }
        setMilestonesByTender(grouped);
      })
      .catch(() => {
        /* best-effort load; ignore when offline or unmocked */
      });
    return () => {
      active = false;
    };
  }, []);
  // Starts on the Monday of the current week.
  const [start] = useState(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return d.getTime();
  });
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
  const now = useTick(60_000); // keeps the Today line current
  const today = pct(now);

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
    <GanttRow
      key={t.id}
      tender={t}
      milestones={milestonesByTender.get(t.id)}
      onOpen={onOpen}
      onSetResultDate={onSetResultDate}
      pct={pct}
      inAxis={inAxis}
    />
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
            <div className={`border-b border-line bg-surface-2 px-4 py-1.5 ${SECTION_LABEL_CLASS}`}>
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
