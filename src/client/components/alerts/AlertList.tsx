import { describeAlertChange, type TenderAlert } from '../../../shared/alerts';
import { Chip } from '../../ui';
import { formatAlertTime } from './alertsModel';

/** Left column of the Alerts screen: one row per alert (tender, portal, kind of change, when found). */
export function AlertList({
  alerts,
  selectedId,
  onSelect
}: {
  alerts: TenderAlert[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <ul aria-label="Alerts" className="flex flex-col divide-y divide-line" data-testid="alert-list">
      {alerts.map(alert => {
        const on = alert.id === selectedId;
        return (
          <li key={alert.id}>
            <button
              type="button"
              onClick={() => onSelect(alert.id)}
              aria-current={on ? 'true' : undefined}
              className="flex w-full cursor-pointer flex-col gap-1 px-4 py-3 text-left hover:bg-surface-2 aria-[current=true]:bg-accent-soft"
            >
              <span className="line-clamp-2 text-sm font-semibold text-ink">{alert.tender_title}</span>
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-muted">
                <Chip tone={alert.status === 'pending' ? 'warn' : alert.status === 'accepted' ? 'ok' : 'neutral'}>
                  {describeAlertChange(alert.change_type)}
                </Chip>
                {alert.portal_name && <span className="truncate">{alert.portal_name}</span>}
                <span>
                  {alert.status === 'pending'
                    ? `Found ${formatAlertTime(alert.detected_at)}`
                    : `${alert.status === 'accepted' ? 'Accepted' : 'Rejected'} ${formatAlertTime(alert.decided_at)}`}
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
