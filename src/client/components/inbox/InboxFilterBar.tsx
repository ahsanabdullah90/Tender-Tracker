import { useState, type ReactNode } from 'react';
import { Check, ChevronDown, Globe, Search, SlidersHorizontal, X } from 'lucide-react';
import type { DomainTrack } from '../../../shared/types';
import { Button, Flyout, Popover } from '../../ui';
import type { InboxSortBy, PortalSummaryItem } from './inboxFilters';

export type { PortalSummaryItem };

export interface InboxFilterBarProps {
  portalSummary: PortalSummaryItem[];
  selectedPortalId: string;
  onSelectPortal: (portalId: string) => void;
  tracks: DomainTrack[];
  selectedTrack: string;
  onSelectTrack: (name: string) => void;
  onManageKeywords?: () => void;
  closingSoonCount: number;
  closingSoonOnly: boolean;
  onToggleClosingSoon: () => void;
  watchingCount: number;
  watchingOnly: boolean;
  onToggleWatching: () => void;
  unreadCount: number;
  unreadOnly: boolean;
  onToggleUnread: () => void;
  bookmarkedOnly: boolean;
  onToggleBookmarked: () => void;
  corrigendumOnly: boolean;
  onToggleCorrigendum: () => void;
  selectedRunwayDate: string | null;
  onClearRunwayDate: () => void;
  searchQuery: string;
  onClearSearch: () => void;
  filtering: boolean;
  onClearAll: () => void;
  sortBy: InboxSortBy;
  onSortChange: (sortBy: InboxSortBy) => void;
  showClosedTenders: boolean;
  onToggleShowClosed: () => void;
  hiddenClosedCount: number;
  /** Extra control at the end of the row (the collapsed deadline strip). */
  trailing?: ReactNode;
}

const SORT_LABELS: Record<InboxSortBy, string> = {
  urgency: 'Closing soonest',
  priority: 'Priority',
  score: 'Best match',
  fit: 'AI fit',
  newest: 'Newest'
};

const toggleClass = (on: boolean, tone: 'accent' | 'danger' | 'warn' = 'accent') => {
  const onClass =
    tone === 'danger'
      ? 'border-danger bg-danger text-danger-ink'
      : tone === 'warn'
        ? 'border-warn bg-warn text-warn-ink'
        : 'border-accent bg-accent text-accent-ink';
  return `inline-flex h-8 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full border px-3 text-xs font-semibold transition-colors ${
    on ? onClass : 'border-line bg-surface text-ink-muted hover:bg-surface-2 hover:text-ink'
  }`;
};

const removableChipClass =
  'inline-flex h-7 max-w-56 cursor-pointer items-center gap-1 rounded-full bg-accent-soft px-2.5 text-xs font-semibold text-accent hover:brightness-95';

const cleanPortalName = (name: string) => name.replace(/\(.*?\)/g, '').trim() || name;

function UnreadBadge({ count, inverted = false }: { count: number; inverted?: boolean }) {
  if (count <= 0) return null;
  return (
    <span
      className={`rounded-full px-1.5 py-0.5 font-mono text-2xs font-bold ${
        inverted ? 'bg-accent-ink/20 text-accent-ink' : 'bg-accent text-accent-ink'
      }`}
    >
      {count}
    </span>
  );
}

