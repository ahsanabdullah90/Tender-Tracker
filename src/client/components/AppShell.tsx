import React, { useEffect, useId, useRef, useState } from 'react';
import {
  Inbox,
  Kanban,
  LayoutDashboard,
  Building2,
  Globe,
  SlidersHorizontal,
  Settings,
  RefreshCw,
  Monitor,
  Sun,
  Moon,
  Wifi,
  WifiOff,
  AlertTriangle,
  ChevronUp,
  TriangleAlert
} from 'lucide-react';
import { ScanStatus, NetworkStatus, NetworkState } from '../../shared/types';
import { ThemePref } from '../theme';
import { Button, Flyout, HIT_AREA_32_CLASS } from '../ui';
import { useTick } from '../utils/hooks';

export type Section = 'today' | 'inbox' | 'pipeline' | 'vault' | 'portals' | 'keywords' | 'settings';

interface AppShellProps {
  section: Section;
  onNavigate: (section: Section) => void;
  inboxCount?: number;
  pipelineCount?: number;
  vaultWarningCount?: number;
  portalsCount?: number;
  portalsIssueCount?: number;
  keywordsCount?: number;
  scanStatus: ScanStatus;
  onRunScan: () => void;
  onRunDeepScan?: () => void;
  networkStatus?: NetworkStatus | null;
  checkingNetwork?: boolean;
  onRecheckNetwork?: () => void;
  themePref: ThemePref;
  onThemePref: (pref: ThemePref) => void;
  children: React.ReactNode;
}

interface NavGroup {
  heading: string;
  items: { id: Section; label: string; icon: typeof Inbox }[];
}

const navGroups: NavGroup[] = [
  {
    heading: 'Pursuit',
    items: [
      { id: 'today', label: 'Today', icon: LayoutDashboard },
      { id: 'inbox', label: 'Inbox', icon: Inbox },
      { id: 'pipeline', label: 'Pipeline', icon: Kanban },
      { id: 'vault', label: 'Firm Vault', icon: Building2 }
    ]
  },
  {
    heading: 'Watchdog',
    items: [
      { id: 'portals', label: 'Portals', icon: Globe },
      { id: 'keywords', label: 'Keywords', icon: SlidersHorizontal }
    ]
  },
  {
    heading: 'System',
    items: [{ id: 'settings', label: 'Settings & data', icon: Settings }]
  }
];

const themeOptions: { id: ThemePref; label: string; icon: typeof Monitor }[] = [
  { id: 'system', label: 'System', icon: Monitor },
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'dark', label: 'Dark', icon: Moon }
];

