import React from 'react';
import {
  Activity,
  BellRing,
  Inbox,
  FileText,
  Kanban,
  LayoutDashboard,
  Building2,
  HeartPulse,
  Globe,
  SlidersHorizontal,
  Settings
} from 'lucide-react';

export type Section =
  | 'today'
  | 'alerts'
  | 'inbox'
  | 'pipeline'
  | 'studio'
  | 'vault'
  | 'portals'
  | 'keywords'
  | 'health'
  | 'tasks'
  | 'settings';

/** Only counts the operator can act on get a badge; totals (groups, portals, bids) are left out. */
interface NavBadgeCounts {
  alertsCount?: number;
  /** Unread Inbox tenders. */
  inboxCount?: number;
  vaultWarningCount?: number;
  portalsIssueCount?: number;
  tasksActiveCount?: number;
  tasksFailedCount?: number;
}

interface NavGroup {
  heading: string;
  items: { id: Section; label: string; icon: typeof Inbox }[];
}

const navGroups: NavGroup[] = [
  {
    heading: 'Work',
    items: [
      { id: 'today', label: 'Today', icon: LayoutDashboard },
      { id: 'alerts', label: 'Alerts', icon: BellRing },
      { id: 'inbox', label: 'Inbox', icon: Inbox },
      { id: 'pipeline', label: 'Pipeline', icon: Kanban },
      { id: 'studio', label: 'Proposal Studio', icon: FileText },
      { id: 'vault', label: 'Firm Vault', icon: Building2 }
    ]
  },
  {
    heading: 'Sources',
    items: [
      { id: 'portals', label: 'Portals', icon: Globe },
      { id: 'keywords', label: 'Keywords', icon: SlidersHorizontal }
    ]
  },
  {
    heading: 'Settings',
    items: [
      { id: 'health', label: 'Health', icon: HeartPulse },
      { id: 'tasks', label: 'Background tasks', icon: Activity },
      { id: 'settings', label: 'Settings & data', icon: Settings }
    ]
  }
];

/** A count badge whose meaning screen readers hear too ("17 unread", "1 needs attention"). */
function NavBadge({
  count,
  meaning,
  tone,
  testId
}: {
  count: number;
  meaning: string;
  tone: 'muted' | 'warn' | 'accent';
  testId?: string;
}) {
  const toneClass =
    tone === 'warn'
      ? 'bg-warn-soft text-warn'
      : tone === 'accent'
        ? 'bg-accent-soft text-accent'
        : 'bg-surface-2 text-ink-muted';
  return (
    <span
      data-testid={testId}
      title={`${count} ${meaning}`}
      className={`rounded-full px-1.5 py-0.5 font-mono text-2xs font-semibold ${toneClass}`}
    >
      {count}
      <span className="sr-only"> {meaning}</span>
    </span>
  );
}

function renderNavBadge(id: Section, counts: NavBadgeCounts): React.ReactNode {
  const n = (v: number | undefined) => v ?? 0;
  if (id === 'alerts' && n(counts.alertsCount) > 0)
    return <NavBadge testId="alerts-badge" count={n(counts.alertsCount)} meaning="waiting" tone="warn" />;
  if (id === 'inbox' && n(counts.inboxCount) > 0)
    return <NavBadge count={n(counts.inboxCount)} meaning="unread" tone="muted" />;
  if (id === 'vault' && n(counts.vaultWarningCount) > 0)
    return (
      <NavBadge
        testId="vault-warning-badge"
        count={n(counts.vaultWarningCount)}
        meaning="certificates expired or expiring"
        tone="warn"
      />
    );
  if (id === 'portals' && n(counts.portalsIssueCount) > 0)
    return (
      <NavBadge testId="portals-issue-badge" count={n(counts.portalsIssueCount)} meaning="need attention" tone="warn" />
    );
  if (id === 'tasks') {
    if (n(counts.tasksFailedCount) > 0)
      return <NavBadge testId="tasks-failed-badge" count={n(counts.tasksFailedCount)} meaning="failed" tone="warn" />;
    if (n(counts.tasksActiveCount) > 0)
      return (
        <NavBadge testId="tasks-active-badge" count={n(counts.tasksActiveCount)} meaning="running" tone="accent" />
      );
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
          <div className="px-3 pb-1 text-xs font-semibold text-ink-muted">{group.heading}</div>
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
