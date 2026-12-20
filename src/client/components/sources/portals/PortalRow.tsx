/** One portal list row: name, address, last check, error notice, status chip and row actions. */
import { ExternalLink, Pencil, Trash2, TriangleAlert } from 'lucide-react';
import type { PortalHealth } from '../../../../shared/types';
import { isSafeHttpUrl } from '../../../../shared/documentUtils';
import { Button, Chip } from '../../../ui';
import { formatRelativeAge } from '../../../utils/format';
import { friendlyPortalError, portalErrorDetail } from '../../../utils/portalErrors';
import type { PortalActivity } from '../../../../shared/portalHealth';
import { portalState } from './portalHelpers';
import { PortalActivityLine, PortalHealthChip } from './PortalActivityLine';
import { PortalRunStrip } from './PortalRunStrip';
import { SupportDeskNotice } from './SupportDeskNotice';
import type { SupportDeskResponse } from '../../../../shared/supportDesk';

export interface PortalRowProps {
  portal: PortalHealth;
  /** Activity numbers and health from GET /api/portals/activity, once loaded. */
  activity?: PortalActivity;
  verifying: boolean;
  onLaunchHitl: (portalId: string) => void;
  onVerifyHitl: (portalId: string) => void;
  onScan: (portalId: string) => void;
  /** Document problems the app cannot fix, for the Contact the Support Desk notice (DR-6). */
  supportDesk?: SupportDeskResponse | null;
  /** "Retry all missing" (DR-4): shown when the portal has failed or retrying documents. */
  onRetryMissing?: (portalId: string, portalName: string) => void;
  retryingMissing?: boolean;
  onEdit: (portal: PortalHealth) => void;
  onDelete: (portal: PortalHealth) => void;
}

export function PortalRow({
  portal: p,
  activity,
  verifying,
  onLaunchHitl,
  onVerifyHitl,
  onScan,
  supportDesk,
  onRetryMissing,
  retryingMissing = false,
  onEdit,
  onDelete
}: PortalRowProps) {
  const state = portalState(p);
  const website = p.tenders_url || p.base_url;
  const isAutoHealed = Boolean(p.verified_status && p.verified_status.startsWith('Auto-healed'));
  const errorText = friendlyPortalError(p.last_error_code, p.last_error_message);
  return (
    <li className="flex items-center justify-between gap-4 border-b border-line px-5 py-3.5 last:border-b-0">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate font-semibold">{p.portal_name}</span>
          {isAutoHealed && <Chip tone="accent">Auto-healed</Chip>}
          {p.consecutive_zero_yields > 0 && p.status === 'online' && <Chip tone="warn">0 tenders — check URL</Chip>}
          {state === 'working' && <PortalHealthChip activity={activity} />}
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-body-sm">
          {isSafeHttpUrl(website) ? (
            <a
              href={website}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-mono text-caption text-accent hover:underline"
              onClick={e => e.stopPropagation()}
            >
              <span className="truncate max-w-[280px] sm:max-w-[420px]">{website}</span>
              <ExternalLink className="h-3 w-3 shrink-0 opacity-70" />
            </a>
          ) : website ? (
            <span className="inline-flex items-center gap-1 font-mono text-caption text-ink-muted">
              <span className="truncate max-w-[280px] sm:max-w-[420px]">{website}</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 font-mono text-caption font-medium text-danger">
              <TriangleAlert aria-hidden="true" className="h-3 w-3" />
              Missing website address
            </span>
          )}
          <span className="text-ink-muted">
            · {formatRelativeAge(p.last_scan_at, { prefix: 'Checked', empty: 'Never checked' })}
            {p.last_items_found > 0 ? ` · ${p.last_items_found} matched` : ''}
          </span>
        </div>
        {errorText && (
          <div
            data-testid="portal-error"
            title={portalErrorDetail(p.last_error_code, p.last_error_message) || undefined}
            className={`mt-1 flex items-center gap-1.5 text-caption ${state === 'working' ? 'text-warn' : 'text-danger'}`}
          >
            <span className="font-semibold">{state === 'working' ? 'Notice:' : 'Problem:'}</span>
            <span className="truncate max-w-[500px]">{errorText}</span>
            {p.last_error_code && <span className="sr-only">(error code {p.last_error_code})</span>}
          </div>
        )}
        <PortalActivityLine activity={activity} />
        {supportDesk && <SupportDeskNotice desk={supportDesk} portalId={p.portal_id} />}
        {p.last_scan_at && <PortalRunStrip portalId={p.portal_id} portalName={p.portal_name} />}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {p.status === 'scanning' ? (
          <Chip tone="accent">Scanning…</Chip>
        ) : (
          <>
            {state === 'working' && <Chip tone="ok">Working</Chip>}
            {state === 'verify' && <Chip tone="warn">Needs verification</Chip>}
            {state === 'offline' && <Chip tone="danger">Offline</Chip>}
            {state === 'unchecked' && <Chip tone="neutral">Not checked yet</Chip>}
          </>
        )}

        {state === 'verify' && !verifying && (
          <Button size="sm" variant="primary" onClick={() => onLaunchHitl(p.portal_id)}>
            Verify now
          </Button>
        )}
        {state === 'verify' && verifying && (
          <Button size="sm" variant="primary" onClick={() => onVerifyHitl(p.portal_id)}>
            I've finished
          </Button>
        )}
        {state === 'offline' && (
          <Button size="sm" onClick={() => onScan(p.portal_id)}>
            Retry
          </Button>
        )}
        {onRetryMissing && activity && activity.failedDocuments + activity.retryingDocuments > 0 && (
          <Button
            size="sm"
            disabled={retryingMissing}
            aria-label={`Retry all missing documents for ${p.portal_name}`}
            onClick={() => onRetryMissing(p.portal_id, p.portal_name)}
          >
            {retryingMissing
              ? 'Retrying…'
              : `Retry all missing (${activity.failedDocuments + activity.retryingDocuments})`}
          </Button>
        )}
        {(state === 'working' || state === 'unchecked') && p.status !== 'scanning' && (
          <Button size="sm" variant="ghost" onClick={() => onScan(p.portal_id)}>
            Scan
          </Button>
        )}
        <Button size="sm" variant="ghost" aria-label={`Edit ${p.portal_name}`} onClick={() => onEdit(p)}>
          <Pencil className="h-4 w-4" />
        </Button>
        <Button
          size="sm"
          variant="ghost"
          title={`Delete ${p.portal_name}`}
          aria-label={`Delete ${p.portal_name}`}
          className="text-ink-muted hover:bg-danger-soft hover:text-danger"
          onClick={() => onDelete(p)}
        >
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>
    </li>
  );
}
