/** Pure logic for the Portals page 14-day strip: scan runs grouped into one cell per Pakistan day. */
import type { PortalScanRun } from '../../../../shared/portalHealth';
import { getPktDateKey } from '../../../../shared/pktDate';

export type RunDayTone = 'danger' | 'warn' | 'ok' | 'none';

export interface RunDay {
  /** PKT `YYYY-MM-DD`. */
  day: string;
  scans: number;
  tone: RunDayTone;
  listed: number;
  newCount: number;
  relevant: number;
  pagesRead: number;
  pagesAvailable: number | null;
  /** One sentence for the tooltip and screen readers. */
  text: string;
}

const DAY_MS = 86_400_000;
const TONE_RANK: Record<RunDayTone, number> = { none: 0, ok: 1, warn: 2, danger: 3 };

function runTone(outcome: PortalScanRun['outcome']): RunDayTone {
  if (outcome === 'ok') return 'ok';
  if (outcome === 'empty') return 'warn';
  return 'danger';
}

function dayLabel(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
}

/**
 * The last `days` Pakistan calendar days, oldest first. Each day takes the worst outcome of its
 * scans (blocked, login needed or error = danger, empty = warn, ok = ok, no scan = none) and the
 * numbers of its latest scan for listed, pages read and pages available; new and relevant are summed.
 */
export function groupRunsByDay(runs: readonly PortalScanRun[], nowMs: number, days = 14): RunDay[] {
  const today = Date.parse(getPktDateKey(nowMs));
  const out: RunDay[] = [];
  const byDay = new Map<string, RunDay>();
  for (let i = days - 1; i >= 0; i--) {
    const day = new Date(today - i * DAY_MS).toISOString().slice(0, 10);
    const cell: RunDay = {
      day,
      scans: 0,
      tone: 'none',
      listed: 0,
      newCount: 0,
      relevant: 0,
      pagesRead: 0,
      pagesAvailable: null,
      text: ''
    };
    out.push(cell);
    byDay.set(day, cell);
  }
  const sorted = [...runs].sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at));
  for (const r of sorted) {
    const cell = byDay.get(getPktDateKey(r.started_at));
    if (!cell) continue;
    cell.scans += 1;
    const tone = runTone(r.outcome);
    if (TONE_RANK[tone] > TONE_RANK[cell.tone]) cell.tone = tone;
    cell.listed = r.listed_count;
    cell.newCount += r.new_count;
    cell.relevant += r.relevant_count;
    cell.pagesRead = r.pages_read;
    cell.pagesAvailable = r.pages_available;
  }
  for (const c of out) {
    const label = dayLabel(c.day);
    if (c.scans === 0) {
      c.text = `${label}: no scan`;
      continue;
    }
    const status = c.tone === 'danger' ? 'a scan failed' : c.tone === 'warn' ? 'page empty' : 'ok';
    const pages = c.pagesAvailable
      ? `, pages ${c.pagesRead} of ${c.pagesAvailable}`
      : c.pagesRead
        ? `, pages ${c.pagesRead}`
        : '';
    c.text =
      `${label}: ${c.scans} ${c.scans === 1 ? 'scan' : 'scans'}, ${status}. ` +
      `Listed ${c.listed}, new ${c.newCount}, relevant ${c.relevant}${pages}`;
  }
  return out;
}
