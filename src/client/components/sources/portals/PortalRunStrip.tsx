/** Expandable "Last 14 days" strip on a portal row: one cell per day, coloured by the worst scan outcome. */
import { useId, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { PortalScanRun } from '../../../../shared/portalHealth';
import { apiJson } from '../../../utils/apiClient';
import { groupRunsByDay, type RunDay, type RunDayTone } from './portalRunDays';

const CELL_TONE: Record<RunDayTone, string> = {
  danger: 'bg-danger',
  warn: 'bg-warn',
  ok: 'bg-ok',
  none: 'bg-line'
};

export function PortalRunStrip({ portalId, portalName }: { portalId: string; portalName: string }) {
  const [open, setOpen] = useState(false);
  const [days, setDays] = useState<RunDay[] | null>(null);
  const [failed, setFailed] = useState(false);
  const panelId = useId();

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (!next) return;
    setFailed(false);
    apiJson<{ runs?: PortalScanRun[] }>(`/api/portals/${encodeURIComponent(portalId)}/runs?days=14`)
      .then(data => setDays(groupRunsByDay(data?.runs ?? [], Date.now())))
      .catch(() => setFailed(true));
  };

  return (
    <div className="mt-1">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={`Last 14 days of scans for ${portalName}`}
        onClick={toggle}
        className="inline-flex cursor-pointer items-center gap-1 rounded text-caption font-semibold text-accent hover:underline"
      >
        {open ? (
          <ChevronDown aria-hidden="true" className="h-3 w-3" />
        ) : (
          <ChevronRight aria-hidden="true" className="h-3 w-3" />
        )}
        Last 14 days
      </button>
      {open && (
        <div id={panelId} className="mt-1" data-testid="portal-run-strip">
          {failed ? (
            <p className="text-caption text-danger">Couldn't load the scan history.</p>
          ) : !days ? (
            <p className="text-caption text-ink-muted">Loading…</p>
          ) : (
            <ol aria-label={`Scans per day for ${portalName}`} className="flex items-center gap-0.5">
              {days.map(d => (
                <li key={d.day} title={d.text} data-tone={d.tone} className={`h-4 w-3 rounded-sm ${CELL_TONE[d.tone]}`}>
                  <span className="sr-only">{d.text}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </div>
  );
}
