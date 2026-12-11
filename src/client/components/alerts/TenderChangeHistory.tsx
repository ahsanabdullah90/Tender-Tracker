import { useId, useState } from 'react';
import { ChevronDown, History } from 'lucide-react';
import { describeAlertChange, type TenderAlert } from '../../../shared/alerts';
import { apiJson } from '../../utils/apiClient';
import { formatAlertTime } from './alertsModel';

/**
 * The tender's change history: corrigenda and addenda accepted or rejected in Alerts. Loaded only
 * when opened, so opening a tender costs no extra request.
 */
export function TenderChangeHistory({ tenderId }: { tenderId: string }) {
  const bodyId = useId();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<TenderAlert[] | null>(null);
  const [failed, setFailed] = useState(false);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && items === null) {
      apiJson<{ alerts: TenderAlert[] }>(`/api/alerts?status=done&tenderId=${encodeURIComponent(tenderId)}`)
        .then(res => setItems(Array.isArray(res?.alerts) ? res.alerts : []))
        .catch(() => setFailed(true));
    }
  };

  return (
    <section aria-label="Change history" className="rounded-lg border border-line" data-testid="tender-change-history">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-controls={bodyId}
        className="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-sm font-semibold text-ink-muted hover:text-ink"
      >
        <History aria-hidden="true" className="h-4 w-4" />
        Change history
        <ChevronDown aria-hidden="true" className={`ml-auto h-4 w-4 transition ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div id={bodyId} className="border-t border-line px-3 py-2 text-body-sm">
          {failed ? (
            <p className="text-ink-muted">Couldn&apos;t load the history.</p>
          ) : items === null ? (
            <p className="text-ink-muted" role="status">
              Loading…
            </p>
          ) : items.length === 0 ? (
            <p className="text-ink-muted">No corrigenda decided for this tender yet.</p>
          ) : (
            <ul className="space-y-2">
              {items.map(item => (
                <li key={item.id}>
                  <span className="font-semibold">{describeAlertChange(item.change_type)}</span>{' '}
                  <span className="text-ink-muted">{formatAlertTime(item.decided_at)}</span>
                  <div className="text-ink">{item.decision_note}</div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
