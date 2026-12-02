import { useState, useEffect, useCallback, useRef } from 'react';
import { HitlBanner, NotificationCentre } from './components/NotificationCentre';
import { AppShell, Section } from './components/AppShell';
import { CommandPalette } from './components/CommandPalette';
import {
  ThemePref,
  readThemePref,
  writeThemePref,
  systemPrefersDark,
  resolveDark,
  applyDarkClass,
  onSystemThemeChange
} from './theme';
import { InboxScreen } from './components/InboxScreen';
import { PipelineScreen } from './components/PipelineScreen';
import { SourcesScreen } from './components/SourcesScreen';
import { TodayScreen } from './components/TodayScreen';
import type { VaultWarning } from './components/today/todayData';
import {
  Tender,
  DomainTrack,
  PortalHealth,
  CorrigendumLog,
  ScanStatus,
  OpportunityStatus,
  NetworkStatus,
  KpiStats,
  isInboxTenderStatus
} from '../shared/types';
import { isSafeHttpUrl } from '../shared/documentUtils';
import { apiJson, apiMutate } from './utils/apiClient';
import { isPortalOffline } from './utils/format';
import { createCoalescer } from './utils/coalesce';
import { useLatestRef } from './utils/hooks';
import { ToastProvider, useToast, errorMessageOf, type LoadState } from './ui';

function isValidNetworkStatus(data: unknown): data is NetworkStatus {
  if (!data || typeof data !== 'object') return false;
  const state = (data as Partial<NetworkStatus>).state;
  return state === 'online' || state === 'degraded' || state === 'offline';
}

type TendersView = 'today' | 'inbox' | 'pipeline' | 'other';

const SECTION_KEY = 'tt_section';
const OLD_KEYS = ['tender_tracker_currentView', 'tender_tracker_sortBy', 'tender_tracker_isDark'];
const VALID_SECTIONS: Section[] = ['today', 'inbox', 'pipeline', 'vault', 'portals', 'keywords', 'settings'];

/**
 * Reads the saved section. New users start on Today; a saved section (or an older version's view key) is kept.
 * Migrates legacy 'sources' / 'data' keys and clears leftover keys from earlier versions.
 */
function readSection(): Section {
  try {
    let saved = localStorage.getItem(SECTION_KEY);
    if (!saved) {
      const legacyView = localStorage.getItem('tender_tracker_currentView');
      saved = legacyView === 'kanban' ? 'pipeline' : legacyView ? 'inbox' : 'today';
      localStorage.setItem(SECTION_KEY, saved);
    }
    if (saved === 'sources') {
      saved = 'keywords';
      localStorage.setItem(SECTION_KEY, saved);
    } else if (saved === 'data') {
      saved = 'settings';
      localStorage.setItem(SECTION_KEY, saved);
    }
    for (const key of OLD_KEYS) localStorage.removeItem(key);
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key && key.startsWith('sentinel_')) localStorage.removeItem(key);
    }
    return VALID_SECTIONS.includes(saved as Section) ? (saved as Section) : 'today';
  } catch {
    return 'today';
  }
}

export default function App() {
  return (
    <ToastProvider>
      <AppContent />
    </ToastProvider>
  );
}

