/** Today "Portal watch" line: only the portals whose health needs attention; hidden when none do. */
import { Fragment } from 'react';
import { Activity } from 'lucide-react';
import type { PortalHealth } from '../../../shared/types';
import { needsAttention, type PortalActivity } from '../../../shared/portalHealth';
import { usePortalActivity } from '../../utils/usePortalActivity';

/** Portals needing attention, worst first (Blocked before the warnings), then by name. */
export function portalWatchItems(activity: readonly PortalActivity[] | null): PortalActivity[] {
  return (activity ?? [])
    .filter(a => needsAttention(a.health.state))
    .sort(
      (a, b) =>
        (a.health.tone === 'danger' ? 0 : 1) - (b.health.tone === 'danger' ? 0 : 1) ||
        a.portal_name.localeCompare(b.portal_name)
    );
}

export function PortalWatchLine({ portals, onOpenPortals }: { portals: PortalHealth[]; onOpenPortals: () => void }) {
  const activity = usePortalActivity(true, portals.map(p => `${p.portal_id}:${p.last_scan_at ?? ''}`).join('|'));
  const items = portalWatchItems(activity);
  if (items.length === 0) return null;
  return (
    <p data-testid="portal-watch" className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm">
      <Activity aria-hidden="true" className="h-4 w-4 text-warn" />
      <span className="font-semibold">Portal watch: </span>
      {items.map((a, i) => (
        <Fragment key={a.portal_id}>
          {i > 0 && (
            <span aria-hidden="true" className="text-ink-muted">
              {' · '}
            </span>
          )}
          <button
            type="button"
            onClick={onOpenPortals}
            title="Open Portals"
            className={`cursor-pointer rounded hover:underline ${a.health.tone === 'danger' ? 'text-danger' : 'text-warn'}`}
          >
            {a.portal_name} – {a.health.line}
          </button>
        </Fragment>
      ))}
    </p>
  );
}
