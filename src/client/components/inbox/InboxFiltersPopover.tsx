import { SlidersHorizontal } from 'lucide-react';
import type { DomainTrack } from '../../../shared/types';
import { Button, Popover } from '../../ui';
import type { InboxSortBy } from './inboxFilters';

export interface InboxFiltersPopoverProps {
  tracks: DomainTrack[];
  activeFilters: number;
  selectedTrack: string;
  onSelectTrack: (name: string) => void;
  onManageKeywords?: () => void;
  bookmarkedOnly: boolean;
  onToggleBookmarked: () => void;
  corrigendumOnly: boolean;
  onToggleCorrigendum: () => void;
  unreadOnly: boolean;
  onToggleUnread: () => void;
  showClosedTenders: boolean;
  onToggleShowClosed: () => void;
  hiddenClosedCount: number;
  sortBy: InboxSortBy;
  onSortChange: (sortBy: InboxSortBy) => void;
}

const checkboxClass = 'h-4 w-4 accent-[var(--accent)]';

/** The Inbox "Filters" button and its popover: domain, toggles and sort order. */
export function InboxFiltersPopover(props: InboxFiltersPopoverProps) {
  return (
    <Popover
      align="end"
      trigger={({ toggle }) => (
        <Button onClick={toggle}>
          <SlidersHorizontal className="h-4 w-4" />
          Filters
          {props.activeFilters > 0 && (
            <span className="rounded-full bg-accent px-1.5 font-mono text-xs text-accent-ink">
              {props.activeFilters}
            </span>
          )}
        </Button>
      )}
    >
      {() => (
        <div className="w-64 space-y-4 p-2">
          <div className="block">
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-ink-muted">Domain</span>
              {props.onManageKeywords && (
                <button
                  type="button"
                  onClick={props.onManageKeywords}
                  className="cursor-pointer text-xs font-semibold text-accent hover:underline"
                >
                  Manage keywords →
                </button>
              )}
            </div>
            <select
              aria-label="Domain"
              value={props.selectedTrack}
              onChange={e => props.onSelectTrack(e.target.value)}
              className="h-10 w-full rounded-lg border border-line bg-surface px-2"
            >
              <option value="All">All domains</option>
              {props.tracks.map(t => (
                <option key={t.id} value={t.name}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>
          <label className="flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={props.bookmarkedOnly}
              onChange={props.onToggleBookmarked}
              className={checkboxClass}
            />
            Bookmarked only
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={props.corrigendumOnly}
              onChange={props.onToggleCorrigendum}
              className={checkboxClass}
            />
            Amended only
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={props.unreadOnly}
              onChange={props.onToggleUnread}
              className={checkboxClass}
            />
            Unread only
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={props.showClosedTenders}
              onChange={props.onToggleShowClosed}
              className={checkboxClass}
            />
            Show closed tenders ({props.hiddenClosedCount})
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-ink-muted">Sort by</span>
            <select
              value={props.sortBy}
              onChange={e => props.onSortChange(e.target.value as InboxSortBy)}
              className="h-10 w-full rounded-lg border border-line bg-surface px-2"
            >
              <option value="urgency">Closing soonest</option>
              <option value="score">Best match</option>
              <option value="newest">Newest</option>
            </select>
          </label>
        </div>
      )}
    </Popover>
  );
}
