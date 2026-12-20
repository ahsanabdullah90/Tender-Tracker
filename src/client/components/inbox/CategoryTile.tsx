import type { PortalHealthTone } from '../../../shared/portalHealth';
import { Button } from '../../ui';
import { LifeBuoy } from 'lucide-react';
import { useSupportReportActions } from '../sources/portals/SupportDeskNotice';
import type { SupportDeskResponse } from '../../../shared/supportDesk';
import { type CategorySummary, categoryBubbleLabel } from './inboxDashboardModel';
import type { InboxGroupBy, PortalTileSummary } from './portalTilesModel';

const DOT_TONE: Record<PortalHealthTone, string> = {
  danger: 'bg-danger',
  warn: 'bg-warn',
  muted: 'bg-ink-muted',
  ok: 'bg-ok'
};

const TILE_CLASS = 'flex h-full w-full flex-col gap-2 rounded-xl border border-line bg-surface p-3 text-left';

/** "By keyword group | By portal" switch next to the Categories heading (choice remembered). */
export function GroupBySwitch({ value, onChange }: { value: InboxGroupBy; onChange: (next: InboxGroupBy) => void }) {
  const options: { id: InboxGroupBy; label: string }[] = [
    { id: 'track', label: 'By keyword group' },
    { id: 'portal', label: 'By portal' }
  ];
  return (
    <div role="group" aria-label="Group tiles" className="inline-flex rounded-lg border border-line bg-surface p-0.5">
      {options.map(o => (
        <Button
          key={o.id}
          size="sm"
          variant={value === o.id ? 'primary' : 'ghost'}
          aria-pressed={value === o.id}
          onClick={() => onChange(o.id)}
        >
          {o.label}
        </Button>
      ))}
    </div>
  );
}

function Bubbles({ summary }: { summary: CategorySummary }) {
  return (
    <span aria-hidden="true" className="mt-auto flex flex-wrap items-center gap-1.5 text-xs">
      <span
        className={`inline-flex min-w-7 items-center justify-center rounded-full px-2 py-0.5 font-semibold ${
          summary.unread > 0 ? 'bg-accent text-accent-ink' : 'bg-surface-2 text-ink-muted'
        }`}
        title="Unread"
      >
        {summary.unread}
      </span>
      {summary.closingSoon > 0 && (
        <span
          className="inline-flex items-center rounded-full bg-warn px-2 py-0.5 font-semibold text-warn-ink"
          title="Closing within 7 days"
        >
          {summary.closingSoon} within 7 days
        </span>
      )}
      <span className="ml-auto text-ink-muted">{summary.open} open</span>
    </span>
  );
}

/** One keyword-group tile: name, then unread / closing within 7 days / open bubbles. */
export function CategoryTile({ summary, onOpen }: { summary: CategorySummary; onOpen: (key: string) => void }) {
  return (
    <button
      type="button"
      onClick={() => onOpen(summary.key)}
      data-testid="category-tile"
      className={`${TILE_CLASS} cursor-pointer transition-colors hover:border-accent hover:bg-surface-2 ${
        summary.open === 0 ? 'opacity-70' : ''
      }`}
    >
      <span className="line-clamp-2 text-sm font-semibold leading-snug text-ink">
        {summary.label}
        <span className="sr-only">: {categoryBubbleLabel(summary)}</span>
      </span>
      <Bubbles summary={summary} />
    </button>
  );
}

/**
 * One portal tile: a health dot, the portal name, one status line (e.g. "Quiet for 9 days
 * (usually 2)") and the same bubbles. A portal with no open tenders is shown for its status only,
 * so it is not a button.
 */
export function PortalTile({
  tile,
  onOpen,
  onRetryMissing,
  retrying = false,
  supportDesk
}: {
  tile: PortalTileSummary;
  onOpen: (key: string) => void;
  /** "Retry all missing" (DR-4): shown under the tile when its portal has failed or retrying documents. */
  onRetryMissing?: (key: string, label: string) => void;
  retrying?: boolean;
  /** Document problems the app cannot fix (DR-6): a "Contact the Support Desk" button shows under the tile. */
  supportDesk?: SupportDeskResponse | null;
}) {
  const body = (
    <>
      <span className="flex items-start gap-2">
        {tile.health && (
          <span
            aria-hidden="true"
            data-testid="portal-health-dot"
            data-tone={tile.health.tone}
            title={tile.health.label}
            className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${DOT_TONE[tile.health.tone]}`}
          />
        )}
        <span className="line-clamp-2 min-w-0 text-sm font-semibold leading-snug text-ink">
          {tile.label}
          <span className="sr-only">
            : {tile.health ? `${tile.health.label}, ${tile.health.line}. ` : ''}
            {categoryBubbleLabel(tile)}
          </span>
        </span>
      </span>
      {tile.health && (
        <span
          aria-hidden="true"
          className={`truncate text-xs ${tile.attention ? (tile.health.tone === 'danger' ? 'text-danger' : 'text-warn') : 'text-ink-muted'}`}
          title={tile.health.line}
        >
          {tile.health.line}
        </span>
      )}
      <Bubbles summary={tile} />
    </>
  );
  const main =
    tile.open === 0 ? (
      <div data-testid="portal-tile" data-portal-id={tile.key} className={`${TILE_CLASS} opacity-80`}>
        {body}
      </div>
    ) : (
      <button
        type="button"
        onClick={() => onOpen(tile.key)}
        data-testid="portal-tile"
        data-portal-id={tile.key}
        className={`${TILE_CLASS} cursor-pointer transition-colors hover:border-accent hover:bg-surface-2`}
      >
        {body}
      </button>
    );
  const canRetry = Boolean(onRetryMissing) && tile.retryable > 0;
  const hasSupport = Boolean(supportDesk?.problems.some(p => p.portalId === tile.key));
  if (!canRetry && !hasSupport) return main;
  return (
    <div className="flex h-full flex-col gap-1">
      <div className="min-h-0 flex-1">{main}</div>
      {hasSupport && supportDesk && <TileSupportButton desk={supportDesk} portalId={tile.key} label={tile.label} />}
      {canRetry && onRetryMissing && (
        <Button
          size="sm"
          variant="ghost"
          disabled={retrying}
          data-testid="portal-retry-missing"
          aria-label={`Retry all missing documents for ${tile.label}`}
          onClick={() => onRetryMissing(tile.key, tile.label)}
        >
          {retrying ? 'Retrying…' : `Retry all missing (${tile.retryable})`}
        </Button>
      )}
    </div>
  );
}

/** "Contact the Support Desk" under a portal tile: copies the problem details for that portal (DR-6). */
function TileSupportButton({ desk, portalId, label }: { desk: SupportDeskResponse; portalId: string; label: string }) {
  const { copy } = useSupportReportActions(desk);
  return (
    <Button
      size="sm"
      variant="ghost"
      data-testid="portal-support-desk"
      className="text-danger"
      aria-label={`Contact the Support Desk about ${label}: copy the details`}
      onClick={() => void copy(portalId)}
    >
      <LifeBuoy aria-hidden="true" className="h-3.5 w-3.5" />
      Contact the Support Desk
    </Button>
  );
}
