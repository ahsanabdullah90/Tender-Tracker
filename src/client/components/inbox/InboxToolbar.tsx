import React from 'react';
import { Archive, CircleHelp, Download, Plus, Search, Sparkles, X } from 'lucide-react';
import { Button, IconButton, LinkButton } from '../../ui';

/** Inbox title row: count, search, Archive expired, Export CSV, Add tender and shortcuts. */
export function InboxToolbar({
  count,
  searchQuery,
  onSearchChange,
  searchInputRef,
  expiredCount,
  archivingExpired,
  bulkBusy,
  onArchiveExpired,
  exportCsvUrl,
  onAddTender,
  onRunShortlist,
  shortlisting,
  onOpenShortcuts,
  headerActions
}: {
  count: number;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  expiredCount: number;
  archivingExpired: boolean;
  bulkBusy: boolean;
  onArchiveExpired: () => void;
  exportCsvUrl: string;
  onAddTender: () => void;
  onRunShortlist?: () => void;
  shortlisting?: boolean;
  onOpenShortcuts: () => void;
  headerActions?: React.ReactNode;
}) {
  return (
    <div className="mb-3 flex flex-wrap items-center gap-3">
      <h1 className="text-xl font-bold">Inbox</h1>
      <span className="font-mono text-sm text-ink-muted">{count}</span>

      <div className="relative ml-auto w-64">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
        <input
          ref={searchInputRef}
          value={searchQuery}
          onChange={e => onSearchChange(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Escape') {
              if (searchQuery) onSearchChange('');
              searchInputRef.current?.blur();
            }
          }}
          placeholder="Search tenders"
          aria-label="Search tenders"
          className="h-10 w-full rounded-lg border border-line bg-surface pl-9 pr-8 placeholder:text-ink-muted"
        />
        {searchQuery && (
          <button
            type="button"
            onClick={() => onSearchChange('')}
            aria-label="Clear search"
            className="absolute right-1 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md text-ink-muted hover:text-ink"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {expiredCount > 0 && (
        <Button
          variant="ghost"
          onClick={onArchiveExpired}
          disabled={bulkBusy}
          title="Move all expired tenders in the current Inbox view to Passed"
        >
          <Archive className="h-4 w-4" />
          {archivingExpired ? 'Archiving…' : `Archive expired (${expiredCount})`}
        </Button>
      )}

      <LinkButton href={exportCsvUrl} download title="Export filtered Inbox tenders to CSV">
        <Download aria-hidden="true" className="h-4 w-4" />
        Export CSV
      </LinkButton>

      {onRunShortlist && (
        <Button
          variant="secondary"
          disabled={Boolean(shortlisting)}
          onClick={onRunShortlist}
          title="Score Inbox tenders using personal history, local cross-encoder reranker, and free cloud AI"
        >
          <Sparkles aria-hidden="true" className="h-4 w-4 text-accent" />
          {shortlisting ? 'Shortlisting…' : 'Shortlist'}
        </Button>
      )}

      <Button onClick={onAddTender}>
        <Plus className="h-4 w-4" />
        Add tender
      </Button>

      <IconButton
        label="Keyboard shortcuts"
        title="Keyboard shortcuts (?)"
        variant="secondary"
        onClick={onOpenShortcuts}
      >
        <CircleHelp aria-hidden="true" className="h-4 w-4" />
      </IconButton>

      {headerActions}
    </div>
  );
}
