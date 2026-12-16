import { useCallback, useEffect, useRef, useState } from 'react';
import type { Tender } from '../../../shared/types';
import { apiJson } from '../../utils/apiClient';
import { errorMessageOf, type LoadState, type ToastApi } from '../../ui';
import type { TendersView } from './appState';
import { DEADLINE_STATUSES } from '../today/todayData';
import { STAGES } from '../pipeline/pipelineModel';

const TODAY_LIST_STATUSES = DEADLINE_STATUSES.join(',');
const PIPELINE_LIST_STATUSES = [...STAGES.map(s => s.status), 'Passed'].join(',');

export interface TenderFilters {
  selectedTrack: string;
  searchQuery: string;
  bookmarkedOnly: boolean;
  corrigendumOnly: boolean;
}

/**
 * The tender list for the current screen. The Inbox only lists tenders that have not been
 * reviewed yet (with the Inbox filters); Today fetches only open/pre-submission stages and
 * Pipeline fetches only pipeline stages + Passed. All three use `fields=summary` (the Inbox
 * detail pane and the Pipeline detail modal hydrate the full tender when opened).
 *
 * The Inbox and Pipeline show skeletons until their own first load succeeds, and an error state
 * (with Retry) if it fails. Later refreshes (filters, SSE events) keep showing the current list
 * and report failures with a toast instead. Responses are cached per request URL for the session,
 * so returning to a screen shows the last rows at once and refreshes them in the background instead
 * of flashing skeletons (CL-4).
 */
const MAX_CACHED_LISTS = 6;

export function useTendersList(view: TendersView, filters: TenderFilters, toast: ToastApi) {
  const [tenders, setTenders] = useState<Tender[]>([]);
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const { selectedTrack, searchQuery, bookmarkedOnly, corrigendumOnly } = filters;
  const inboxMode = view === 'inbox';
  const pipelineMode = view === 'pipeline';
  const todayMode = view === 'today';

  // Debounce search query to avoid laggy queries
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchQuery);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // In-flight abort controller
  const abortControllerRef = useRef<AbortController | null>(null);

  // Which view the tenders currently in state were loaded for.
  const [loadedView, setLoadedView] = useState<TendersView | null>(null);
  const loadedViewRef = useRef<TendersView | null>(null);
  const [failedLoad, setFailedLoad] = useState<{ view: TendersView; message: string } | null>(null);
  const listCacheRef = useRef(new Map<string, Tender[]>());

  const fetchTenders = useCallback(async () => {
    let firstLoadForView = loadedViewRef.current !== view;
    if (firstLoadForView) setFailedLoad(prev => (prev?.view === view ? null : prev));
    try {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      abortControllerRef.current = new AbortController();

      const params = new URLSearchParams();
      if (inboxMode) {
        // Summary rows only (D4-1): the open tender's brief and Summary load on demand, so a refresh while
        // documents download no longer re-sends every brief (about 17 MB at 3,500 rows).
        params.append('status', 'New Opportunity,Watching');
        params.append('fields', 'summary');
      } else if (todayMode) {
        params.append('status', TODAY_LIST_STATUSES);
        params.append('fields', 'summary');
      } else if (pipelineMode) {
        params.append('status', PIPELINE_LIST_STATUSES);
        params.append('fields', 'summary');
      }
      // The Pipeline and Today show their own stages, so the Inbox filters do not apply.
      if (!pipelineMode && !todayMode) {
        if (selectedTrack !== 'All') params.append('track', selectedTrack);
        if (debouncedSearch.trim()) params.append('search', debouncedSearch.trim());
        if (bookmarkedOnly) params.append('bookmarkedOnly', 'true');
        if (corrigendumOnly) params.append('corrigendumOnly', 'true');
      }

      const url = `/api/tenders?${params.toString()}`;
      const cache = listCacheRef.current;
      const cached = firstLoadForView ? cache.get(url) : undefined;
      if (cached) {
        // Show the last rows for this request now; the fetch below refreshes them.
        setTenders(cached);
        loadedViewRef.current = view;
        setLoadedView(view);
        firstLoadForView = false;
      }
      const data = await apiJson<Tender[]>(url, { signal: abortControllerRef.current.signal });
      cache.delete(url);
      cache.set(url, data);
      if (cache.size > MAX_CACHED_LISTS) cache.delete(cache.keys().next().value as string);
      setTenders(data);
      loadedViewRef.current = view;
      setLoadedView(view);
      setFailedLoad(null);
    } catch (err: unknown) {
      if ((err as { name?: string } | null)?.name !== 'AbortError') {
        console.error('Failed to fetch tenders:', err);
        if (firstLoadForView && view !== 'other') {
          // Nothing to show yet: the screen renders an error state with Retry.
          setFailedLoad({ view, message: errorMessageOf(err) });
        } else {
          toast.error("Couldn't load tenders", errorMessageOf(err), { id: 'load-tenders' });
        }
      }
    }
  }, [
    view,
    inboxMode,
    pipelineMode,
    todayMode,
    selectedTrack,
    debouncedSearch,
    bookmarkedOnly,
    corrigendumOnly,
    toast
  ]);

  // Fetch tenders on filter/view change when visible (declared before the metadata and network
  // polls so fetchTenders() is the first request).
  useEffect(() => {
    if (inboxMode || pipelineMode || todayMode) {
      void fetchTenders();
    }
  }, [fetchTenders, inboxMode, pipelineMode, todayMode]);

  const currentView: TendersView | null = view === 'other' ? null : view;
  const loadState: LoadState =
    currentView !== null && loadedView === currentView
      ? 'loaded'
      : failedLoad && failedLoad.view === currentView
        ? 'error'
        : 'loading';
  const loadError = loadState === 'error' ? (failedLoad?.message ?? null) : null;

  return { tenders, setTenders, fetchTenders, loadState, loadError };
}
