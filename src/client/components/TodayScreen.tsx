import { describeAlertChange } from '../../shared/alerts';
import { useAlertsNav } from './alerts/AlertsContext';
import React from 'react';
import { AlertOctagon, CalendarClock, ExternalLink, Globe, ShieldAlert, Sparkles, TriangleAlert } from 'lucide-react';
import type { CorrigendumLog, KpiStats, PortalHealth, Tender } from '../../shared/types';
import { Button, Chip, DeadlineChip, LoadingRegion, Panel, Skeleton, type LoadState } from '../ui';
import { LoadErrorPanel, StatTile } from '../ui/panels';
import { useTick } from '../utils/hooks';
import { SOON_LABEL, WEEK_LABEL } from '../utils/deadlineWindows';
import { isPortalWorking, pipelineStatusLabel } from '../utils/format';
import { PortalWatchLine } from './today/PortalWatchLine';
import { FitCheckCard } from './today/FitCheckCard';
import { AiSpendNotice } from './today/AiSpendNotice';
import { UpcomingMilestonesCard } from './today/UpcomingMilestonesCard';
import { DatesToCheckCard } from './today/DatesToCheckCard';
import { VaultExpiryWarningsCard } from './today/VaultExpiryWarningsCard';
import {
  closingWithinDays,
  describeVaultWarning,
  newMatchesSince,
  portalsCardEmptyText,
  portalsNeedingAttention,
  type VaultWarning
} from './today/todayData';

export interface TodayScreenProps {
  stats: KpiStats;
  /** Every tender (no status filter), loaded by App for this page. */
  tenders: Tender[];
  loadState?: LoadState;
  loadError?: string | null;
  onRetry?: () => void;
  corrigenda: CorrigendumLog[];
  portals: PortalHealth[];
  vaultWarnings: VaultWarning[];
  vaultWarningCount: number;
  onOpenTender: (tenderId: string) => void;
  onLaunchHitl: (portalId: string) => void;
  onOpenPortals: () => void;
  onOpenInbox: () => void;
  onOpenVault: () => void;
  /** Header-right controls supplied by App (notification bell). */
  headerActions?: React.ReactNode;
}

const LIST_LIMIT = 8;

function TodayCard({
  title,
  icon,
  count,
  action,
  testId,
  children
}: {
  title: string;
  icon: React.ReactNode;
  count?: number;
  action?: React.ReactNode;
  testId: string;
  children: React.ReactNode;
}) {
  return (
    <Panel testId={testId} className="flex min-w-0 flex-col">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
          <h2 className="flex min-w-0 items-center gap-2 text-sm font-bold">
            <span aria-hidden="true" className="shrink-0 text-ink-muted">
              {icon}
            </span>
            <span className="truncate">{title}</span>
            {count !== undefined && <span className="font-mono text-xs font-semibold text-ink-muted">{count}</span>}
          </h2>
          {action}
        </div>
        <div className="flex-1">{children}</div>
      </div>
    </Panel>
  );
}

function CardEmpty({ children }: { children: React.ReactNode }) {
  return <p className="px-4 py-6 text-center text-ink-muted">{children}</p>;
}

function TenderLine({ tender, onOpen }: { tender: Tender; onOpen: () => void }) {
  const inPipeline = tender.pipeline_status !== 'New Opportunity' && tender.pipeline_status !== 'Watching';
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full cursor-pointer items-center justify-between gap-3 border-b border-line px-4 py-2.5 text-left last:border-b-0 hover:bg-surface-2"
      >
        <span className="min-w-0">
          <span className="line-clamp-2 text-sm font-semibold">{tender.title}</span>
          <span className="block truncate text-body-sm text-ink-muted">
            {tender.organization} · {tender.portal_name}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          {inPipeline && <Chip tone="accent">{pipelineStatusLabel(tender.pipeline_status)}</Chip>}
          {tender.pipeline_status === 'Watching' && <Chip tone="warn">Watching</Chip>}
          <DeadlineChip closingDate={tender.closing_date} />
        </span>
      </button>
    </li>
  );
}

function MoreLine({ hidden, label, onClick }: { hidden: number; label: string; onClick: () => void }) {
  if (hidden <= 0) return null;
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full cursor-pointer border-t border-line px-4 py-2 text-left text-xs font-semibold text-accent hover:bg-accent-soft"
    >
      +{hidden} more · {label}
    </button>
  );
}

/**
 * The closing list mixes Inbox and Pipeline tenders, so no other screen shows exactly these:
 * "more" expands the list here instead of sending the operator somewhere that hides some of them.
 */
