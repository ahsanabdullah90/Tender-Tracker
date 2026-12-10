import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Sparkles, X } from 'lucide-react';
import type { Tender } from '../../../shared/types';
import { Button, Chip, Panel } from '../../ui';
import { type CategorySummary, categoryBubbleLabel } from './inboxDashboardModel';
import { daysToDeadline, priorityReasons } from './priority';

export interface InboxDashboardProps {
  topPicks: { tender: Tender; score: number }[];
  categories: CategorySummary[];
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
  open tenders sit behind a "Show empty" toggle. Everything is a button, so Tab and Enter work.
*/
export function InboxDashboard({
  topPicks,
  categories,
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

  const emptyCount = categories.filter(c => c.open === 0).length;
  const shown = showEmpty ? categories : categories.filter(c => c.open > 0);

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
          <p className="text-xs text-ink-muted">Unread tenders with the best match and enough time to bid</p>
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
        <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4 min-[120rem]:grid-cols-6">
          {shown.map(c => (
            <li key={c.key} className="min-w-0">
              <CategoryTile summary={c} onOpen={onOpenCategory} />
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function TopPickCard({
  tender,
  score,
  now,
  onOpen,
  onDismiss
}: {
  tender: Tender;
  score: number;
  now: number;
  onOpen: (id: string) => void;
  onDismiss: (id: string, viaKeyboard: boolean) => void;
}) {
  const reasons = priorityReasons(tender, now);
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
            title="Priority score (0-100)"
          >
            <span className="sr-only">Priority </span>
            {score}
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
                r.endsWith('% match') || r.startsWith('AI fit ') || r === 'AI rescue'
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

function CategoryTile({ summary, onOpen }: { summary: CategorySummary; onOpen: (key: string) => void }) {
  const empty = summary.open === 0;
  return (
    <button
      type="button"
      onClick={() => onOpen(summary.key)}
      data-testid="category-tile"
      className={`flex h-full w-full cursor-pointer flex-col gap-2 rounded-xl border border-line bg-surface p-3 text-left transition-colors hover:border-accent hover:bg-surface-2 ${
        empty ? 'opacity-70' : ''
      }`}
    >
      <span className="line-clamp-2 text-sm font-semibold leading-snug text-ink">
        {summary.label}
        <span className="sr-only">: {categoryBubbleLabel(summary)}</span>
      </span>
      <span aria-hidden="true" className="mt-auto flex flex-wrap items-center gap-1.5 text-xs">
        <span
          className={`inline-flex min-w-7 items-center justify-center rounded-full px-2 py-0.5 font-semibold ${
            summary.unread > 0 ? 'bg-accent text-accent-ink' : 'bg-surface-2 text-ink-muted'
          }`}
          title="Unread"
        >
          {summary.unread}
        </span>
        {summary.closingSoon > 0 && (
          <span
            className="inline-flex items-center rounded-full bg-warn px-2 py-0.5 font-semibold text-warn-ink"
            title="Closing within 7 days"
          >
            {summary.closingSoon} this week
          </span>
        )}
        <span className="ml-auto text-ink-muted">{summary.open} open</span>
      </span>
    </button>
  );
}
