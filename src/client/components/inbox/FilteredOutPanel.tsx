import { useCallback, useEffect, useState } from 'react';
import { ExternalLink, FilterX, Search, Undo2 } from 'lucide-react';
import type { Tender } from '../../../shared/types';
import type {
  FilteredReason,
  FilteredRecoverySuggestion,
  FilteredTender,
  FilteredTenderPage
} from '../../../shared/filteredTypes';
import { Button, Chip, EmptyState, FIELD_INPUT_CLASS, SlideOver, errorMessageOf, useToast } from '../../ui';
import { apiJson, apiMutate } from '../../utils/apiClient';
import { notifyEpadsOpen, resolvePortalLaunchUrl } from '../../utils/portalLinks';
import { FilteredRecoveryBanner } from './FilteredRecoveryBanner';
import { FitScoreChip } from './FitInfo';

const PAGE_SIZE = 50;
const NO_SUMMARY = { total: 0, hadWantedWord: 0 };

/** Plain-language reason shown under each row of the Filtered out list. */
const FILTERED_REASON_LABELS: Record<FilteredReason, string> = {
  no_keyword: 'No keyword matched',
  ignore_word: 'Stopped by an ignore word',
  documents_no_match: 'No keyword matched in the listing or its documents',
  documents_unread: 'No keyword matched and its documents could not be read',
  keywords_changed: 'Stopped matching after a keyword change',
  repair_maintenance: 'Repair or maintenance work (M&R)',
  under_value: 'Estimated value is PKR 25 million or less'
};

function formatClosing(iso: string | null): string {
  if (!iso) return 'No closing date';
  const ms = new Date(iso).getTime();
  if (isNaN(ms)) return 'No closing date';
  const day = new Date(ms).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Karachi'
  });
  return ms < Date.now() ? `Closed ${day}` : `Closes ${day}`;
}

function buildListUrl(q: { search: string; portal: string; wantedOnly: boolean; offset: number; limit: number }) {
  const params = new URLSearchParams({ limit: String(q.limit), offset: String(q.offset) });
  if (q.search.trim()) params.set('search', q.search.trim());
  if (q.portal) params.set('portal', q.portal);
  if (q.wantedOnly) params.set('wantedOnly', 'true');
  return `/api/tenders/filtered?${params.toString()}`;
}

function FilteredRow({
  item,
  busy,
  onRestore
}: {
  item: FilteredTender;
  busy: boolean;
  onRestore: (item: FilteredTender) => void;
}) {
  return (
    <li className="rounded-xl border border-line bg-surface p-3" data-testid="filtered-row">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="font-semibold leading-snug text-ink">{item.title}</div>
          <div className="mt-1 text-xs text-ink-muted">
            {[item.organization, item.portal_name || item.portal_id, formatClosing(item.closing_date)]
              .filter(Boolean)
              .join(' · ')}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
            <FitScoreChip item={item} />
            {item.had_wanted_word ? <Chip tone="warn">Had a wanted word</Chip> : null}
            <span className="text-ink-muted">{FILTERED_REASON_LABELS[item.reason] ?? item.reason}</span>
          </div>
          {item.reason_detail ? <div className="mt-1 text-xs text-ink-muted">{item.reason_detail}</div> : null}
          {item.fit_reason ? <div className="mt-1 text-xs text-ink-muted">AI: {item.fit_reason}</div> : null}
        </div>
        <div className="flex shrink-0 flex-col items-end gap-2">
          <Button size="sm" variant="primary" disabled={busy} onClick={() => onRestore(item)}>
            <Undo2 aria-hidden="true" className="h-3.5 w-3.5" />
            Bring back
          </Button>
          {item.direct_url && /^https?:\/\//i.test(item.direct_url) ? (
            <a
              href={resolvePortalLaunchUrl(item.direct_url)}
              target="_blank"
              rel="noreferrer noopener"
              onClick={() => notifyEpadsOpen(item.direct_url, item.reference_no, null)}
              className="inline-flex items-center gap-1 text-xs text-accent hover:underline"
            >
              <ExternalLink aria-hidden="true" className="h-3 w-3" />
              Open on portal
            </a>
          ) : null}
        </div>
      </div>
    </li>
  );
}

