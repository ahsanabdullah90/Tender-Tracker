import { Suspense, useCallback, useEffect, useState, type ComponentProps } from 'react';
import { HitlBanner, NotificationCentre } from './components/NotificationCentre';
import { AppShell, Section } from './components/AppShell';
import { CommandPalette } from './components/CommandPalette';
import { StandaloneTenderDetail } from './components/inbox/StandaloneTenderDetail';
import { InboxScreen } from './components/InboxScreen';
import type { PipelineScreen as PipelineScreenType } from './components/PipelineScreen';
import type { ProposalStudioScreen as ProposalStudioScreenType } from './components/ProposalStudioScreen';
import { TodayScreen } from './components/TodayScreen';
import type { AlertsScreen as AlertsScreenType } from './components/AlertsScreen';
import type { HealthScreen as HealthScreenType } from './components/HealthScreen';
import { BackgroundTasksScreen } from './components/BackgroundTasksScreen';
import { AlertsNavProvider } from './components/alerts/AlertsContext';
import { ProfileSettingsProvider } from './components/app/ProfileSettingsContext';
import { Tender, isInboxTenderStatus, type OneDriveSyncStatus } from '../shared/types';
import { isReviewTender } from '../shared/tenderFit';
import { apiJson } from './utils/apiClient';
import { isPortalOffline } from './utils/format';
import { lazyWithRetry } from './utils/lazyWithRetry';
import type { SourcesScreenProps, SettingsSubTab } from './components/sources/shared';
import { LoadingRegion, Skeleton, ToastProvider, useToast, errorMessageOf } from './ui';
import { Notice } from './ui/panels';
import { readSection, writeSection, type TendersView } from './components/app/appState';
import { useThemePreference, useCommandPaletteShortcut } from './components/app/shellHooks';
import { useTendersList } from './components/app/useTendersList';
import { useAppMetadata } from './components/app/useAppMetadata';
import { useNetworkMonitor } from './components/app/useNetworkMonitor';
import { useScanStream } from './components/app/useScanStream';
import { useTenderActions } from './components/app/useTenderActions';
import { useSourceActions } from './components/app/useSourceActions';

/** Settings, Portals, Keywords, Firm Vault, Pipeline, Alerts, Health and the Studio load on first visit, keeping them out of the start-up bundle. */
const SourcesScreen = lazyWithRetry<SourcesScreenProps>(() =>
  import('./components/SourcesScreen').then(m => ({ default: m.SourcesScreen }))
);
const PipelineScreen = lazyWithRetry<ComponentProps<typeof PipelineScreenType>>(() =>
  import('./components/PipelineScreen').then(m => ({ default: m.PipelineScreen }))
);
const AlertsScreen = lazyWithRetry<ComponentProps<typeof AlertsScreenType>>(() =>
  import('./components/AlertsScreen').then(m => ({ default: m.AlertsScreen }))
);
const HealthScreen = lazyWithRetry<ComponentProps<typeof HealthScreenType>>(() =>
  import('./components/HealthScreen').then(m => ({ default: m.HealthScreen }))
);
const ProposalStudioScreen = lazyWithRetry<ComponentProps<typeof ProposalStudioScreenType>>(() =>
  import('./components/ProposalStudioScreen').then(m => ({ default: m.ProposalStudioScreen }))
);

export default function App() {
  return (
    <ToastProvider>
      <AppContent />
    </ToastProvider>
  );
}

