import { useMemo, useState } from 'react';
import { Calendar, ChevronDown, X } from 'lucide-react';
import { Tender } from '../../../shared/types';
import { getPktDateKey } from '../../../shared/pktDate';

export const RUNWAY_DAYS = 15;
export const RUNWAY_PANEL_ID = 'deadline-runway-panel';
const OPEN_KEY = 'tt_deadline_strip_open';

interface DeadlineRunwayProps {
  tenders: Tender[];
  selectedDate: string | null;
  onSelectDate: (date: string | null) => void;
}

export interface DayBucket {
  dateStr: string; // YYYY-MM-DD
  weekday: string; // 'Today', 'Tmrw', 'Fri'
  dayNum: string; // '7'
  dayLabel: string; // 'Today', 'Tomorrow', 'Fri 7'
  isToday: boolean;
  tenders: Tender[];
  urgentCount: number; // < 24 hours
  warningCount: number; // 1 - 3 days
  normalCount: number; // > 3 days
}

/** Buckets tenders into the next 15 PKT calendar days. */
export function buildRunwayDays(tenders: Tender[], nowMs: number = Date.now()): DayBucket[] {
  const todayPktKey = getPktDateKey(nowMs);
  const [yearNum, monthNum, dayNum] = todayPktKey.split('-').map(Number);
  const days: DayBucket[] = [];

  for (let i = 0; i < RUNWAY_DAYS; i++) {
    // Anchor at UTC noon of the PKT date so formatting with Asia/Karachi never shifts calendar day.
    const noonMs = Date.UTC(yearNum, monthNum - 1, dayNum + i, 12, 0, 0);
    const d = new Date(noonMs);
    const weekdayShort = d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'Asia/Karachi' });
    const num = d.toLocaleDateString('en-US', { day: 'numeric', timeZone: 'Asia/Karachi' });

    days.push({
      dateStr: getPktDateKey(noonMs),
      weekday: i === 0 ? 'Today' : i === 1 ? 'Tmrw' : weekdayShort,
      dayNum: num,
      dayLabel: i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : `${weekdayShort} ${num}`,
      isToday: i === 0,
      tenders: [],
      urgentCount: 0,
      warningCount: 0,
      normalCount: 0
    });
  }

  // Populate tenders into PKT calendar-day buckets
  for (const tender of tenders) {
    if (!tender.closing_date) continue;
    const tenderDateStr = getPktDateKey(tender.closing_date);
    if (!tenderDateStr) continue;
    const bucket = days.find(b => b.dateStr === tenderDateStr);
    if (bucket) {
      bucket.tenders.push(tender);
      const diffHours = (new Date(tender.closing_date).getTime() - nowMs) / 3600000;
      if (diffHours <= 24) bucket.urgentCount++;
      else if (diffHours <= 72) bucket.warningCount++;
      else bucket.normalCount++;
    }
  }

  return days;
}

export function countRunwayTenders(tenders: Tender[], nowMs: number = Date.now()): number {
  return buildRunwayDays(tenders, nowMs).reduce((acc, d) => acc + d.tenders.length, 0);
}

function readOpen(): boolean {
  try {
    return localStorage.getItem(OPEN_KEY) === '1';
  } catch {
    return false;
  }
}

/** Open/closed state of the deadline strip, remembered in localStorage (collapsed by default). */
export function useDeadlineStripOpen(): [boolean, () => void] {
  const [open, setOpen] = useState<boolean>(readOpen);
  const toggle = () => {
    setOpen(prev => {
      const next = !prev;
      try {
        localStorage.setItem(OPEN_KEY, next ? '1' : '0');
      } catch {
        /* storage blocked: the choice lasts until the page reloads */
      }
      return next;
    });
  };
  return [open, toggle];
}

/** Compact control that shows and hides the 15-day deadline strip. */
export function DeadlineStripToggle({ count, open, onToggle }: { count: number; open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      aria-controls={RUNWAY_PANEL_ID}
      data-testid="deadline-strip-toggle"
      className="inline-flex h-8 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-line bg-surface px-3 text-xs font-semibold text-ink hover:bg-surface-2 aria-expanded:border-accent aria-expanded:text-accent"
    >
      <Calendar aria-hidden="true" className="h-3.5 w-3.5 text-accent" />
      Closing in {RUNWAY_DAYS} days: <span className="font-mono">{count}</span>
      <ChevronDown aria-hidden="true" className={`h-3 w-3 transition-transform ${open ? 'rotate-180' : ''}`} />
    </button>
  );
}