function AppContent() {
  const toast = useToast();

  // Theme: System (default), Light or Dark. System follows the computer and updates live.
  const [themePref, setThemePref] = useState<ThemePref>(readThemePref);
  const [systemDark, setSystemDark] = useState<boolean>(systemPrefersDark);
  const isDark = resolveDark(themePref, systemDark);

  useEffect(() => onSystemThemeChange(() => setSystemDark(systemPrefersDark())), []);

  useEffect(() => {
    applyDarkClass(isDark);
  }, [isDark]);

  const changeThemePref = (pref: ThemePref) => {
    writeThemePref(pref);
    setThemePref(pref);
  };

  // Data States
  const [tenders, setTenders] = useState<Tender[]>([]);
  const [tracks, setTracks] = useState<DomainTrack[]>([]);
  const [portals, setPortals] = useState<PortalHealth[]>([]);
  const [corrigenda, setCorrigenda] = useState<CorrigendumLog[]>([]);
  const [kpiStats, setKpiStats] = useState<KpiStats>({
    totalTracked: 0,
    closingSoon: 0,
    inPipeline: 0,
    unackCorrigenda: 0,
    totalPortals: 0,
    onlinePortals: 0,
    hitlRequiredCount: 0
  });

  const [scanStatus, setScanStatus] = useState<ScanStatus>({
    isScanning: false,
    currentPortal: null,
    progressPercent: 0,
    completedPortals: 0,
    totalPortals: 0,
    newTendersFound: 0,
    corrigendaFound: 0,
    lastScanTimestamp: null
  });

  const [networkStatus, setNetworkStatus] = useState<NetworkStatus | null>(null);
  const [checkingNetwork, setCheckingNetwork] = useState<boolean>(false);
  const networkStatusRef = useRef<NetworkStatus | null>(null);
  const checkingNetworkRef = useRef<boolean>(false);

  // UI Filtering & Navigation States
  const [selectedTrack, setSelectedTrack] = useState<string>('All');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [bookmarkedOnly, setBookmarkedOnly] = useState<boolean>(false);
  const [corrigendumOnly, setCorrigendumOnly] = useState<boolean>(false);
  const [section, setSection] = useState<Section>(readSection);
  // A tender to open when arriving from an alert banner.
  const [focusTenderId, setFocusTenderId] = useState<string | null>(null);
  const [vaultWarningCount, setVaultWarningCount] = useState<number>(0);
  const [vaultWarnings, setVaultWarnings] = useState<VaultWarning[]>([]);

  // Ctrl+K (Cmd+K on a Mac) opens the command palette from anywhere, including inside a text box.
  const [paletteOpen, setPaletteOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'k') return;
      e.preventDefault();
      setPaletteOpen(prev => {
        if (prev) return false;
        // Another dialog is open: leave it in charge rather than stacking the palette on top.
        return !document.querySelector('[role="dialog"][aria-modal="true"]');
      });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const handleNavigate = (next: Section) => {
    setSection(next);
    setFocusTenderId(null);
    try {
      localStorage.setItem(SECTION_KEY, next);
    } catch {
      /* storage unavailable */
    }
  };

  // The Inbox only lists tenders that have not been reviewed yet. Today loads every tender, unfiltered.
  const inboxMode = section === 'inbox';
  const pipelineMode = section === 'pipeline';
  const todayMode = section === 'today';

  // Debounce search query to avoid laggy queries
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchQuery);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // In-flight abort controller
  const abortControllerRef = useRef<AbortController | null>(null);

  /*
    Which view the tenders currently in state were loaded for. The Inbox and
    Pipeline show skeletons until their own first load succeeds, and an error
    state (with Retry) if it fails. Later refreshes (filters, SSE events) keep
    showing the current list and report failures with a toast instead.
  */
  const [loadedView, setLoadedView] = useState<TendersView | null>(null);
  const loadedViewRef = useRef<TendersView | null>(null);
  const [failedLoad, setFailedLoad] = useState<{ view: TendersView; message: string } | null>(null);

  // Data Fetchers
  const fetchTenders = useCallback(async () => {
    const view: TendersView = inboxMode ? 'inbox' : pipelineMode ? 'pipeline' : todayMode ? 'today' : 'other';
    const firstLoadForView = loadedViewRef.current !== view;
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

      const data = await apiJson<Tender[]>(`/api/tenders?${params.toString()}`, {
        signal: abortControllerRef.current.signal
      });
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
  }, [inboxMode, pipelineMode, todayMode, selectedTrack, debouncedSearch, bookmarkedOnly, corrigendumOnly, toast]);

  // One shared toast id so a server outage shows a single message, not one per request.
  const reportRefreshFailure = useCallback(
    (err: unknown) =>
      toast.error("Couldn't refresh data", `${errorMessageOf(err)} Some information may be out of date.`, {
        id: 'refresh-failed'
      }),
    [toast]
  );

  const fetchTracks = useCallback(async () => {
    try {
      setTracks(await apiJson<DomainTrack[]>('/api/tracks'));
    } catch (err) {
      console.error('Failed to fetch tracks:', err);
      reportRefreshFailure(err);
    }
  }, [reportRefreshFailure]);

  const fetchPortals = useCallback(async () => {
    try {
      setPortals(await apiJson<PortalHealth[]>('/api/portals'));
    } catch (err) {
      console.error('Failed to fetch portals:', err);
      reportRefreshFailure(err);
    }
  }, [reportRefreshFailure]);

  const fetchCorrigenda = useCallback(async () => {
    try {
      setCorrigenda(await apiJson<CorrigendumLog[]>('/api/corrigenda'));
    } catch (err) {
      console.error('Failed to fetch corrigenda:', err);
      reportRefreshFailure(err);
    }
  }, [reportRefreshFailure]);

  const fetchKpis = useCallback(async () => {
    try {
      setKpiStats(await apiJson<KpiStats>('/api/kpis'));
    } catch (err) {
      console.error('Failed to fetch KPIs:', err);
      reportRefreshFailure(err);
    }
  }, [reportRefreshFailure]);

  const fetchVaultWarnings = useCallback(async () => {
    try {
      const res = await apiJson<{ expiringStatutoryCards?: VaultWarning[] }>('/api/vault/warnings');
      const list = Array.isArray(res?.expiringStatutoryCards) ? res.expiringStatutoryCards : [];
      setVaultWarnings(list);
      setVaultWarningCount(list.length);
    } catch {
      /* best-effort: the Firm Vault page reports its own load errors */
    }
  }, []);

  const fetchNetworkStatus = useCallback(async () => {
    try {
      const data = await apiJson<unknown>('/api/system/network');
      if (isValidNetworkStatus(data)) {
        networkStatusRef.current = data;
        setNetworkStatus(data);
      }
    } catch {
      // Best-effort background network poll
    }
  }, []);

  const handleRecheckNetwork = useCallback(async () => {
    if (checkingNetworkRef.current) return;
    checkingNetworkRef.current = true;
    setCheckingNetwork(true);
    try {
      const data = await apiMutate<unknown>('/api/system/network/check', 'POST');
      if (isValidNetworkStatus(data)) {
        const prevState = networkStatusRef.current?.state;
        networkStatusRef.current = data;
        setNetworkStatus(data);
        if (data.state === 'online' && prevState && prevState !== 'online') {
          fetchTenders();
          fetchPortals();
          fetchKpis();
        }
      }
    } catch {
      // Best-effort manual probe
    } finally {
      checkingNetworkRef.current = false;
      setCheckingNetwork(false);
    }
  }, [fetchTenders, fetchPortals, fetchKpis]);

  const handleRecheckNetworkRef = useLatestRef(handleRecheckNetwork);
  const fetchTendersRef = useLatestRef(fetchTenders);
  const fetchPortalsRef = useLatestRef(fetchPortals);
  const fetchCorrigendaRef = useLatestRef(fetchCorrigenda);
  const fetchKpisRef = useLatestRef(fetchKpis);
  const fetchNetworkStatusRef = useLatestRef(fetchNetworkStatus);
  const wasScanningRef = useRef(false);

  // Fetch tenders on filter/view change when visible (must stay above metadata/network polls so fetchTenders() is first)
  useEffect(() => {
    if (inboxMode || pipelineMode || todayMode) {
      void fetchTenders();
    }
  }, [fetchTenders, inboxMode, pipelineMode, todayMode]);

  // Initial metadata load (runs once on mount; filter changes do not re-fetch tracks/portals/corrigenda/kpis)
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- async fetch syncs with the API; state is set after await
    void fetchTracks();
    void fetchPortals();
    void fetchCorrigenda();
    void fetchKpis();
    void fetchVaultWarnings();
  }, [fetchTracks, fetchPortals, fetchCorrigenda, fetchKpis, fetchVaultWarnings]);

  // Network health monitor: poll every 60s, on focus, and on browser online/offline transitions
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- async fetch syncs with the API; state is set after await
    void fetchNetworkStatus();
    const timer = setInterval(() => {
      void fetchNetworkStatus();
    }, 60_000);
    const onBrowserNetworkChange = () => {
      void handleRecheckNetworkRef.current();
    };
    const onWindowFocus = () => {
      void fetchNetworkStatus();
    };
    window.addEventListener('online', onBrowserNetworkChange);
    window.addEventListener('offline', onBrowserNetworkChange);
    window.addEventListener('focus', onWindowFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', onBrowserNetworkChange);
      window.removeEventListener('offline', onBrowserNetworkChange);
      window.removeEventListener('focus', onWindowFocus);
    };
  }, [fetchNetworkStatus, handleRecheckNetworkRef]);

  // Server-Sent Events (SSE) Listener for Real-Time Scraper Telemetry (stays mounted across filter/search changes)
  useEffect(() => {
    const eventSource = new EventSource('/api/scan/stream');
    // Background document jobs can send documents_updated in quick bursts; refresh at most
    // once per 1.5 s window instead of once per event.
    const documentsRefresh = createCoalescer(() => {
      void fetchTendersRef.current();
      void fetchKpisRef.current();
      void fetchCorrigendaRef.current();
    }, 1500);

    eventSource.onmessage = event => {
      try {
        const payload = JSON.parse(event.data);
        const statusData: ScanStatus = payload.status || payload;

        setScanStatus(statusData);

        const wasScanning = wasScanningRef.current;
        wasScanningRef.current = Boolean(statusData.isScanning);

        // Reload live datasets only on scan transitions or when background documents update tenders
        if (payload.type === 'documents_updated') {
          documentsRefresh.call();
        } else if (
          wasScanning &&
          payload.type !== 'doc_queue_progress' &&
          !statusData.isScanning &&
          statusData.completedPortals > 0
        ) {
          documentsRefresh.cancel(); // the full refresh below covers it
          void fetchTendersRef.current();
          void fetchPortalsRef.current();
          void fetchCorrigendaRef.current();
          void fetchKpisRef.current();
          void fetchNetworkStatusRef.current();
        } else if (statusData.pausedReason) {
          void fetchNetworkStatusRef.current();
        }
      } catch (err) {
        console.error('SSE JSON parse error:', err);
      }
    };

    eventSource.onerror = err => {
      console.warn('SSE connection closed or re-connecting:', err);
    };

    return () => {
      documentsRefresh.cancel();
      eventSource.close();
    };
  }, [fetchTendersRef, fetchPortalsRef, fetchCorrigendaRef, fetchKpisRef, fetchNetworkStatusRef]);

  // Actions
  const handleRunScan = async (portalId?: string, depth?: 'quick' | 'deep') => {
    try {
      setScanStatus(prev => ({ ...prev, isScanning: true }));
      const status = await apiMutate<ScanStatus>('/api/scan/start', 'POST', {
        portalId,
        ...(depth ? { depth } : {})
      });
      setScanStatus(prev => ({ ...status, docQueue: status.docQueue ?? prev.docQueue }));
      if (!status.isScanning && status.pausedReason) {
        fetchNetworkStatus();
      }
    } catch (err) {
      console.error('Failed to trigger scan:', err);
      toast.error("Couldn't start the scan", errorMessageOf(err), { id: 'scan-start' });
      setScanStatus(prev => ({ ...prev, isScanning: false }));
    }
  };

  const handleUpdateStatus = async (tenderId: string, newStatus: OpportunityStatus) => {
    try {
      await apiMutate(`/api/tenders/${tenderId}/status`, 'PATCH', { status: newStatus });
      setTenders(prev => prev.map(t => (t.id === tenderId ? { ...t, pipeline_status: newStatus } : t)));
      fetchKpis();
      // Re-query so a tender that changed stage leaves the list it no longer belongs to.
      fetchTenders();
    } catch (err) {
      console.error('Failed to update status:', err);
      throw err;
    }
  };

  const handleToggleBookmark = async (tenderId: string) => {
    try {
      const data = await apiMutate<{ is_bookmarked: number }>(`/api/tenders/${tenderId}/bookmark`, 'PATCH');
      setTenders(prev => prev.map(t => (t.id === tenderId ? { ...t, is_bookmarked: data.is_bookmarked } : t)));
    } catch (err) {
      console.error('Failed to toggle bookmark:', err);
      toast.error("Couldn't update the bookmark", errorMessageOf(err));
    }
  };

  const handleMarkViewed = async (tenderId: string) => {
    setTenders(prev => prev.map(t => (t.id === tenderId ? { ...t, viewed: 1 } : t)));
    try {
      await apiMutate(`/api/tenders/${tenderId}/viewed`, 'PATCH', { viewed: true });
    } catch {
      // Best-effort read state persistence
    }
  };

  const handleSaveNotes = async (tenderId: string, notes: string): Promise<void> => {
    await apiMutate(`/api/tenders/${tenderId}/notes`, 'PATCH', { notes });
    setTenders(prev => prev.map(t => (t.id === tenderId ? { ...t, status_notes: notes } : t)));
  };

  const handleSetResultDate = async (tenderId: string, date: string | null) => {
    try {
      await apiMutate(`/api/tenders/${tenderId}/result-date`, 'PATCH', { date });
      setTenders(prev => prev.map(t => (t.id === tenderId ? { ...t, result_expected_date: date } : t)));
    } catch (err) {
      console.error('Failed to set result date:', err);
      toast.error("Couldn't save the result date", errorMessageOf(err));
    }
  };

  const handleAcknowledgeCorrigendum = async (logId: string) => {
    try {
      await apiMutate(`/api/corrigenda/${logId}/acknowledge`, 'POST');
      fetchCorrigenda();
      fetchKpis();
      fetchTenders();
    } catch (err) {
      console.error('Failed to acknowledge corrigendum:', err);
      toast.error("Couldn't acknowledge the amendment", errorMessageOf(err));
    }
  };

  const handleLaunchHitl = async (portalId: string) => {
    try {
      const data = await apiMutate<{ isHeadlessFallback?: boolean; portalUrl?: string }>(
        `/api/portals/${portalId}/hitl-launch`,
        'POST'
      );
      if (data.isHeadlessFallback && isSafeHttpUrl(data.portalUrl)) {
        window.open(data.portalUrl, '_blank', 'noopener,noreferrer');
      }
    } catch (err) {
      console.error('HITL launch error:', err);
      toast.error("Couldn't open the verification browser", errorMessageOf(err));
    }
  };

  const handleVerifyHitl = async (portalId: string) => {
    try {
      await apiMutate(`/api/portals/${portalId}/hitl-verify`, 'POST');
      fetchPortals();
      fetchKpis();
    } catch (err) {
      console.error('HITL verify error:', err);
      toast.error("Couldn't confirm the portal verification", errorMessageOf(err));
    }
  };

  const handleSaveTrack = async (track: {
    id?: string;
    name: string;
    positive_keywords: string[];
    negative_keywords: string[];
  }) => {
    // Errors are rethrown so the Keywords dialog stays open and shows them inline (no duplicate toast).
    try {
      await apiMutate('/api/tracks', 'POST', track);
    } catch (err) {
      console.error('Failed to save track:', err);
      throw err;
    }
    void fetchTracks();
    void fetchTenders();
    toast.success(track.id ? 'Domain updated' : 'Domain added', track.name);
  };

  const handleDeleteTrack = async (id: string) => {
    const deletedTrack = tracks.find(t => t.id === id);
    try {
      await apiMutate(`/api/tracks/${id}`, 'DELETE');
    } catch (err) {
      console.error('Failed to delete track:', err);
      throw err;
    }
    void fetchTracks();
    if (deletedTrack && selectedTrack === deletedTrack.name) {
      setSelectedTrack('All');
    }
    void fetchTenders();
    toast.success('Domain deleted', deletedTrack?.name);
  };

  const handleClearDatabase = async (unreviewedOnly: boolean) => {
    try {
      await apiMutate('/api/tenders/clear', 'POST', { unreviewedOnly });
      await Promise.all([fetchTenders(), fetchKpis(), fetchCorrigenda()]);
    } catch (err) {
      console.error('Failed to clear database:', err);
      throw err;
    }
  };

  const handleAddPortal = async (portal: {
    portal_name: string;
    tenders_url: string;
    base_url?: string;
    category?: string;
    tier?: string;
    access_mode?: string;
    login_url?: string;
  }): Promise<boolean> => {
    try {
      await apiMutate('/api/portals', 'POST', portal);
      fetchPortals();
      fetchKpis();
      return true;
    } catch (err) {
      console.error('Failed to add portal:', err);
      throw err;
    }
  };

  const handleDeletePortal = async (
    portalId: string,
    options?: { removeUnreviewedTenders?: boolean }
  ): Promise<boolean> => {
    try {
      if (options?.removeUnreviewedTenders) {
        await apiMutate(`/api/portals/${portalId}`, 'DELETE', { removeUnreviewedTenders: true });
      } else {
        await apiMutate(`/api/portals/${portalId}`, 'DELETE');
      }
      fetchPortals();
      fetchKpis();
      fetchTenders();
      return true;
    } catch (err) {
      console.error('Failed to delete portal:', err);
      return false;
    }
  };

  const handleUpdatePortal = async (portalId: string, updates: Partial<PortalHealth>): Promise<boolean> => {
    try {
      await apiMutate(`/api/portals/${portalId}`, 'PUT', updates);
      fetchPortals();
      fetchKpis();
      fetchTenders();
      return true;
    } catch (err) {
      console.error('Failed to update portal:', err);
      throw err;
    }
  };

  const handleSelectTenderById = async (tenderId: string) => {
    try {
      const tender = await apiJson<Tender>(`/api/tenders/${tenderId}`);
      handleNavigate(isInboxTenderStatus(tender.pipeline_status) ? 'inbox' : 'pipeline');
      setFocusTenderId(tenderId);
    } catch (err) {
      console.error('Failed to open tender:', err);
      toast.error("Couldn't open that tender", errorMessageOf(err));
    }
  };

  const handleTenderDeleted = useCallback(
    (deletedId: string) => {
      setTenders(prev => prev.filter(t => t.id !== deletedId));
      void fetchKpis();
    },
    [fetchKpis]
  );

  const currentView: TendersView | null = inboxMode ? 'inbox' : pipelineMode ? 'pipeline' : todayMode ? 'today' : null;
  const tendersLoadState: LoadState =
    currentView !== null && loadedView === currentView
      ? 'loaded'
      : failedLoad && failedLoad.view === currentView
        ? 'error'
        : 'loading';
  const tendersLoadError = tendersLoadState === 'error' ? (failedLoad?.message ?? null) : null;
  const retryTenders = () => void fetchTenders();

  const portalsIssueCount = portals.filter(p => p.status === 'hitl_required' || isPortalOffline(p)).length;
  const localInboxUnread = tenders.filter(t => isInboxTenderStatus(t.pipeline_status) && !t.viewed).length;
  const inboxUnreadCount = typeof kpiStats.unreadInbox === 'number' ? kpiStats.unreadInbox : localInboxUnread;

  const notificationBell = (
    <NotificationCentre
      corrigenda={corrigenda}
      portals={portals}
      onAcknowledgeCorrigendum={id => void handleAcknowledgeCorrigendum(id)}
      onLaunchHitl={id => void handleLaunchHitl(id)}
      onSelectTenderById={id => void handleSelectTenderById(id)}
      onOpenPortals={() => handleNavigate('portals')}
    />
  );

  return (
    <AppShell
      section={section}
      onNavigate={handleNavigate}
      inboxCount={inboxUnreadCount}
      pipelineCount={kpiStats.inPipeline}
      vaultWarningCount={vaultWarningCount}
      portalsCount={portals.length}
      portalsIssueCount={portalsIssueCount}
      keywordsCount={tracks.length}
      scanStatus={scanStatus}
      onRunScan={() => handleRunScan()}
      onRunDeepScan={() => handleRunScan(undefined, 'deep')}
      networkStatus={networkStatus}
      checkingNetwork={checkingNetwork}
      onRecheckNetwork={handleRecheckNetwork}
      themePref={themePref}
      onThemePref={changeThemePref}
    >
      <HitlBanner portals={portals} onLaunchHitl={id => void handleLaunchHitl(id)} />
      {paletteOpen && (
        <CommandPalette
          open
          onClose={() => setPaletteOpen(false)}
          onNavigate={handleNavigate}
          onRunScan={() => void handleRunScan()}
          onRunDeepScan={() => void handleRunScan(undefined, 'deep')}
          onThemePref={changeThemePref}
          onOpenTender={id => void handleSelectTenderById(id)}
          scanning={scanStatus.isScanning}
        />
      )}

      {/* 2. Main Active Workspace */}
      {todayMode ? (
        <TodayScreen
          stats={kpiStats}
          tenders={tenders}
          loadState={tendersLoadState}
          loadError={tendersLoadError}
          onRetry={retryTenders}
          corrigenda={corrigenda}
          portals={portals}
          vaultWarnings={vaultWarnings}
          vaultWarningCount={vaultWarningCount}
          onOpenTender={id => void handleSelectTenderById(id)}
          onAcknowledgeCorrigendum={id => void handleAcknowledgeCorrigendum(id)}
          onLaunchHitl={id => void handleLaunchHitl(id)}
          onOpenPortals={() => handleNavigate('portals')}
          onOpenInbox={() => handleNavigate('inbox')}
          onOpenVault={() => handleNavigate('vault')}
          headerActions={notificationBell}
        />
      ) : inboxMode ? (
        <InboxScreen
          tenders={tenders}
          loadState={tendersLoadState}
          loadError={tendersLoadError}
          onRetry={retryTenders}
          headerActions={notificationBell}
          tracks={tracks}
          portals={portals}
          corrigenda={corrigenda}
          selectedTrack={selectedTrack}
          onSelectTrack={setSelectedTrack}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          bookmarkedOnly={bookmarkedOnly}
          onToggleBookmarked={() => setBookmarkedOnly(prev => !prev)}
          corrigendumOnly={corrigendumOnly}
          onToggleCorrigendum={() => setCorrigendumOnly(prev => !prev)}
          onStatusChange={handleUpdateStatus}
          onAcknowledgeCorrigendum={handleAcknowledgeCorrigendum}
          onSaveNotes={handleSaveNotes}
          onSetResultDate={handleSetResultDate}
          onToggleBookmark={handleToggleBookmark}
          onMarkViewed={handleMarkViewed}
          focusId={focusTenderId}
          onFocusConsumed={() => setFocusTenderId(null)}
          docQueue={scanStatus.docQueue}
          onManageKeywords={() => handleNavigate('keywords')}
          onOpenVault={() => handleNavigate('vault')}
          onTenderUpdated={updated => setTenders(prev => prev.map(t => (t.id === updated.id ? updated : t)))}
          onTenderDeleted={handleTenderDeleted}
          onOpenTender={id => void handleSelectTenderById(id)}
          onTenderCreated={created => {
            setTenders(prev => [created, ...prev]);
            fetchKpis();
          }}
        />
      ) : pipelineMode ? (
        <PipelineScreen
          tenders={tenders}
          usdToPkrRate={kpiStats.usdToPkrRate}
          headerActions={notificationBell}
          loadState={tendersLoadState}
          loadError={tendersLoadError}
          onRetry={retryTenders}
          corrigenda={corrigenda}
          docQueue={scanStatus.docQueue}
          onStatusChange={handleUpdateStatus}
          onAcknowledgeCorrigendum={handleAcknowledgeCorrigendum}
          onSaveNotes={handleSaveNotes}
          onToggleBookmark={handleToggleBookmark}
          onSetResultDate={handleSetResultDate}
          onOpenVault={() => handleNavigate('vault')}
          onTenderUpdated={updated => setTenders(prev => prev.map(t => (t.id === updated.id ? updated : t)))}
          onTenderDeleted={handleTenderDeleted}
          focusId={focusTenderId}
          onOpenTender={id => void handleSelectTenderById(id)}
        />
      ) : (
        <div className="flex-1">
          <SourcesScreen
            headerActions={notificationBell}
            initialTab={section}
            onVaultWarningsChange={count => {
              setVaultWarningCount(count);
              void fetchVaultWarnings();
            }}
            tracks={tracks}
            portals={portals}
            onSaveTrack={handleSaveTrack}
            onDeleteTrack={handleDeleteTrack}
            onUpdatePortal={handleUpdatePortal}
            onAddPortal={handleAddPortal}
            onDeletePortal={handleDeletePortal}
            onPortalsChanged={() => {
              fetchPortals();
              fetchKpis();
            }}
            onLaunchHitl={handleLaunchHitl}
            onVerifyHitl={handleVerifyHitl}
            onScanSinglePortal={handleRunScan}
            onClearInbox={() => handleClearDatabase(true)}
            onEraseAll={() => handleClearDatabase(false)}
          />
        </div>
      )}
    </AppShell>
  );
}
