import { BellRing, TriangleAlert } from 'lucide-react';
import { usePendingAlertCount } from './AlertsContext';

/**
 * Row / card indicator: "Change waiting in Alerts" while a corrigendum is undecided, otherwise the
 * plain "Amended" mark for a tender the portal lists as amended. Not a control: the row is already
 * a button, and the tender page has the "Review in Alerts" link.
 */
export function AlertMarker({ tenderId, amended }: { tenderId: string; amended: boolean }) {
  const pending = usePendingAlertCount(tenderId);
  if (pending > 0) {
    const label = pending === 1 ? 'Change waiting in Alerts' : `${pending} changes waiting in Alerts`;
    return (
      <span title={label} data-testid="alert-marker" className="inline-flex text-warn">
        <BellRing className="h-4 w-4" aria-label={label} />
      </span>
    );
  }
  return amended ? <TriangleAlert className="h-4 w-4 text-warn" aria-label="Amended" /> : null;
}