export function DeadlineRunway({ tenders, selectedDate, onSelectDate }: DeadlineRunwayProps) {
  const runwayDays = useMemo(() => buildRunwayDays(tenders), [tenders]);
  const totalRunwayTenders = runwayDays.reduce((acc, d) => acc + d.tenders.length, 0);

  return (
    <div
      id={RUNWAY_PANEL_ID}
      role="region"
      aria-label={`Closing dates, next ${RUNWAY_DAYS} days`}
      className="min-w-0 rounded-xl border border-line bg-surface p-3"
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Calendar aria-hidden="true" className="h-4 w-4 text-accent" />
          <span className="text-xs font-bold uppercase tracking-wider text-ink-muted">
            Closing dates (next {RUNWAY_DAYS} days)
          </span>
          <span className="inline-flex items-center rounded-full bg-accent-soft px-2 py-0.5 text-xs font-semibold text-accent">
            {totalRunwayTenders} active deadlines
          </span>
        </div>

        {selectedDate && (
          <button
            type="button"
            onClick={() => onSelectDate(null)}
            className="flex cursor-pointer items-center gap-1 rounded px-2 py-0.5 text-xs font-semibold text-ink-muted hover:bg-surface-2 hover:text-ink"
          >
            <X aria-hidden="true" className="h-3 w-3" />
            Clear runway filter ({selectedDate})
          </button>
        )}
      </div>

      {/* 15-day grid: each cell keeps a minimum width and the strip scrolls instead of labels overlapping */}
      <div className="overflow-x-auto pb-1">
        <div
          className="grid gap-1.5 text-center"
          style={{ gridTemplateColumns: `repeat(${RUNWAY_DAYS}, minmax(3rem, 1fr))` }}
        >
          {runwayDays.map(bucket => {
            const isSelected = selectedDate === bucket.dateStr;
            const count = bucket.tenders.length;
            const hasTenders = count > 0;
            const countTone =
              bucket.urgentCount > 0 ? 'text-danger' : bucket.warningCount > 0 ? 'text-warn' : 'text-ink';

            return (
              <button
                key={bucket.dateStr}
                type="button"
                aria-pressed={isSelected}
                aria-label={`${bucket.dayLabel}: ${count} closing`}
                onClick={() => onSelectDate(isSelected ? null : bucket.dateStr)}
                title={`${bucket.dayLabel}: ${count} tender(s) closing`}
                className={`flex min-w-0 cursor-pointer flex-col items-center rounded-lg border px-1 py-1.5 transition-colors ${
                  isSelected
                    ? 'border-accent bg-accent-soft ring-2 ring-accent'
                    : hasTenders
                      ? 'border-ink-muted/50 bg-surface-2 hover:border-accent'
                      : 'border-line bg-surface hover:border-ink-muted/50 hover:bg-surface-2'
                }`}
              >
                <span
                  className={`whitespace-nowrap text-2xs font-bold leading-tight ${
                    bucket.isToday ? 'text-accent' : 'text-ink-muted'
                  }`}
                >
                  {bucket.weekday}
                </span>
                <span className="whitespace-nowrap text-xs font-semibold leading-tight text-ink">{bucket.dayNum}</span>

                {/* Day dot indicators */}
                <span aria-hidden="true" className="mt-1 flex h-2 items-center justify-center gap-1">
                  {bucket.urgentCount > 0 && <span className="h-2 w-2 rounded-full bg-danger" />}
                  {bucket.warningCount > 0 && <span className="h-2 w-2 rounded-full bg-warn" />}
                  {bucket.normalCount > 0 && <span className="h-2 w-2 rounded-full bg-accent" />}
                </span>

                <span className={`mt-0.5 font-mono text-xs font-semibold ${hasTenders ? countTone : 'text-ink-muted'}`}>
                  {hasTenders ? count : '–'}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
