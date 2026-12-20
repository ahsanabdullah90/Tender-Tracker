import { useState, type ReactNode } from 'react';
import { AlertOctagon, Bell, BellRing, ExternalLink, TriangleAlert, X } from 'lucide-react';
import type { CorrigendumLog, PortalHealth } from '../../shared/types';
import { describeAlertChange } from '../../shared/alerts';
import { isPortalOffline } from '../utils/format';
import { Button, Flyout, HIT_AREA_32_CLASS } from '../ui';
import { useSupportDesk } from '../utils/useSupportDesk';
import { SupportDeskNotice } from './sources/portals/SupportDeskNotice';
import { SECTION_LABEL_CLASS } from '../ui/panels';

/*
  Notification centre: one bell in each page header for portal problems;
  corrigenda and addenda are decided on the Alerts screen, linked from here. Only portals needing human verification keep a
  banner (HitlBanner), because they block scanning until someone acts.
*/

export function describeAmendment(c: Pick<CorrigendumLog, 'change_type' | 'previous_value' | 'new_value'>): string {
  const kind =
    c.change_type === 'deadline_extension' ? 'Submission deadline extended' : describeAlertChange(c.change_type);
  return c.previous_value && c.new_value ? `${kind} (${c.previous_value} → ${c.new_value})` : kind;
}

interface NotificationCentreProps {
  corrigenda: CorrigendumLog[];
  portals: PortalHealth[];
  onLaunchHitl: (portalId: string) => void;
  onOpenAlerts: () => void;
  onOpenPortals: () => void;
}

function GroupHeading({ children, count }: { children: ReactNode; count: number }) {
  return (
    <h3 className={`flex items-center gap-2 px-2 pb-1 pt-2 ${SECTION_LABEL_CLASS}`}>
      {children}
      <span className="font-mono">{count}</span>
    </h3>
  );
}