/*
  App shell state and screen routing. Data loading, live updates and actions live in hooks
  under components/app/; their order below keeps the original request order (tenders first,
  then metadata, network and the event stream).
*/
function AppContent() {
  const toast = useToast();
  const { themePref, changeThemePref } = useThemePreference();
  const { paletteOpen, closePalette } = useCommandPaletteShortcut();

  // UI Filtering & Navigation States
  const [selectedTrack, setSelectedTrack] = useState<string>('All');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [bookmarkedOnly, setBookmarkedOnly] = useState<boolean>(false);
  const [corrigendumOnly, setCorrigendumOnly] = useState<boolean>(false);
  const [section, setSection] = useState<Section>(readSection);
  // A tender to open when arriving from an alert banner.
  const [focusTenderId, setFocusTenderId] = useState<string | null>(null);
  // The tender whose alert to show when Alerts is opened from a marker or banner.
  const [alertsFocusTenderId, setAlertsFocusTenderId] = useState<string | null>(null);
  // A tender opened by id on its own panel (Agency History links, command palette results).
  const [standaloneTenderId, setStandaloneTenderId] = useState<string | null>(null);
  const [settingsSubTab, setSettingsSubTab] = useState<SettingsSubTab | undefined>(undefined);
  const [syncUpdate, setSyncUpdate] = useState<OneDriveSyncStatus | null>(null);

  const handleNavigate = (next: Section, subTab?: SettingsSubTab) => {
    setSection(next);
    setSettingsSubTab(next === 'settings' ? subTab : undefined);
    setFocusTenderId(null);
    setAlertsFocusTenderId(null);
    writeSection(next);
  };

  // The Inbox only lists tenders that have not been reviewed yet. Today loads every tender, unfiltered.
  const inboxMode = section === 'inbox';
  const pipelineMode = section === 'pipeline';
  // The Studio lists the same tracked tenders as the Pipeline.
  const studioMode = section === 'studio';
  const todayMode = section === 'today';
  const alertsMode = section === 'alerts';
  const view: TendersView = inboxMode
    ? 'inbox'
    : pipelineMode || studioMode
      ? 'pipeline'
      : todayMode
        ? 'today'
        : 'other';

  const list = useTendersList(view, { selectedTrack, searchQuery, bookmarkedOnly, corrigendumOnly }, toast);
  const { tenders, setTenders, fetchTenders } = list;
  const meta = useAppMetadata(toast);
  const { tracks, portals, corrigenda, kpiStats, fetchPortals, fetchKpis, fetchCorrigenda } = meta;
  const { setVaultWarningCount, fetchVaultWarnings } = meta;
  // Stable, so the Firm Vault page never reloads because App re-rendered (CL-1). The list refresh
  // keeps the Today page's certificate warnings in step after a Vault change.
  const handleVaultWarningsChange = useCallback(
    (count: number) => {
      setVaultWarningCount(count);
      void fetchVaultWarnings();
    },
    [setVaultWarningCount, fetchVaultWarnings]
  );
  const network = useNetworkMonitor(() => {
    void fetchTenders();
    void fetchPortals();
    void fetchKpis();
  });
  const { scanStatus, runScan } = useScanStream(
    { fetchTenders, fetchPortals, fetchCorrigenda, fetchKpis, fetchNetworkStatus: network.fetchNetworkStatus },
    toast
  );
  const actions = useTenderActions({
    setTenders,
    fetchKpis,
    fetchPriorityModel: meta.fetchPriorityModel,
    toast
  });
  const sources = useSourceActions({
    tracks,
    selectedTrack,
    setSelectedTrack,
    fetchTenders,
    fetchTracks: meta.fetchTracks,
    fetchPortals,
    fetchKpis,
    fetchCorrigenda,
    toast
  });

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

  const retryTenders = () => void fetchTenders();
  const portalsIssueCount = portals.filter(p => p.status === 'hitl_required' || isPortalOffline(p)).length;
  const hitlPending = portals.some(p => p.status === 'hitl_required');
  useEffect(() => {
    if (!hitlPending) return;
    // Closing the verification window resumes the portal on the server: refresh when the operator comes back.
    const onFocus = () => void fetchPortals();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [hitlPending, fetchPortals]);
  useEffect(() => {
    let active = true;
    apiJson<OneDriveSyncStatus>('/api/sync/onedrive/status')
      .then(s => {
        if (active && s?.updateAvailable && s.remoteManifest) setSyncUpdate(s);
      })
      .catch(() => {
        /* best-effort startup check; ignore when offline or in unit tests */
      });
    return () => {
      active = false;
    };
  }, []);
  const localInboxUnread = tenders.filter(
    t => isInboxTenderStatus(t.pipeline_status) && !isReviewTender(t) && !t.viewed
  ).length;
  const inboxUnreadCount = typeof kpiStats.unreadInbox === 'number' ? kpiStats.unreadInbox : localInboxUnread;

  // Markers and banners anywhere open Alerts on that tender's change (AlertsNavProvider below).
  const openAlerts = useCallback((tenderId?: string) => {
    setStandaloneTenderId(null);
    setSection('alerts');
    writeSection('alerts');
    setAlertsFocusTenderId(tenderId ?? null);
  }, []);
  const refreshAfterAlertDecision = useCallback(() => {
    void fetchCorrigenda();
    void fetchKpis();
    void fetchTenders();
  }, [fetchCorrigenda, fetchKpis, fetchTenders]);

  const notificationBell = (
    <NotificationCentre
      corrigenda={corrigenda}
      portals={portals}
      onLaunchHitl={id => void sources.launchHitl(id)}
      onOpenAlerts={() => handleNavigate('alerts')}
      onOpenPortals={() => handleNavigate('portals')}
    />
  );

  const tasksActiveCount =
    (scanStatus.isScanning ? 1 : 0) +
    (scanStatus.docQueue?.isFetching || (scanStatus.docQueue?.processing ?? 0) > 0 ? 1 : 0);

  return (
    <ProfileSettingsProvider>
      <AlertsNavProvider pending={corrigenda} openAlerts={openAlerts}>
        <AppShell
          section={section}
          onNavigate={handleNavigate}
          alertsCount={corrigenda.length}
          inboxCount={inboxUnreadCount}
          vaultWarningCount={meta.vaultWarningCount}
          portalsIssueCount={portalsIssueCount}
          tasksActiveCount={tasksActiveCount}
          scanStatus={scanStatus}
          onRunScan={() => runScan()}
          onRunDeepScan={() => runScan(undefined, 'deep')}
          networkStatus={network.networkStatus}
          checkingNetwork={network.checkingNetwork}
          onRecheckNetwork={network.recheckNetwork}
          themePref={themePref}
          onThemePref={changeThemePref}
        >
          <HitlBanner
            portals={portals}
            onLaunchHitl={id => void sources.launchHitl(id)}
            onVerifyHitl={id => void sources.verifyHitl(id)}
          />
          {syncUpdate?.remoteManifest && (
            <div className="mx-6 mt-3">
              <Notice tone="warn" onDismiss={() => setSyncUpdate(null)}>
                <span className="flex flex-wrap items-center gap-3">
                  <span>
                    Newer OneDrive snapshot from <strong>{syncUpdate.remoteManifest.hostname}</strong> (
                    {syncUpdate.remoteManifest.tenderCount} tenders).
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setSyncUpdate(null);
                      handleNavigate('settings', 'onedrive');
                    }}
                    className="cursor-pointer font-semibold underline"
                  >
                    Review & Pull
                  </button>
                </span>
              </Notice>
            </div>
          )}
          {paletteOpen && (
            <CommandPalette
              open
              onClose={closePalette}
              onNavigate={handleNavigate}
              onRunScan={() => void runScan()}
              onRunDeepScan={() => void runScan(undefined, 'deep')}
              onThemePref={changeThemePref}
              onOpenTender={setStandaloneTenderId}
              scanning={scanStatus.isScanning}
            />
          )}
          {standaloneTenderId && (
            <StandaloneTenderDetail
              tenderId={standaloneTenderId}
              corrigenda={corrigenda}
              docQueue={scanStatus.docQueue}
              onClose={() => setStandaloneTenderId(null)}
              onOpenTender={setStandaloneTenderId}
              onShowInList={tender => {
                setStandaloneTenderId(null);
                void handleSelectTenderById(tender.id);
              }}
              onSaveNotes={actions.saveNotes}
              onOpenVault={() => {
                setStandaloneTenderId(null);
                handleNavigate('vault');
              }}
              onTenderUpdated={actions.tenderUpdated}
              onTenderDeleted={actions.tenderDeleted}
            />
          )}

          {/* 2. Main Active Workspace */}
          <Suspense
            fallback={
              <LoadingRegion label="Loading…" className="p-6">
                <Skeleton className="h-6 w-1/3" />
              </LoadingRegion>
            }
          >
            {alertsMode ? (
              <AlertsScreen
                headerActions={notificationBell}
                focusTenderId={alertsFocusTenderId}
                onAlertsChanged={refreshAfterAlertDecision}
                onOpenTender={setStandaloneTenderId}
              />
            ) : todayMode ? (
              <TodayScreen
                stats={kpiStats}
                tenders={tenders}
                loadState={list.loadState}
                loadError={list.loadError}
                onRetry={retryTenders}
                corrigenda={corrigenda}
                portals={portals}
                vaultWarnings={meta.vaultWarnings}
                vaultWarningCount={meta.vaultWarningCount}
                onOpenTender={id => void handleSelectTenderById(id)}
                onLaunchHitl={id => void sources.launchHitl(id)}
                onOpenPortals={() => handleNavigate('portals')}
                onOpenInbox={() => handleNavigate('inbox')}
                onOpenVault={() => handleNavigate('vault')}
                headerActions={notificationBell}
              />
            ) : inboxMode ? (
              <InboxScreen
                tenders={tenders}
                loadState={list.loadState}
                loadError={list.loadError}
                onRetry={retryTenders}
                headerActions={notificationBell}
                summaryList
                startOnDashboard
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
                onStatusChange={actions.updateStatus}
                onSaveNotes={actions.saveNotes}
                onSetResultDate={actions.setResultDate}
                onToggleBookmark={actions.toggleBookmark}
                onMarkViewed={actions.markViewed}
                focusId={focusTenderId}
                onFocusConsumed={() => setFocusTenderId(null)}
                docQueue={scanStatus.docQueue}
                onManageKeywords={() => handleNavigate('keywords')}
                onOpenVault={() => handleNavigate('vault')}
                filteredOut={kpiStats.filteredOut}
                fitCheck={kpiStats.fitCheck}
                priorityModel={meta.priorityModel}
                onTenderUpdated={actions.tenderUpdated}
                onTenderDeleted={actions.tenderDeleted}
                onOpenTender={setStandaloneTenderId}
                onTenderCreated={created => {
                  setTenders(prev => [created, ...prev]);
                  void fetchKpis();
                }}
              />
            ) : pipelineMode ? (
              <PipelineScreen
                tenders={tenders}
                summaryList
                usdToPkrRate={kpiStats.usdToPkrRate}
                headerActions={notificationBell}
                loadState={list.loadState}
                loadError={list.loadError}
                onRetry={retryTenders}
                corrigenda={corrigenda}
                docQueue={scanStatus.docQueue}
                onStatusChange={actions.updateStatus}
                onSaveNotes={actions.saveNotes}
                onToggleBookmark={actions.toggleBookmark}
                onSetResultDate={actions.setResultDate}
                onOpenVault={() => handleNavigate('vault')}
                onTenderUpdated={actions.tenderUpdated}
                onTenderDeleted={actions.tenderDeleted}
                focusId={focusTenderId}
                onOpenTender={setStandaloneTenderId}
              />
            ) : studioMode ? (
              <ProposalStudioScreen
                tenders={tenders}
                summaryList
                headerActions={notificationBell}
                loadState={list.loadState}
                loadError={list.loadError}
                onRetry={retryTenders}
                focusId={focusTenderId}
                onTenderUpdated={actions.tenderUpdated}
              />
            ) : section === 'health' ? (
              <HealthScreen onNavigate={handleNavigate} headerActions={notificationBell} />
            ) : section === 'tasks' ? (
              <BackgroundTasksScreen
                scanStatus={scanStatus}
                checkingNetwork={network.checkingNetwork}
                onRunQuickScan={() => void runScan()}
                onRunDeepScan={() => void runScan(undefined, 'deep')}
                onRecheckNetwork={network.recheckNetwork}
                onOpenTender={setStandaloneTenderId}
                headerActions={notificationBell}
              />
            ) : (
              <div className="flex-1">
                <SourcesScreen
                  headerActions={notificationBell}
                  initialTab={section}
                  initialSettingsTab={settingsSubTab}
                  onVaultWarningsChange={handleVaultWarningsChange}
                  tracks={tracks}
                  portals={portals}
                  onSaveTrack={sources.saveTrack}
                  onDeleteTrack={sources.deleteTrack}
                  onPreviewTrackChange={sources.previewTrackChange}
                  onApplyKeywordChanges={sources.applyKeywordChanges}
                  onUndoKeywordChange={sources.undoKeywordChange}
                  onUpdatePortal={sources.updatePortal}
                  onAddPortal={sources.addPortal}
                  onDeletePortal={sources.deletePortal}
                  onPortalsChanged={() => {
                    void fetchPortals();
                    void fetchKpis();
                  }}
                  onLaunchHitl={sources.launchHitl}
                  onVerifyHitl={sources.verifyHitl}
                  onScanSinglePortal={runScan}
                  onClearInbox={() => sources.clearDatabase(true)}
                  onEraseAll={() => sources.clearDatabase(false)}
                  onPriorityModelChange={meta.setPriorityModel}
                />
              </div>
            )}
          </Suspense>
        </AppShell>
      </AlertsNavProvider>
    </ProfileSettingsProvider>
  );
}
