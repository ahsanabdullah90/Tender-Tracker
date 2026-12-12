import React from 'react';
import {
  Activity,
  BellRing,
  Inbox,
  Kanban,
  LayoutDashboard,
  Building2,
  Globe,
  SlidersHorizontal,
  Settings
} from 'lucide-react';

export type Section =
  'today' | 'alerts' | 'inbox' | 'pipeline' | 'vault' | 'portals' | 'keywords' | 'tasks' | 'settings';

export interface NavBadgeCounts {
  alertsCount?: number;
  inboxCount?: number;
  pipelineCount?: number;
  vaultWarningCount?: number;
  portalsCount?: number;
  portalsIssueCount?: number;
  keywordsCount?: number;
  tasksActiveCount?: number;
  tasksFailedCount?: number;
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
      { id: 'alerts', label: 'Alerts', icon: BellRing },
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
    items: [
      { id: 'tasks', label: 'Background tasks', icon: Activity },
      { id: 'settings', label: 'Settings & data', icon: Settings }
    ]
  }
];

function renderNavBadge(id: Section, counts: NavBadgeCounts): React.ReactNode {
  const {
    alertsCount,
    inboxCount,
    pipelineCount,
    vaultWarningCount,
    portalsCount,
    portalsIssueCount,
    keywordsCount,
    tasksActiveCount,
    tasksFailedCount
  } = counts;
  if (id === 'alerts' && (alertsCount ?? 0) > 0) {
    return (
      <span
        data-testid="alerts-badge"
        title={` change(s) waiting for you`}
        className="rounded-full bg-warn-soft px-1.5 py-0.5 font-mono text-2xs font-semibold text-warn"
      >
        {alertsCount}
      </span>
    );
  }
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
  if (id === 'tasks') {
    if ((tasksFailedCount ?? 0) > 0) {
      return (
        <span
          data-testid="tasks-failed-badge"
          title={`${tasksFailedCount} failed background job(s)`}
          className="rounded-full bg-warn-soft px-1.5 py-0.5 font-mono text-2xs font-semibold text-warn"
        >
          ! {tasksFailedCount}
        </span>
      );
    }
    if ((tasksActiveCount ?? 0) > 0) {
      return (
        <span
          data-testid="tasks-active-badge"
          title={`${tasksActiveCount} background task(s) running`}
          className="rounded-full bg-accent-soft px-1.5 py-0.5 font-mono text-2xs font-semibold text-accent"
        >
          {tasksActiveCount}
        </span>
      );
    }
  }
  return null;
}

interface SidebarNavProps {
  section: Section;
  onNavigate: (section: Section) => void;
  counts: NavBadgeCounts;
}

/** The sidebar's grouped "Main" navigation with per-section count/warning badges. */
export function SidebarNav({ section, onNavigate, counts }: SidebarNavProps) {
  return (
    <nav aria-label="Main" className="flex-1 min-h-0 overflow-y-auto -mx-1 px-1 space-y-4">
      {navGroups.map(group => (
        <div key={group.heading}>
          <div className="px-3 pb-1 text-2xs font-bold uppercase tracking-wider text-ink-muted">{group.heading}</div>
          <div className="flex flex-col gap-0.5">
            {group.items.map(({ id, label, icon: Icon }) => {
              const on = section === id;
              const badge = renderNavBadge(id, counts);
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
  );
}