/** Portal dropdown: every portal with its tender count and unread badge, searchable. */
function PortalMenu({
  summary,
  selectedPortalId,
  onSelectPortal
}: Pick<InboxFilterBarProps, 'selectedPortalId' | 'onSelectPortal'> & { summary: PortalSummaryItem[] }) {
  const [query, setQuery] = useState('');
  const sorted = [...summary].sort((a, b) => b.total_count - a.total_count);
  const totalCount = summary.reduce((s, p) => s + p.total_count, 0);
  const totalUnread = summary.reduce((s, p) => s + p.unread_count, 0);
  const selected = summary.find(p => p.portal_id === selectedPortalId) ?? null;
  const q = query.trim().toLowerCase();
  const visible = q
    ? sorted.filter(p => p.portal_name.toLowerCase().includes(q) || p.portal_id.toLowerCase().includes(q))
    : sorted;
  const shownUnread = selected ? selected.unread_count : totalUnread;

  return (
    <Flyout
      label="Choose portal"
      align="start"
      panelClassName="w-80"
      triggerTestId="portal-filter"
      triggerClassName={`${toggleClass(Boolean(selected))} pr-2`}
      triggerContent={
        /* The button is named by its visible text plus screen-reader-only words, so the spoken
           name always contains what is on screen (WCAG 2.5.3 label in name). */
        <>
          <Globe aria-hidden="true" className="h-3.5 w-3.5" />
          <span className="sr-only">Portal: </span>
          <span className="max-w-40 truncate">{selected ? cleanPortalName(selected.portal_name) : 'All portals'}</span>
          {shownUnread > 0 ? (
            <>
              <UnreadBadge count={shownUnread} inverted={Boolean(selected)} />
              <span className="sr-only"> unread</span>
            </>
          ) : (
            <>
              <span className="font-mono text-2xs opacity-70">{selected ? selected.total_count : totalCount}</span>
              <span className="sr-only"> tenders</span>
            </>
          )}
          <ChevronDown aria-hidden="true" className="h-3 w-3 opacity-70" />
        </>
      }
    >
      {close => (
        <>
          <div className="relative mb-2">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
            />
            <input
              type="text"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Find portal…"
              aria-label="Find portal"
              className="h-8 w-full rounded-lg border border-line bg-surface-2 pl-8 pr-2 text-xs text-ink placeholder:text-ink-muted focus:border-accent"
            />
          </div>
          <ul className="max-h-72 space-y-0.5 overflow-y-auto">
            {!q && (
              <li>
                <button
                  type="button"
                  aria-pressed={selectedPortalId === 'All'}
                  onClick={() => {
                    onSelectPortal('All');
                    close();
                  }}
                  className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs text-ink hover:bg-surface-2 aria-pressed:bg-accent-soft aria-pressed:font-semibold aria-pressed:text-accent"
                >
                  <span>All portals</span>
                  <span className="flex items-center gap-1.5 font-mono">
                    <UnreadBadge count={totalUnread} />
                    <span className="text-2xs text-ink-muted">({totalCount})</span>
                    {selectedPortalId === 'All' && <Check aria-hidden="true" className="h-3.5 w-3.5" />}
                  </span>
                </button>
              </li>
            )}
            {visible.length === 0 ? (
              <li className="py-3 text-center text-xs text-ink-muted">No portals found</li>
            ) : (
              visible.map(p => {
                const current = selectedPortalId === p.portal_id;
                return (
                  <li key={p.portal_id}>
                    <button
                      type="button"
                      aria-pressed={current}
                      onClick={() => {
                        onSelectPortal(current ? 'All' : p.portal_id);
                        close();
                      }}
                      className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-ink hover:bg-surface-2 aria-pressed:bg-accent-soft aria-pressed:font-semibold aria-pressed:text-accent"
                    >
                      <span className="truncate">{p.portal_name}</span>
                      <span className="flex shrink-0 items-center gap-1.5 font-mono">
                        <UnreadBadge count={p.unread_count} />
                        <span className="text-2xs text-ink-muted">({p.total_count})</span>
                        {current && <Check aria-hidden="true" className="h-3.5 w-3.5" />}
                      </span>
                    </button>
                  </li>
                );
              })
            )}
          </ul>
        </>
      )}
    </Flyout>
  );
}

/**
 * The Inbox's single filter row: Portal and Domain dropdowns, quick toggles,
 * removable chips for the active filters with Clear all, and Sort & view.
 */
