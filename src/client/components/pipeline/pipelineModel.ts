import { Tender, OpportunityStatus, isResultStatus } from '../../../shared/types';
import { DEFAULT_USD_TO_PKR_RATE, parseEstimatedValue } from '../../utils/format';
import { WEEK_WINDOW_MS } from '../../utils/deadlineWindows';
import { DEADLINE_STATUSES } from '../today/todayData';

/** Pipeline stages, board columns, win rate and status-move rules shared by the board and Gantt views. */

/** Stage names match the OneDrive stage folders: To Be Decided, Planned, In Progress, Submitted, Closed. */
export const STAGES: { status: OpportunityStatus; label: string; bar: string }[] = [
  { status: 'Under Review', label: 'To Be Decided', bar: 'bg-ink-muted' },
  { status: 'Planned', label: 'Planned', bar: 'bg-accent/50' },
  { status: 'Preparing Bid', label: 'In Progress', bar: 'bg-accent' },
  { status: 'Submitted', label: 'Submitted', bar: 'bg-warn' },
  { status: 'Won', label: 'Won', bar: 'bg-ok' },
  { status: 'Lost', label: 'Lost', bar: 'bg-danger' },
  { status: 'Cancelled', label: 'Cancelled', bar: 'bg-ink-muted' }
];

/** Board columns, one per OneDrive stage folder. Won, Lost and Cancelled share the Closed column. */
export const BOARD_COLUMNS: { id: string; label: string; statuses: OpportunityStatus[]; bar: string }[] = [
  { id: 'Under Review', label: 'To Be Decided', statuses: ['Under Review'], bar: 'bg-ink-muted' },
  { id: 'Planned', label: 'Planned', statuses: ['Planned'], bar: 'bg-accent/50' },
  { id: 'Preparing Bid', label: 'In Progress', statuses: ['Preparing Bid'], bar: 'bg-accent' },
  { id: 'Submitted', label: 'Submitted', statuses: ['Submitted'], bar: 'bg-warn' },
  { id: 'Outcome', label: 'Closed', statuses: ['Won', 'Lost', 'Cancelled'], bar: 'bg-ok' }
];

export const DAY = 86_400_000;
export const stageOf = (s: OpportunityStatus) => STAGES.find(x => x.status === s);
export const isOutcome = (s: OpportunityStatus) => isResultStatus(s);

/** Won / (Won + Lost) as a whole percentage, or null when no bid has been decided yet. Cancelled bids don't count. */
export function winRate(tenders: Pick<Tender, 'pipeline_status'>[]) {
  const won = tenders.filter(t => t.pipeline_status === 'Won').length;
  const lost = tenders.filter(t => t.pipeline_status === 'Lost').length;
  const decided = won + lost;
  return { won, lost, percent: decided > 0 ? Math.round((won / decided) * 100) : null };
}

/** Time between publish (or first seen) and closing, as a share already used. */
export function elapsedShare(t: Tender) {
  if (!t.closing_date) return null;
  const end = new Date(t.closing_date).getTime();
  const start = new Date(t.publish_date || t.created_at).getTime();
  if (Number.isNaN(end) || Number.isNaN(start) || end <= start) return null;
  return Math.min(1, Math.max(0, (Date.now() - start) / (end - start)));
}

/** Forward order for Alt+Arrow moves on a card. Lost and Cancelled sit after Submitted, like Won. */
const KEY_ORDER: OpportunityStatus[] = ['Under Review', 'Planned', 'Preparing Bid', 'Submitted', 'Won'];

export function adjacentStatus(current: OpportunityStatus, dir: 1 | -1): OpportunityStatus | null {
  const from = current === 'Lost' || current === 'Cancelled' ? KEY_ORDER.indexOf('Won') : KEY_ORDER.indexOf(current);
  if (from < 0) return null;
  return KEY_ORDER[from + dir] ?? null;
}

/** Choices in a card's "Move to…" menu, in board order, ending with Pass. */
export const MOVE_TARGETS: { status: OpportunityStatus; label: string }[] = [
  ...STAGES.map(s => ({ status: s.status, label: s.label })),
  { status: 'Passed', label: 'Pass (not bidding)' }
];

const ACTIVE_VALUE_STATUSES: readonly OpportunityStatus[] = ['Under Review', 'Planned', 'Preparing Bid', 'Submitted'];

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

export function computePipelineAnalytics(
  working: Tender[],
  nowMs: number,
  usdToPkrRate: number = DEFAULT_USD_TO_PKR_RATE
) {
  const activeBids = working.filter(t => !isOutcome(t.pipeline_status));
  const submittedCount = working.filter(t => t.pipeline_status === 'Submitted').length;
  const rate = winRate(working);
  const closing7dCount = activeBids.filter(t => {
    // Same stages as the Today card and the Today tile: a Submitted bid no longer has a deadline to meet.
    if (!DEADLINE_STATUSES.includes(t.pipeline_status)) return false;
    if (!t.closing_date) return false;
    const ms = new Date(t.closing_date).getTime();
    return Number.isFinite(ms) && ms >= nowMs && ms <= nowMs + WEEK_WINDOW_MS;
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
    value: bidValueSummary(working, usdToPkrRate)
  };
}