/**
 * The Filtered out list: every scanned tender the keyword rules kept out of the Inbox, with the
 * reason, searchable, and a "Bring back" button on each row.
 */
export function FilteredOutPanel({
  open,
  onClose,
  onRestored
}: {
  open: boolean;
  onClose: () => void;
  /** Called with the restored tenders; the caller adds them to the Inbox and refreshes its counts. */
  onRestored: (tenders: Tender[]) => void;
}) {
  const toast = useToast();
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [portal, setPortal] = useState('');
  const [wantedOnly, setWantedOnly] = useState(false);
  const [items, setItems] = useState<FilteredTender[]>([]);
  const [page, setPage] = useState<FilteredTenderPage | null>(null);
  const [loadedKey, setLoadedKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [recovery, setRecovery] = useState<FilteredRecoverySuggestion | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const requestKey = `${open ? 1 : 0}|${debouncedSearch}|${portal}|${wantedOnly ? 1 : 0}|${reloadToken}`;
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    apiJson<FilteredTenderPage>(
      buildListUrl({ search: debouncedSearch, portal, wantedOnly, offset: 0, limit: PAGE_SIZE })
    )
      .then(result => {
        if (cancelled) return;
        setPage(result);
        setItems(result.items);
        setError(null);
        setLoadedKey(requestKey);
      })
      .catch(err => {
        if (cancelled) return;
        setError(errorMessageOf(err));
        setLoadedKey(requestKey);
      });
    return () => {
      cancelled = true;
    };
  }, [open, debouncedSearch, portal, wantedOnly, requestKey]);

  const loading = open && loadedKey !== requestKey;

  const loadMore = useCallback(() => {
    setLoadingMore(true);
    apiJson<FilteredTenderPage>(
      buildListUrl({ search: debouncedSearch, portal, wantedOnly, offset: items.length, limit: PAGE_SIZE })
    )
      .then(result => {
        setPage(result);
        setItems(prev => {
          const seen = new Set(prev.map(i => i.id));
          return [...prev, ...result.items.filter(i => !seen.has(i.id))];
        });
      })
      .catch(err => toast.error("Couldn't load more filtered tenders", errorMessageOf(err)))
      .finally(() => setLoadingMore(false));
  }, [debouncedSearch, portal, wantedOnly, items.length, toast]);

  const restore = (item: FilteredTender) => {
    setBusyId(item.id);
    apiMutate<{ restored: Tender[]; suggestions?: FilteredRecoverySuggestion[] }>(
      '/api/tenders/filtered/restore',
      'POST',
      {
        ids: [item.id]
      }
    )
      .then(result => {
        setItems(prev => prev.filter(i => i.id !== item.id));
        setReloadToken(t => t + 1);
        if (result.restored.length > 0) {
          onRestored(result.restored);
          setRecovery(result.suggestions?.[0] ?? null);
          toast.success('Brought back to the Inbox', 'It will not be filtered out again.');
        } else {
          toast.error("Couldn't bring the tender back", 'It is no longer on the Filtered out list.');
        }
      })
      .catch(err => toast.error("Couldn't bring the tender back", errorMessageOf(err)))
      .finally(() => setBusyId(null));
  };

  const handleClose = () => {
    setRecovery(null);
    onClose();
  };

  const summary = page?.summary;
  const filtering = debouncedSearch.trim() !== '' || portal !== '' || wantedOnly;

  return (
    <SlideOver open={open} onClose={handleClose} title="Filtered out">
      <p className="text-sm text-ink-muted">
        Tenders your keywords kept out of the Inbox. Use <strong className="font-semibold text-ink">Bring back</strong>{' '}
        on anything that belongs there. A tender is kept here until 7 days after it closes.
      </p>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <div className="relative min-w-48 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search title, buyer or reference"
            aria-label="Search filtered tenders"
            className={`${FIELD_INPUT_CLASS} pl-9`}
          />
        </div>
        <select
          value={portal}
          onChange={e => setPortal(e.target.value)}
          aria-label="Portal"
          className={`${FIELD_INPUT_CLASS} w-auto max-w-48`}
        >
          <option value="">All portals</option>
          {(summary?.portals ?? []).map(p => (
            <option key={p.portal_id} value={p.portal_id}>
              {p.portal_name} ({p.count})
            </option>
          ))}
        </select>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
        <button
          type="button"
          aria-pressed={wantedOnly}
          onClick={() => setWantedOnly(v => !v)}
          className={`cursor-pointer rounded-full border px-3 py-1 font-semibold transition ${
            wantedOnly ? 'border-warn bg-warn-soft text-warn' : 'border-line bg-surface text-ink-muted hover:text-ink'
          }`}
        >
          Had a wanted word{summary ? ` (${summary.hadWantedWord})` : ''}
        </button>
        <span aria-live="polite">
          {page ? (filtering ? `${page.total} of ${summary?.total ?? 0} shown` : `${page.total} tenders`) : ''}
        </span>
      </div>

      {recovery ? (
        <FilteredRecoveryBanner
          key={recovery.tenderId}
          suggestion={recovery}
          onDismiss={() => setRecovery(null)}
          onKeywordAdded={() => setReloadToken(t => t + 1)}
        />
      ) : null}

      {error ? (
        <div className="mt-4 rounded-lg bg-danger-soft p-3 text-sm text-danger">
          Couldn&apos;t load the Filtered out list. {error}{' '}
          <Button variant="link-danger" size="inline" onClick={() => setReloadToken(t => t + 1)}>
            Try again
          </Button>
        </div>
      ) : loading && items.length === 0 ? (
        <div className="mt-6 text-sm text-ink-muted">Loading…</div>
      ) : items.length === 0 ? (
        <EmptyState
          icon={<FilterX className="h-8 w-8" />}
          title={filtering ? 'Nothing matches this search' : 'Nothing has been filtered out yet'}
          body={
            filtering
              ? 'Try a shorter search or clear the filters.'
              : 'After the next scan, every tender your keywords keep out of the Inbox is listed here with the reason.'
          }
        />
      ) : (
        <>
          <ul className="mt-4 space-y-2">
            {items.map(item => (
              <FilteredRow key={item.id} item={item} busy={busyId === item.id} onRestore={restore} />
            ))}
          </ul>
          {page && items.length < page.total ? (
            <div className="mt-4 flex justify-center">
              <Button onClick={loadMore} disabled={loadingMore}>
                {loadingMore ? 'Loading…' : `Show more (${page.total - items.length} left)`}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </SlideOver>
  );
}

/** The Inbox toolbar button that opens the Filtered out list and shows how many tenders it holds. */
export function FilteredOutButton({
  summary = NO_SUMMARY,
  onRestored
}: {
  /** Whole-list figures from the KPI payload; the button shows no count without them. */
  summary?: { total: number; hadWantedWord: number };
  onRestored: (tenders: Tender[]) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="ghost"
        onClick={() => setOpen(true)}
        title={
          summary.hadWantedWord > 0
            ? `${summary.total} tenders kept out of the Inbox by your keywords; ${summary.hadWantedWord} had a wanted word`
            : 'Tenders kept out of the Inbox by your keywords'
        }
      >
        <FilterX aria-hidden="true" className="h-4 w-4" />
        Filtered out
        {summary.total > 0 ? <span className="font-mono text-xs">{summary.total}</span> : null}
        {summary.hadWantedWord > 0 ? <Chip tone="warn">{summary.hadWantedWord} to check</Chip> : null}
      </Button>
      <FilteredOutPanel open={open} onClose={() => setOpen(false)} onRestored={onRestored} />
    </>
  );
}
