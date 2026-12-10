import { useCallback, useEffect, useRef, useState } from 'react';
import type { Tender } from '../../../shared/types';
import { apiJson } from '../../utils/apiClient';
import { errorMessageOf, type LoadState, type ToastApi } from '../../ui';
import type { TendersView } from './appState';

export interface TenderFilters {
  selectedTrack: string;
  searchQuery: string;
  bookmarkedOnly: boolean;
  corrigendumOnly: boolean;
}

/**
 * The tender list for the current screen. The Inbox only lists tenders that have not been
 * reviewed yet (with the Inbox filters); the Pipeline and Today load every stage, unfiltered.
 *
 * The Inbox and Pipeline show skeletons until their own first load succeeds, and an error state
 * (with Retry) if it fails. Later refreshes (filters, SSE events) keep showing the current list
 * and report failures with a toast instead. Responses are cached per request URL for the session,
 * so returning to a screen (or Today and Pipeline, which send the same request) shows the last rows
 * at once and refreshes them in the background instead of flashing skeletons (CL-4).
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
      if (inboxMode) params.append('status', 'New Opportunity,Watching');
      // The Pipeline and Today show every stage, so the Inbox filters do not apply.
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
