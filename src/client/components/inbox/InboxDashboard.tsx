import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Sparkles, X } from 'lucide-react';
import type { Tender } from '../../../shared/types';
import type { SupportDeskResponse } from '../../../shared/supportDesk';
import { Button, Chip, Panel } from '../../ui';
import type { CategorySummary } from './inboxDashboardModel';
import { daysToDeadline, priorityReasons, type LearnedPriorityAffinities, type PriorityModelStatus } from './priority';
import { CategoryTile, GroupBySwitch, PortalTile } from './CategoryTile';
import { isAlwaysShownPortalTile, type InboxGroupBy, type PortalTileSummary } from './portalTilesModel';

/** The "By portal" half of the Categories section (state from useInboxHome). */
interface PortalGrouping {
  groupBy: InboxGroupBy;
  setGroupBy: (next: InboxGroupBy) => void;
  portalTiles: PortalTileSummary[];
  portalTilesLoading: boolean;
  openPortal: (key: string) => void;
  /** "Retry all missing" on a portal tile (DR-4). */
  retryMissing?: (key: string, label: string) => void;
  retryingPortalId?: string | null;
  /** Document problems the app cannot fix itself (DR-6). */
  supportDesk?: SupportDeskResponse | null;
}

export interface InboxDashboardProps {
  topPicks: { tender: Tender; score: number }[];
  categories: CategorySummary[];
  byPortal?: PortalGrouping;
  priorityModel?: PriorityModelStatus | null;
  now: number;
  onOpenTender: (id: string) => void;
  onDismissTopPick: (id: string) => void;
  onOpenCategory: (key: string) => void;
  onShowAllTenders: () => void;
}

/*
  Inbox home: a "Top picks" strip of the highest-priority unread tenders (each with a dismiss ×
  button that marks the tender read so the next pick takes its place), then one tile per keyword
  group with bubbles for unread (accent) and closing within 7 days (warning). Groups with no
  open tenders sit behind a "Show empty" toggle. "By portal" swaps the group tiles for one tile
  per portal with a health dot and status line. Everything is a button, so Tab and Enter work.
*/
/** The quiet line under the Top picks heading: what the ranking is based on. */
function topPicksNote(model?: PriorityModelStatus | null): string {
  if (model?.active) {
    return `Ranked from your ${model.totalDecisions} decisions · confidence ${Math.round(model.confidence * 100)}%`;
  }
  if (model?.enabled) return `Learning starts after ${model.minSamples} decisions (${model.totalDecisions} so far)`;
  return 'Unread tenders with the best match and enough time to bid';
}