function ClosingList({ closing, onOpen }: { closing: Tender[]; onOpen: (id: string) => void }) {
  const [showAll, setShowAll] = React.useState(false);
  const shown = showAll ? closing : closing.slice(0, LIST_LIMIT);
  return (
    <>
      <ul>
        {shown.map(t => (
          <TenderLine key={t.id} tender={t} onOpen={() => onOpen(t.id)} />
        ))}
      </ul>
      <MoreLine hidden={closing.length - shown.length} label="show all" onClick={() => setShowAll(true)} />
    </>
  );
}

function TodaySkeleton() {
  return (
    <LoadingRegion label="Loading today's summary…" className="grid gap-4 xl:grid-cols-2">
      {[0, 1, 2, 3].map(i => (
        <Panel key={i} className="space-y-3 p-4">
          <Skeleton className="h-4 w-1/3" />
          <Skeleton className="h-4 w-4/5" />
          <Skeleton className="h-4 w-2/3" />
        </Panel>
      ))}
    </LoadingRegion>
  );
}

/** Start page: what needs attention today, gathered from data the app already loads. */
export function TodayScreen(props: TodayScreenProps) {
  const { stats, tenders, corrigenda, portals } = props;
  const { openAlerts } = useAlertsNav();
  const loadState: LoadState = props.loadState ?? 'loaded';
  const now = useTick(60_000);

  const closing = closingWithinDays(tenders, 7, now);
  const fresh = newMatchesSince(tenders, 24, now);
  const { hitl, offline } = portalsNeedingAttention(portals);
  const portalIssues = hitl.length + offline.length;
  // Never-checked portals are not "online" (UI-3); fall back to the server count until portals load.
  const workingPortals = portals.length ? portals.filter(isPortalWorking).length : stats.onlinePortals;
  const vaultCount = Math.max(props.vaultWarnings.length, props.vaultWarningCount);

  const dateLabel = new Date(now).toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'Asia/Karachi'
  });

  return (
    <div className="flex flex-1 flex-col gap-5 p-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-bold">Today</h1>
        <span className="text-sm text-ink-muted">{dateLabel}</span>
        {props.headerActions && <div className="ml-auto flex items-center gap-2">{props.headerActions}</div>}
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5" aria-label="Key figures" role="group">
        <StatTile label="Total monitored" value={stats.totalTracked} />
        <StatTile
          label={`Closing ${SOON_LABEL}`}
          value={stats.closingSoon}
          tone={stats.closingSoon > 0 ? 'warn' : undefined}
        />
        <StatTile label="In pipeline" value={stats.inPipeline} />
        <StatTile
          label="Changes waiting in Alerts"
          value={stats.unackCorrigenda}
          tone={stats.unackCorrigenda > 0 ? 'warn' : undefined}
          onClick={stats.unackCorrigenda > 0 ? () => openAlerts() : undefined}
        />
        <StatTile
          label="Portals online"
          value={`${workingPortals}/${portals.length || stats.totalPortals}`}
          onClick={props.onOpenPortals}
        />
      </div>

      {stats.filteredOut && (
        <p className="text-sm text-ink-muted" data-testid="filtered-today">
          Filtered out today: {stats.filteredOut.today ?? 0}
          {stats.fitCheck?.review ? `. In Review: ${stats.fitCheck.review}` : ''}
        </p>
      )}

      <AiSpendNotice aiSpend={stats.aiSpend} />
      <PortalWatchLine portals={portals} onOpenPortals={props.onOpenPortals} />
      <FitCheckCard now={now} refreshKey={`:${stats.inPipeline}:${stats.fitCheck?.review ?? 0}`} />

      {loadState === 'loading' || loadState === 'idle' ? (
        <TodaySkeleton />
      ) : loadState === 'error' ? (
        <LoadErrorPanel title="Couldn't load today's tenders" message={props.loadError} onRetry={props.onRetry} />
      ) : (
        <div className="grid items-start gap-4 xl:grid-cols-3">
          <div className="flex min-w-0 flex-col gap-4 xl:col-span-2">
            <TodayCard
              testId="today-closing"
              title={`Closing ${WEEK_LABEL}`}
              icon={<CalendarClock className="h-4 w-4" />}
              count={closing.length}
            >
              {closing.length === 0 ? (
                <CardEmpty>Nothing you are following closes {WEEK_LABEL}.</CardEmpty>
              ) : (
                <ClosingList closing={closing} onOpen={props.onOpenTender} />
              )}
            </TodayCard>

            <DatesToCheckCard onOpenTender={props.onOpenTender} />

            <UpcomingMilestonesCard onOpenTender={props.onOpenTender} />

            <TodayCard
              testId="today-new-matches"
              title="New matches (last 24 hours)"
              icon={<Sparkles className="h-4 w-4" />}
              count={fresh.length}
            >
              {fresh.length === 0 ? (
                <CardEmpty>No new matching tenders in the last 24 hours.</CardEmpty>
              ) : (
                <>
                  <ul>
                    {fresh.slice(0, LIST_LIMIT).map(t => (
                      <TenderLine key={t.id} tender={t} onOpen={() => props.onOpenTender(t.id)} />
                    ))}
                  </ul>
                  <MoreLine hidden={fresh.length - LIST_LIMIT} label="open the Inbox" onClick={props.onOpenInbox} />
                </>
              )}
            </TodayCard>
          </div>

          <div className="flex min-w-0 flex-col gap-4">
            <TodayCard
              testId="today-amendments"
              title="Changes waiting in Alerts"
              icon={<TriangleAlert className="h-4 w-4" />}
              count={corrigenda.length}
            >
              {corrigenda.length === 0 ? (
                <CardEmpty>No corrigenda or addenda waiting.</CardEmpty>
              ) : (
                <>
                  <ul>
                    {corrigenda.slice(0, LIST_LIMIT).map(c => (
                      <li
                        key={c.id}
                        className="flex items-center justify-between gap-3 border-b border-line px-4 py-2.5 last:border-b-0"
                      >
                        <span className="min-w-0">
                          <button
                            type="button"
                            onClick={() => props.onOpenTender(c.tender_id)}
                            className="block max-w-full cursor-pointer truncate text-left text-sm font-semibold hover:underline"
                          >
                            {c.tender_title || 'Untitled tender'}
                          </button>
                          <span className="block truncate text-body-sm text-ink-muted">
                            {describeAlertChange(c.change_type)}
                            {c.previous_value && c.new_value ? ` · ${c.previous_value} → ${c.new_value}` : ''}
                          </span>
                        </span>
                        <Button size="sm" onClick={() => openAlerts(c.tender_id)}>
                          Open
                        </Button>
                      </li>
                    ))}
                  </ul>
                  <MoreLine hidden={corrigenda.length - LIST_LIMIT} label="open Alerts" onClick={() => openAlerts()} />
                </>
              )}
            </TodayCard>

            <TodayCard
              testId="today-portals"
              title="Portals needing attention"
              icon={<Globe className="h-4 w-4" />}
              count={portalIssues}
              action={
                <Button variant="link" size="inline" onClick={props.onOpenPortals} className="shrink-0 text-xs">
                  Open Portals →
                </Button>
              }
            >
              {portalIssues === 0 ? (
                <CardEmpty>{portalsCardEmptyText(portals)}</CardEmpty>
              ) : (
                <ul>
                  {hitl.map(p => (
                    <li
                      key={p.portal_id}
                      className="flex items-center justify-between gap-3 border-b border-line px-4 py-2.5 last:border-b-0"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <AlertOctagon aria-hidden="true" className="h-4 w-4 shrink-0 text-danger" />
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-semibold">{p.portal_name}</span>
                          <span className="block text-body-sm text-danger">Needs human verification</span>
                        </span>
                      </span>
                      <Button size="sm" onClick={() => props.onLaunchHitl(p.portal_id)}>
                        <ExternalLink className="h-3.5 w-3.5" />
                        Launch browser
                      </Button>
                    </li>
                  ))}
                  {offline.map(p => (
                    <li
                      key={p.portal_id}
                      className="flex items-center gap-2 border-b border-line px-4 py-2.5 last:border-b-0"
                    >
                      <TriangleAlert aria-hidden="true" className="h-4 w-4 shrink-0 text-warn" />
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-semibold">{p.portal_name}</span>
                        <span className="block truncate text-body-sm text-ink-muted">
                          Not responding{p.last_error_message ? ` · ${p.last_error_message}` : ''}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </TodayCard>

            <VaultExpiryWarningsCard onOpenVault={props.onOpenVault} refreshKey={vaultCount} />

            <TodayCard
              testId="today-vault"
              title="Firm Vault certificates"
              icon={<ShieldAlert className="h-4 w-4" />}
              count={vaultCount}
              action={
                <Button variant="link" size="inline" onClick={props.onOpenVault} className="shrink-0 text-xs">
                  Open Firm Vault →
                </Button>
              }
            >
              {vaultCount === 0 ? (
                <CardEmpty>No certificates expired or expiring within 30 days.</CardEmpty>
              ) : props.vaultWarnings.length === 0 ? (
                <CardEmpty>{vaultCount} certificate(s) expired or expiring within 30 days.</CardEmpty>
              ) : (
                <ul>
                  {props.vaultWarnings.slice(0, LIST_LIMIT).map(w => (
                    <li
                      key={w.id}
                      className="flex items-center justify-between gap-3 border-b border-line px-4 py-2.5 last:border-b-0"
                    >
                      <span className="min-w-0 truncate text-sm font-semibold">{w.title}</span>
                      <Chip tone={w.is_expired ? 'danger' : 'warn'}>{describeVaultWarning(w)}</Chip>
                    </li>
                  ))}
                </ul>
              )}
            </TodayCard>
          </div>
        </div>
      )}
    </div>
  );
}