function ThemeSwitch({ value, onChange }: { value: ThemePref; onChange: (p: ThemePref) => void }) {
  return (
    <div role="radiogroup" aria-label="Theme" className="grid grid-cols-3 gap-0.5 rounded-lg bg-surface-2 p-0.5">
      {themeOptions.map(opt => {
        const on = value === opt.id;
        const Icon = opt.icon;
        return (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(opt.id)}
            className={`flex cursor-pointer items-center justify-center gap-1 rounded-md py-1 text-2xs font-semibold ${
              on ? 'bg-surface text-ink shadow-xs' : 'text-ink-muted hover:text-ink'
            }`}
          >
            <Icon aria-hidden="true" className="h-3 w-3 shrink-0" />
            <span>{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export function AppShell({
  section,
  onNavigate,
  inboxCount,
  pipelineCount,
  vaultWarningCount,
  portalsCount,
  portalsIssueCount,
  keywordsCount,
  scanStatus,
  onRunScan,
  onRunDeepScan,
  networkStatus,
  checkingNetwork,
  onRecheckNetwork,
  themePref,
  onThemePref,
  children
}: AppShellProps) {
  const scanning = scanStatus.isScanning;
  const lastSync = scanStatus.lastScanTimestamp
    ? new Date(scanStatus.lastScanTimestamp).toLocaleTimeString('en-GB', {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'Asia/Karachi'
      })
    : null;

  const syncText = scanning
    ? `Scanning ${scanStatus.currentPortal ?? ''} (${scanStatus.progressPercent}%)`.replace('  ', ' ')
    : lastSync
      ? `Synced ${lastSync}`
      : 'Not synced yet';

  const fullScanTime = scanStatus.lastFullScanTimestamp || scanStatus.lastScanTimestamp;
  const now = useTick(60_000);
  const fullScanAgeHours = fullScanTime ? (now - new Date(fullScanTime).getTime()) / (1000 * 60 * 60) : null;
  const isFullScanStale = fullScanAgeHours !== null && fullScanAgeHours >= 24;

  const netLabelId = useId();
  const netDetailId = useId();

  const netState = networkStatus?.state ?? null;
  const isOffline = netState === 'offline';
  const isDegraded = netState === 'degraded';
  const deepPaused = Boolean(networkStatus?.heavyTasksPaused);

  const netContainerClass = isOffline
    ? 'rounded-lg bg-danger-soft px-2 py-1.5 text-danger forced-colors:border forced-colors:border-[CanvasText]'
    : isDegraded
      ? 'rounded-lg bg-warn-soft px-2 py-1.5 text-warn forced-colors:border forced-colors:border-[CanvasText]'
      : 'rounded-lg px-2 py-1.5 text-ink-muted';

  const NetIcon = isOffline ? WifiOff : isDegraded ? AlertTriangle : Wifi;
  const netIconClass = isOffline ? 'text-danger' : isDegraded ? 'text-warn' : 'text-ok';

  const netLabel = isOffline
    ? 'Network: Offline'
    : isDegraded
      ? 'Network: Slow'
      : networkStatus?.latencyMs != null
        ? `Network: Healthy (${networkStatus.latencyMs}ms)`
        : 'Network: Healthy';

  const netSubtitle =
    networkStatus && netState !== 'online'
      ? [
          isOffline ? 'Scans & downloads paused' : isDegraded ? 'Heavy tasks paused' : null,
          networkStatus.deferredHeavyTasks?.deepScanPending ? 'Deep scan held' : null,
          (networkStatus.deferredHeavyTasks?.pendingDocumentJobs ?? 0) > 0
            ? `${networkStatus.deferredHeavyTasks.pendingDocumentJobs} doc(s) queued`
            : null
        ]
          .filter(Boolean)
          .join(' · ')
      : '';

  const [politeAnnouncement, setPoliteAnnouncement] = useState('');
  const [assertiveAnnouncement, setAssertiveAnnouncement] = useState('');
  const prevNetStateRef = useRef<NetworkState | null>(null);
  const wasCheckingRef = useRef(false);
  const prevPausedReasonRef = useRef<string | null>(null);

  useEffect(() => {
    if (checkingNetwork) {
      wasCheckingRef.current = true;
      // oxlint-disable-next-line react/set-state-in-effect -- live-region announcements are driven by network state transitions
      setPoliteAnnouncement('');
      setAssertiveAnnouncement('');
      return;
    }
    const completedRecheck = wasCheckingRef.current;
    wasCheckingRef.current = false;
    if (!netState) return;

    const prevState = prevNetStateRef.current;
    prevNetStateRef.current = netState;

    const stateChanged = prevState !== null && prevState !== netState;
    const initialAbnormal = prevState === null && netState !== 'online';
    if (!stateChanged && !initialAbnormal && !completedRecheck) return;

    if (netState === 'offline') {
      setPoliteAnnouncement('');
      setAssertiveAnnouncement(netSubtitle ? `Network offline. ${netSubtitle}.` : 'Network offline.');
    } else if (netState === 'degraded') {
      setAssertiveAnnouncement('');
      setPoliteAnnouncement(netSubtitle ? `Network slow. ${netSubtitle}.` : 'Network slow.');
    } else {
      setAssertiveAnnouncement('');
      setPoliteAnnouncement(
        prevState && prevState !== 'online' ? 'Network restored. Connection is healthy.' : 'Network healthy.'
      );
    }
  }, [netState, checkingNetwork, netSubtitle]);

  const visiblePausedReason = !scanning && scanStatus.pausedReason ? scanStatus.pausedReason : null;
  const dqLive = scanStatus.docQueue;
  const docsBusy =
    !scanning && Boolean(dqLive && (dqLive.isFetching || dqLive.totalPending > 0 || (dqLive.processing ?? 0) > 0));
  // One status line in the footer; the details live in the Activity popover.
  const statusLine = scanning
    ? syncText
    : isOffline
      ? 'Offline · scans paused'
      : isDegraded
        ? `Slow network · ${syncText}`
        : syncText;
  const activitySummary = [
    syncText,
    networkStatus ? netLabel.replace('Network: ', 'network ').toLowerCase() : null,
    isFullScanStale && fullScanAgeHours !== null ? `last full scan ${Math.round(fullScanAgeHours)}h ago` : null,
    docsBusy ? 'documents processing' : null,
    visiblePausedReason ? 'scan paused' : null
  ]
    .filter(Boolean)
    .join(', ');
  useEffect(() => {
    if (visiblePausedReason && visiblePausedReason !== prevPausedReasonRef.current) {
      setPoliteAnnouncement(visiblePausedReason);
    }
    prevPausedReasonRef.current = visiblePausedReason;
  }, [visiblePausedReason]);

  const renderNavBadge = (id: Section) => {
    if (id === 'inbox' && (inboxCount ?? 0) > 0) {
      return (
        <span className="rounded-full bg-surface-2 px-1.5 py-0.5 font-mono text-2xs font-semibold text-ink-muted">
          {inboxCount}
        </span>
      );
    }
    if (id === 'pipeline' && (pipelineCount ?? 0) > 0) {
      return (
        <span className="rounded-full bg-surface-2 px-1.5 py-0.5 font-mono text-2xs font-semibold text-ink-muted">
          {pipelineCount}
        </span>
      );
    }
    if (id === 'vault' && (vaultWarningCount ?? 0) > 0) {
      return (
        <span
          data-testid="vault-warning-badge"
          title={`${vaultWarningCount} statutory certificate(s) expired or expiring within 30 days`}
          className="rounded-full bg-warn-soft px-1.5 py-0.5 font-mono text-2xs font-semibold text-warn"
        >
          ! {vaultWarningCount}
        </span>
      );
    }
    if (id === 'portals') {
      if ((portalsIssueCount ?? 0) > 0) {
        return (
          <span
            data-testid="portals-issue-badge"
            title={`${portalsIssueCount} portal(s) need attention`}
            className="rounded-full bg-warn-soft px-1.5 py-0.5 font-mono text-2xs font-semibold text-warn"
          >
            ! {portalsIssueCount}
          </span>
        );
      }
      if ((portalsCount ?? 0) > 0) {
        return (
          <span className="rounded-full bg-surface-2 px-1.5 py-0.5 font-mono text-2xs font-semibold text-ink-muted">
            {portalsCount}
          </span>
        );
      }
    }
    if (id === 'keywords' && (keywordsCount ?? 0) > 0) {
      return (
        <span className="rounded-full bg-surface-2 px-1.5 py-0.5 font-mono text-2xs font-semibold text-ink-muted">
          {keywordsCount}
        </span>
      );
    }
    return null;
  };

  return (
    <div className="flex h-dvh overflow-hidden bg-bg text-ink">
      <a
        href="#main-content"
        className="sr-only z-[70] rounded-lg bg-accent px-4 py-2 font-semibold text-accent-ink focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        Skip to main content
      </a>
      <aside className="flex h-full w-60 shrink-0 flex-col gap-4 border-r border-line bg-surface p-4">
        <div className="flex items-center gap-2.5 px-2 shrink-0">
          <img
            src="/brand/logo-mark-28.png"
            srcSet="/brand/logo-mark-28.png 1x, /brand/logo-mark-56.png 2x, /brand/logo-mark-84.png 3x"
            width={28}
            height={28}
            alt=""
            className="h-7 w-7 shrink-0 object-contain"
          />
          <span className="text-sm font-bold tracking-tight">Tender Tracker</span>
        </div>

        <nav aria-label="Main" className="flex-1 min-h-0 overflow-y-auto -mx-1 px-1 space-y-4">
          {navGroups.map(group => (
            <div key={group.heading}>
              <div className="px-3 pb-1 text-2xs font-bold uppercase tracking-wider text-ink-muted">
                {group.heading}
              </div>
              <div className="flex flex-col gap-0.5">
                {group.items.map(({ id, label, icon: Icon }) => {
                  const on = section === id;
                  const badge = renderNavBadge(id);
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => onNavigate(id)}
                      aria-current={on ? 'page' : undefined}
                      className="relative flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-3 py-1.5 text-left text-sm font-medium text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink aria-[current=page]:bg-accent-soft aria-[current=page]:font-semibold aria-[current=page]:text-accent before:absolute before:inset-y-1.5 before:left-0 before:w-1 before:rounded-r before:bg-transparent aria-[current=page]:before:bg-accent forced-colors:aria-[current=page]:outline forced-colors:aria-[current=page]:outline-2"
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
                        <span className="truncate">{label}</span>
                      </span>
                      {badge}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        <div className="mt-auto flex shrink-0 flex-col gap-2 border-t border-line/60 pt-2">
          <div role="status" className="sr-only" data-testid="status-announcer">
            {politeAnnouncement}
          </div>
          <div role="alert" className="sr-only" data-testid="alert-announcer">
            {assertiveAnnouncement}
          </div>
          <Flyout
            label="Activity"
            placement="above"
            align="start"
            keepMounted
            className="w-full"
            panelClassName="w-72"
            panelTestId="activity-panel"
            triggerTestId="activity-status"
            triggerLabel={`Activity: ${activitySummary}`}
            triggerTitle="Scan, network and document activity"
            triggerClassName="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-ink-muted hover:bg-surface-2 hover:text-ink aria-expanded:bg-surface-2"
            triggerContent={
              <>
                <span
                  aria-hidden="true"
                  className={`h-2 w-2 shrink-0 rounded-full ${scanning ? 'motion-safe:animate-pulse bg-warn' : isOffline || isFullScanStale ? 'bg-danger' : isDegraded || visiblePausedReason ? 'bg-warn' : 'bg-ok'}`}
                />
                <span className="min-w-0 flex-1 truncate">{statusLine}</span>
                {docsBusy && (
                  <RefreshCw aria-hidden="true" className="h-3 w-3 shrink-0 text-accent motion-safe:animate-spin" />
                )}
                {networkStatus && netState !== 'online' && (
                  <NetIcon aria-hidden="true" className={`h-3.5 w-3.5 shrink-0 ${netIconClass}`} />
                )}
                {(isFullScanStale || visiblePausedReason) && (
                  <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-warn" />
                )}
                <ChevronUp aria-hidden="true" className="h-3 w-3 shrink-0 opacity-70" />
              </>
            }
          >
            {() => (
              <div className="flex flex-col gap-2">
                <h2 className="px-2 pt-1 text-xs font-bold uppercase tracking-wider text-ink-muted">Activity</h2>{' '}
                {networkStatus && (
                  <div
                    data-testid="network-status-indicator"
                    title={networkStatus.reason || undefined}
                    className={`flex flex-col gap-0.5 ${netContainerClass}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2 text-xs font-medium">
                        <NetIcon aria-hidden="true" className={`h-3.5 w-3.5 shrink-0 ${netIconClass}`} />
                        <span id={netLabelId} className="truncate">
                          {netLabel}
                        </span>
                      </div>
                      {onRecheckNetwork && (
                        <button
                          type="button"
                          onClick={onRecheckNetwork}
                          disabled={checkingNetwork}
                          aria-label="Recheck network connectivity"
                          aria-describedby={netSubtitle ? `${netLabelId} ${netDetailId}` : netLabelId}
                          title="Recheck network connectivity"
                          className={`inline-flex min-h-6 min-w-6 shrink-0 cursor-pointer items-center justify-center rounded p-1 opacity-80 transition hover:opacity-100 disabled:cursor-not-allowed disabled:opacity-40 ${HIT_AREA_32_CLASS}`}
                        >
                          <RefreshCw
                            aria-hidden="true"
                            className={`h-3.5 w-3.5 ${checkingNetwork ? 'motion-safe:animate-spin' : ''}`}
                          />
                        </button>
                      )}
                    </div>
                    {netSubtitle && (
                      <div id={netDetailId} className="pl-5 text-2xs leading-snug" data-testid="network-status-detail">
                        {netSubtitle}
                      </div>
                    )}
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 px-2 text-xs text-ink-muted">
                  <span>Last sync: {lastSync ?? 'not yet'}</span>
                  {fullScanAgeHours !== null && !isFullScanStale && (
                    <span className="text-2xs leading-snug text-ink-muted" data-testid="last-full-scan-indicator">
                      Full scan: {fullScanAgeHours < 1 ? 'just now' : `${Math.round(fullScanAgeHours)}h ago`}
                    </span>
                  )}
                </div>
                {scanning && scanStatus.activePortals && scanStatus.activePortals.length > 1 && (
                  <div
                    data-testid="active-workers"
                    className="truncate px-2 text-2xs text-ink-muted"
                    title={scanStatus.activePortals.join(', ')}
                  >
                    Workers ({scanStatus.activePortals.length}): {scanStatus.activePortals.join(', ')}
                  </div>
                )}
                {fullScanAgeHours !== null && isFullScanStale && (
                  <div
                    className="px-2 text-2xs font-semibold leading-snug text-danger"
                    data-testid="last-full-scan-indicator"
                  >
                    <TriangleAlert aria-hidden="true" className="mr-1 inline h-3 w-3 align-[-2px]" />
                    Last full scan: {Math.round(fullScanAgeHours)}h ago
                  </div>
                )}
                {(() => {
                  const dq = scanStatus.docQueue;
                  const hasLiveDocQueue =
                    !scanning && Boolean(dq && (dq.isFetching || dq.totalPending > 0 || (dq.processing ?? 0) > 0));
                  const docQueueDrained = !scanning && Boolean(dq) && !hasLiveDocQueue;
                  const deferredLines = [
                    (scanStatus.documentsDeferred ?? 0) > 0 &&
                      !hasLiveDocQueue &&
                      !docQueueDrained &&
                      `${scanStatus.documentsDeferred} document(s) moved to background`,
                    (scanStatus.visionDeferred ?? 0) > 0 &&
                      `${scanStatus.visionDeferred} scanned notice(s) waiting for Vision`,
                    (scanStatus.heldForScope ?? 0) > 0 &&
                      !hasLiveDocQueue &&
                      !docQueueDrained &&
                      `${scanStatus.heldForScope} listing(s) held for document scope`
                  ].filter(Boolean);
                  return deferredLines.length > 0 ? (
                    <div className="px-2 text-2xs leading-snug text-ink-muted" data-testid="scan-deferred">
                      {deferredLines.join(' · ')}
                    </div>
                  ) : null;
                })()}
                {!scanning &&
                  scanStatus.docQueue &&
                  (scanStatus.docQueue.isFetching ||
                    scanStatus.docQueue.totalPending > 0 ||
                    (scanStatus.docQueue.processing ?? 0) > 0) &&
                  (() => {
                    const dq = scanStatus.docQueue!;
                    const processingFiles = dq.processing ?? 0;
                    const processingTenders = dq.processingTenders ?? 0;
                    const isActivelyProcessing = dq.isFetching || processingFiles > 0;
                    const headline =
                      isActivelyProcessing && dq.readyPending > 0
                        ? `Downloading Inbox docs (${dq.readyPending} left)`
                        : isActivelyProcessing && dq.awaitingScopePending > 0
                          ? `Checking unmatched listings (${dq.awaitingScopePending} left)`
                          : isActivelyProcessing
                            ? 'Processing tender documents…'
                            : dq.readyPending > 0
                              ? `Inbox docs queued (${dq.readyPending})`
                              : `Scope check queued (${dq.awaitingScopePending} files)`;

                    return (
                      <div
                        className="flex flex-col gap-1 rounded-lg border border-line bg-surface-2 px-2.5 py-2 text-2xs leading-snug text-ink-muted forced-colors:border"
                        data-testid="doc-queue-indicator"
                      >
                        <div className="flex items-center gap-1.5 font-medium text-ink">
                          {isActivelyProcessing && (
                            <>
                              <RefreshCw
                                aria-hidden="true"
                                className="h-3 w-3 shrink-0 motion-safe:animate-spin text-accent"
                              />
                              <progress
                                className="sr-only"
                                aria-label={
                                  dq.readyPending > 0
                                    ? 'Downloading Inbox documents'
                                    : dq.awaitingScopePending > 0
                                      ? 'Checking unmatched listings'
                                      : 'Processing tender documents'
                                }
                              />
                            </>
                          )}
                          <span>{headline}</span>
                        </div>
                        {(processingFiles > 0 || dq.readyPending > 0 || dq.awaitingScopePending > 0) && (
                          <div className="flex flex-col gap-0.5 pl-0.5 text-2xs text-ink-muted">
                            {processingFiles > 0 && (
                              <div className="font-medium text-accent">
                                Active now: {processingTenders || 1}{' '}
                                {(processingTenders || 1) === 1 ? 'tender' : 'tenders'} · {processingFiles}{' '}
                                {processingFiles === 1 ? 'file' : 'files'}
                              </div>
                            )}
                            {dq.readyPending > 0 && (
                              <div>
                                Inbox queue: {dq.readyPending} {dq.readyPending === 1 ? 'file' : 'files'}
                                {dq.readyTenders
                                  ? ` · ${dq.readyTenders} ${dq.readyTenders === 1 ? 'tender' : 'tenders'}`
                                  : ''}
                              </div>
                            )}
                            {dq.awaitingScopePending > 0 && (
                              <div>
                                Scope queue: {dq.awaitingScopePending}{' '}
                                {dq.awaitingScopePending === 1 ? 'file' : 'files'}
                                {dq.awaitingScopeTenders
                                  ? ` · ${dq.awaitingScopeTenders} ${dq.awaitingScopeTenders === 1 ? 'listing' : 'listings'}`
                                  : ''}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })()}
                {visiblePausedReason && (
                  <div data-testid="scan-paused-reason" className="px-2 text-2xs leading-snug text-warn">
                    {visiblePausedReason}
                  </div>
                )}
              </div>
            )}
          </Flyout>{' '}
          <div className="flex items-center gap-1.5">
            <Button
              onClick={onRunScan}
              disabled={scanning || isOffline}
              aria-describedby={isOffline && netSubtitle ? netDetailId : undefined}
              title={
                isOffline
                  ? 'Scan paused while offline'
                  : isDegraded
                    ? 'Quick scan (serial mode on slow network)'
                    : 'Run quick scan'
              }
              className="flex-1"
            >
              <RefreshCw aria-hidden="true" className={`h-4 w-4 ${scanning ? 'motion-safe:animate-spin' : ''}`} />
              {scanning ? 'Scanning…' : 'Scan now'}
            </Button>
            {onRunDeepScan && (
              <Button
                variant="ghost"
                size="sm"
                onClick={onRunDeepScan}
                disabled={scanning || deepPaused}
                aria-label="Run deep multi-page scan"
                aria-describedby={deepPaused && netSubtitle ? netDetailId : undefined}
                title={
                  deepPaused
                    ? 'Deep scan held until network connection is healthy'
                    : 'Deep scan (scans deeper archive pages per portal)'
                }
                className="shrink-0"
              >
                Deep
              </Button>
            )}
          </div>
          <ThemeSwitch value={themePref} onChange={onThemePref} />
        </div>
      </aside>

      {/* The window never scrolls: this column does. Inbox fits its list/detail panes inside it at lg+. */}
      <main
        id="main-content"
        tabIndex={-1}
        data-testid="main-column"
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto focus:outline-none"
      >
        {children}
      </main>
    </div>
  );
}