export function InboxDashboard({
  topPicks,
  categories,
  byPortal,
  priorityModel,
  now,
  onOpenTender,
  onDismissTopPick,
  onOpenCategory,
  onShowAllTenders
}: InboxDashboardProps) {
  const [showEmpty, setShowEmpty] = useState(false);
  const topPicksHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const topPicksListRef = useRef<HTMLUListElement | null>(null);
  const pendingFocusIndexRef = useRef<number | null>(null);

  useEffect(() => {
    const idx = pendingFocusIndexRef.current;
    if (idx === null) return;
    pendingFocusIndexRef.current = null;
    if (topPicks.length === 0) {
      topPicksHeadingRef.current?.focus();
      return;
    }
    const items = topPicksListRef.current?.children;
    const targetItem = items?.[Math.min(idx, topPicks.length - 1)] as HTMLElement | undefined;
    const targetBtn =
      targetItem?.querySelector<HTMLButtonElement>('[data-testid="dismiss-top-pick"]') ??
      targetItem?.querySelector<HTMLButtonElement>('button');
    targetBtn?.focus();
  }, [topPicks]);

  const handleDismissTopPick = (id: string, index: number, viaKeyboard: boolean) => {
    if (viaKeyboard) pendingFocusIndexRef.current = index;
    onDismissTopPick(id);
  };

  const affinities = priorityModel?.active ? priorityModel.affinities : null;
  const portalMode = byPortal?.groupBy === 'portal';
  const portalTiles = byPortal?.portalTiles ?? [];
  const emptyCount = portalMode
    ? portalTiles.filter(t => !isAlwaysShownPortalTile(t)).length
    : categories.filter(c => c.open === 0).length;
  const shown = showEmpty ? categories : categories.filter(c => c.open > 0);
  const shownPortals = showEmpty ? portalTiles : portalTiles.filter(isAlwaysShownPortalTile);

  return (
    <div data-testid="inbox-dashboard" className="space-y-6 lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
      <section aria-labelledby="top-picks-heading">
        <div className="mb-2 flex items-baseline gap-3">
          <h2
            ref={topPicksHeadingRef}
            tabIndex={-1}
            id="top-picks-heading"
            className="flex items-center gap-1.5 text-base font-semibold text-ink"
          >
            <Sparkles aria-hidden="true" className="h-4 w-4 text-accent" />
            Top picks
          </h2>
          <p className="text-xs text-ink-muted">{topPicksNote(priorityModel)}</p>
          {priorityModel?.active && <Chip tone="accent">Learned</Chip>}
        </div>
        {topPicks.length === 0 ? (
          <Panel className="px-4 py-6 text-center text-sm text-ink-muted">
            Nothing unread right now. New matches appear here after the next scan.
          </Panel>
        ) : (
          <ul ref={topPicksListRef} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {topPicks.map(({ tender, score }, index) => (
              <li key={tender.id} className="min-w-0">
                <TopPickCard
                  tender={tender}
                  score={score}
                  affinities={affinities}
                  now={now}
                  onOpen={onOpenTender}
                  onDismiss={(id, viaKeyboard) => handleDismissTopPick(id, index, viaKeyboard)}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="categories-heading">
        <div className="mb-2 flex flex-wrap items-center gap-3">
          <h2 id="categories-heading" className="text-base font-semibold text-ink">
            Categories
          </h2>
          {byPortal && <GroupBySwitch value={byPortal.groupBy} onChange={byPortal.setGroupBy} />}
          {emptyCount > 0 && (
            <Button size="sm" variant="ghost" aria-pressed={showEmpty} onClick={() => setShowEmpty(v => !v)}>
              {showEmpty ? 'Hide empty' : `Show empty (${emptyCount})`}
            </Button>
          )}
          <Button size="sm" variant="link" className="ml-auto" onClick={onShowAllTenders}>
            All tenders
            <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
          </Button>
        </div>
        {portalMode && byPortal?.portalTilesLoading ? (
          <Panel className="px-4 py-6 text-center text-sm text-ink-muted">Loading portals…</Panel>
        ) : (
          <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4 min-[120rem]:grid-cols-6">
            {portalMode
              ? shownPortals.map(t => (
                  <li key={t.key} className="min-w-0">
                    <PortalTile
                      tile={t}
                      onOpen={key => byPortal?.openPortal(key)}
                      onRetryMissing={byPortal?.retryMissing}
                      retrying={byPortal?.retryingPortalId === t.key}
                      supportDesk={byPortal?.supportDesk}
                    />
                  </li>
                ))
              : shown.map(c => (
                  <li key={c.key} className="min-w-0">
                    <CategoryTile summary={c} onOpen={onOpenCategory} />
                  </li>
                ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function TopPickCard({
  tender,
  score,
  affinities,
  now,
  onOpen,
  onDismiss
}: {
  tender: Tender;
  score: number;
  affinities: LearnedPriorityAffinities | null;
  now: number;
  onOpen: (id: string) => void;
  onDismiss: (id: string, viaKeyboard: boolean) => void;
}) {
  const reasons = priorityReasons(tender, now, affinities);
  const days = daysToDeadline(tender, now);
  const soon = days !== null && days >= 0 && days < 7;
  return (
    <div
      data-tender-id={tender.id}
      className="relative flex h-full w-full rounded-xl border border-line bg-surface transition-colors hover:border-accent hover:bg-surface-2"
    >
      <button
        type="button"
        onClick={() => onOpen(tender.id)}
        className="flex h-full w-full cursor-pointer flex-col gap-1.5 rounded-xl p-3 text-left"
      >
        <span className="flex items-start gap-2 pr-7">
          <span className="line-clamp-2 min-w-0 flex-1 text-sm font-semibold leading-snug text-ink">
            {tender.title}
          </span>
          <span
            className="shrink-0 rounded-full bg-accent-soft px-2 py-0.5 font-mono text-2xs font-semibold text-accent"
            title="Priority score (0-100): the match, deadline and AI fit combined into one ranking"
          >
            Priority {score}
          </span>
        </span>
        <span className="truncate text-xs text-ink-muted" title={tender.organization || undefined}>
          {tender.organization || tender.portal_name}
        </span>
        <span className="mt-auto flex flex-wrap gap-1">
          {reasons.map(r => (
            <Chip
              key={r}
              tone={
                r.endsWith('% match') ||
                r.startsWith('AI fit ') ||
                r === 'AI rescue' ||
                r === 'Preferred buyer' ||
                r === 'Strong sector' ||
                r === 'Matches your picks'
                  ? 'accent'
                  : r.startsWith('Closes') && soon
                    ? 'warn'
                    : 'neutral'
              }
            >
              {r}
            </Chip>
          ))}
        </span>
      </button>
      <button
        type="button"
        data-testid="dismiss-top-pick"
        onClick={e => onDismiss(tender.id, e.detail === 0)}
        aria-label={`Dismiss ${tender.title} from Top picks`}
        title="Remove from Top picks (keeps tender in Inbox)"
        className="absolute right-2 top-2.5 inline-flex h-6 w-6 min-h-[24px] min-w-[24px] cursor-pointer items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-line hover:text-ink"
      >
        <X aria-hidden="true" className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