export function NotificationCentre({
  corrigenda,
  portals,
  onLaunchHitl,
  onOpenAlerts,
  onOpenPortals
}: NotificationCentreProps) {
  const hitlPortals = portals.filter(p => p.status === 'hitl_required');
  const brokenPortals = portals.filter(p => p.status !== 'hitl_required' && isPortalOffline(p));
  // The bell counts portal problems; corrigenda wait in Alerts, which has its own sidebar badge.
  // Document problems the app cannot fix itself: refreshed whenever a portal's last check time changes.
  const desk = useSupportDesk(true, portals.map(p => p.last_scan_at ?? '').join('|'));
  const supportCount = desk?.problems.length ?? 0;
  const count = hitlPortals.length + brokenPortals.length + supportCount;

  return (
    <Flyout
      label="Notifications"
      panelClassName="w-96 max-w-[calc(100vw-2rem)]"
      triggerLabel={count > 0 ? `Notifications, ${count} need attention` : 'Notifications'}
      triggerTitle="Notifications"
      triggerTestId="notification-bell"
      triggerClassName="relative inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-lg border border-line bg-surface text-ink-muted hover:bg-surface-2 hover:text-ink aria-expanded:bg-surface-2 aria-expanded:text-ink"
      triggerContent={
        <>
          <Bell aria-hidden="true" className="h-4 w-4" />
          {count > 0 && (
            <span
              aria-hidden="true"
              className="absolute -right-1.5 -top-1.5 min-w-5 rounded-full bg-danger px-1 text-center font-mono text-2xs font-bold leading-5 text-danger-ink"
            >
              {count > 99 ? '99+' : count}
            </span>
          )}
        </>
      }
    >
      {close => (
        <div className="max-h-[70vh] overflow-y-auto">
          <div className="flex items-center justify-between px-2 py-1">
            <h2 className="text-sm font-bold">Notifications</h2>
            <span className="text-xs text-ink-muted">{count === 0 ? 'All clear' : `${count} need attention`}</span>
          </div>

          {count === 0 && (
            <p className="px-2 py-6 text-center text-ink-muted">You&apos;re all caught up. Nothing needs attention.</p>
          )}

          {hitlPortals.length > 0 && (
            <section aria-label="Human verification">
              <GroupHeading count={hitlPortals.length}>Human verification</GroupHeading>
              <ul className="space-y-1">
                {hitlPortals.map(p => (
                  <li
                    key={p.portal_id}
                    className="flex items-center justify-between gap-2 rounded-lg bg-danger-soft px-2.5 py-2"
                  >
                    <span className="flex min-w-0 items-center gap-2 text-danger">
                      <AlertOctagon aria-hidden="true" className="h-4 w-4 shrink-0" />
                      <span className="truncate text-body-sm font-semibold">{p.portal_name}</span>
                    </span>
                    <Button size="sm" onClick={() => onLaunchHitl(p.portal_id)} className="shrink-0">
                      <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
                      Launch browser
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {corrigenda.length > 0 && (
            <section aria-label="Alerts">
              <div className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-2">
                <span className="text-body-sm text-warn">
                  {corrigenda.length} corrigend{corrigenda.length === 1 ? 'um' : 'a'} or addend
                  {corrigenda.length === 1 ? 'um' : 'a'} waiting in Alerts
                </span>
                <Button
                  size="sm"
                  onClick={() => {
                    close();
                    onOpenAlerts();
                  }}
                  className="shrink-0"
                >
                  <BellRing aria-hidden="true" className="h-3.5 w-3.5" />
                  Open Alerts
                </Button>
              </div>
            </section>
          )}
          {desk && supportCount > 0 && (
            <section aria-label="Support Desk">
              <GroupHeading count={supportCount}>Support Desk</GroupHeading>
              <SupportDeskNotice desk={desk} />
            </section>
          )}
          {brokenPortals.length > 0 && (
            <section aria-label="Portals not responding">
              <GroupHeading count={brokenPortals.length}>Portals not responding</GroupHeading>
              <div className="rounded-lg px-2.5 py-2">
                <p className="flex items-start gap-2 text-body-sm text-warn">
                  <TriangleAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>
                    {brokenPortals.map(p => p.portal_name).join(', ')}. Routine scans continue on healthy portals.
                  </span>
                </p>
                <Button
                  size="sm"
                  variant="ghost"
                  className="mt-1.5"
                  onClick={() => {
                    close();
                    onOpenPortals();
                  }}
                >
                  Review portals →
                </Button>
              </div>
            </section>
          )}
        </div>
      )}
    </Flyout>
  );
}

const DISMISS_KEY = 'tt_hitl_banner_dismissed';

function readDismissed(): string {
  try {
    return sessionStorage.getItem(DISMISS_KEY) ?? '';
  } catch {
    return '';
  }
}

/**
 * The one permanent banner: portals that need human verification block scanning.
 * Dismissing hides it for this browser session until a different set of portals needs verification.
 */
export function HitlBanner({
  portals,
  onLaunchHitl,
  onVerifyHitl
}: {
  portals: PortalHealth[];
  onLaunchHitl: (portalId: string) => void;
  onVerifyHitl: (portalId: string) => void;
}) {
  const hitlPortals = portals.filter(p => p.status === 'hitl_required');
  const signature = hitlPortals
    .map(p => p.portal_id)
    .sort()
    .join(',');
  const [dismissed, setDismissed] = useState<string>(readDismissed);

  if (hitlPortals.length === 0 || dismissed === signature) return null;

  const dismiss = () => {
    setDismissed(signature);
    try {
      sessionStorage.setItem(DISMISS_KEY, signature);
    } catch {
      /* storage blocked: the banner stays hidden until the page reloads */
    }
  };

  return (
    <div
      role="region"
      aria-label="Human verification needed"
      data-testid="hitl-banner"
      className="shrink-0 border-b border-danger/30 bg-danger-soft px-4 py-2.5 sm:px-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex items-center gap-2 font-medium text-danger">
          <AlertOctagon aria-hidden="true" className="h-4 w-4 shrink-0" />
          <span>
            <strong>Action needed:</strong> Human verification required on{' '}
            {hitlPortals.map(p => p.portal_name).join(', ')}. Scans of{' '}
            {hitlPortals.length === 1 ? 'this portal are' : 'these portals are'} paused until you verify and close the
            browser window. Other portals keep scanning.
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {hitlPortals.map(portal => (
            <span key={portal.portal_id} className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onLaunchHitl(portal.portal_id)}
                title={`Open ${portal.portal_name} in the verification browser`}
                className="flex max-w-72 cursor-pointer items-center gap-1.5 rounded bg-danger px-3 py-1 text-xs font-semibold text-danger-ink shadow-xs"
              >
                <ExternalLink aria-hidden="true" className="h-3 w-3 shrink-0" />
                <span className="truncate">Open {portal.portal_name}</span>
              </button>
              <button
                type="button"
                onClick={() => onVerifyHitl(portal.portal_id)}
                aria-label={`Done verifying ${portal.portal_name}: resume scan`}
                className="cursor-pointer rounded border border-danger/40 px-3 py-1 text-xs font-semibold text-danger hover:bg-danger/10"
              >
                Done, resume scan
              </button>
            </span>
          ))}
          <button
            type="button"
            onClick={dismiss}
            aria-label="Dismiss verification banner for this session"
            title="Dismiss for this session"
            className={`inline-flex min-h-6 min-w-6 cursor-pointer items-center justify-center rounded p-1 text-danger hover:bg-danger/10 ${HIT_AREA_32_CLASS}`}
          >
            <X aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