export function InboxFilterBar(props: InboxFilterBarProps) {
  const selectedPortal = props.portalSummary.find(p => p.portal_id === props.selectedPortalId);

  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Inbox filters">
      <PortalMenu
        summary={props.portalSummary}
        selectedPortalId={props.selectedPortalId}
        onSelectPortal={props.onSelectPortal}
      />

      <select
        aria-label="Domain"
        value={props.selectedTrack}
        onChange={e => props.onSelectTrack(e.target.value)}
        className={`${toggleClass(props.selectedTrack !== 'All')} max-w-48 appearance-auto pr-1`}
      >
        <option value="All">All domains</option>
        {props.tracks.map(t => (
          <option key={t.id} value={t.name}>
            {t.name}
          </option>
        ))}
      </select>

      <span aria-hidden="true" className="mx-0.5 h-5 w-px bg-line" />

      <button
        type="button"
        onClick={props.onToggleClosingSoon}
        aria-pressed={props.closingSoonOnly}
        className={toggleClass(props.closingSoonOnly, 'danger')}
        title="Show only tenders closing within the next 3 days (72 hours)"
      >
        Closing within 3 days ({props.closingSoonCount})
      </button>
      <button
        type="button"
        onClick={props.onToggleWatching}
        aria-pressed={props.watchingOnly}
        className={toggleClass(props.watchingOnly, 'warn')}
        title="Show only tenders you are watching for a date extension"
      >
        Watching ({props.watchingCount})
      </button>
      <button
        type="button"
        onClick={props.onToggleUnread}
        aria-pressed={props.unreadOnly}
        className={toggleClass(props.unreadOnly)}
      >
        Unread ({props.unreadCount})
      </button>
      <button
        type="button"
        onClick={props.onToggleBookmarked}
        aria-pressed={props.bookmarkedOnly}
        className={toggleClass(props.bookmarkedOnly)}
      >
        Bookmarked
      </button>
      <button
        type="button"
        onClick={props.onToggleCorrigendum}
        aria-pressed={props.corrigendumOnly}
        className={toggleClass(props.corrigendumOnly, 'warn')}
      >
        Amended
      </button>

      {selectedPortal && (
        <button
          type="button"
          onClick={() => props.onSelectPortal('All')}
          aria-label={`Remove filter Portal: ${selectedPortal.portal_name}`}
          className={removableChipClass}
        >
          <span className="truncate">Portal: {cleanPortalName(selectedPortal.portal_name)}</span>
          <X aria-hidden="true" className="h-3 w-3 shrink-0" />
        </button>
      )}
      {props.selectedTrack !== 'All' && (
        <button
          type="button"
          onClick={() => props.onSelectTrack('All')}
          aria-label={`Remove filter Domain: ${props.selectedTrack}`}
          className={removableChipClass}
        >
          <span className="truncate">Domain: {props.selectedTrack}</span>
          <X aria-hidden="true" className="h-3 w-3 shrink-0" />
        </button>
      )}
      {props.selectedRunwayDate !== null && (
        <button
          type="button"
          onClick={props.onClearRunwayDate}
          aria-label={`Remove filter Closing on ${props.selectedRunwayDate}`}
          className={removableChipClass}
        >
          <span className="truncate">Closing on {props.selectedRunwayDate}</span>
          <X aria-hidden="true" className="h-3 w-3 shrink-0" />
        </button>
      )}
      {props.searchQuery.trim() !== '' && (
        <button
          type="button"
          onClick={props.onClearSearch}
          aria-label={`Remove filter Search: ${props.searchQuery.trim()}`}
          className={removableChipClass}
        >
          <span className="truncate">Search: “{props.searchQuery.trim()}”</span>
          <X aria-hidden="true" className="h-3 w-3 shrink-0" />
        </button>
      )}
      {props.filtering && (
        <button
          type="button"
          onClick={props.onClearAll}
          className="ml-0.5 cursor-pointer px-1 text-xs font-semibold text-ink-muted underline hover:text-ink"
        >
          Clear all
        </button>
      )}

      <div className="ml-auto flex items-center gap-1.5">
        {props.trailing}
        <Popover
          align="end"
          panelClassName="w-64"
          label="Sort and closed tenders"
          trigger={({ toggle, triggerProps }) => (
            <button
              type="button"
              onClick={toggle}
              {...triggerProps}
              title="Sort order and closed tenders"
              className={`${toggleClass(false)} gap-1.5`}
            >
              <SlidersHorizontal aria-hidden="true" className="h-3.5 w-3.5" />
              Sort: {SORT_LABELS[props.sortBy]}
            </button>
          )}
        >
          {() => (
            <div className="space-y-4 p-2">
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-ink-muted">Sort by</span>
                <select
                  value={props.sortBy}
                  onChange={e => props.onSortChange(e.target.value as InboxSortBy)}
                  className="h-10 w-full rounded-lg border border-line bg-surface px-2"
                >
                  <option value="urgency">{SORT_LABELS.urgency}</option>
                  <option value="priority">{SORT_LABELS.priority}</option>
                  <option value="score">{SORT_LABELS.score}</option>
                  <option value="fit">{SORT_LABELS.fit}</option>
                  <option value="newest">{SORT_LABELS.newest}</option>
                </select>
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={props.showClosedTenders}
                  onChange={props.onToggleShowClosed}
                  className="h-4 w-4 accent-[var(--accent)]"
                />
                Show closed tenders ({props.hiddenClosedCount})
              </label>
              {props.onManageKeywords && (
                <Button variant="link" size="inline" onClick={props.onManageKeywords} className="text-xs">
                  Manage keywords →
                </Button>
              )}
            </div>
          )}
        </Popover>
      </div>
    </div>
  );
}
