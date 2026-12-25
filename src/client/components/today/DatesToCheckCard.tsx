import { useCallback, useEffect, useState } from 'react';
import { CalendarSearch } from 'lucide-react';
import { dateSourceName, type DateCheckItem } from '../../../shared/dateCheck';
import { apiJson, apiMutate } from '../../utils/apiClient';
import { formatDate, pipelineStatusLabel } from '../../utils/format';
import { Button, Chip, Panel } from '../../ui';

const LIMIT = 6;

/** "Listing says 10 Jan 2027, document says 15 Jan 2027" under a tender whose sources differ. */
function problemText(item: DateCheckItem): string {
  if (item.problem === 'no_date') return 'No closing date found.';
  const said = item.readings
    .filter(
      r => r.closing_date && (r.source !== 'manual' || formatDate(r.closing_date) !== formatDate(item.closingDate))
    )
    .map(r => `${dateSourceName(r)}: ${formatDate(r.closing_date)}`);
  return `Saved as ${formatDate(item.closingDate)}. ${said.join(', ')}.`;
}

/** UP-6: open tenders whose closing date is missing or disputed. */
export function DatesToCheckCard({ onOpenTender }: { onOpenTender: (tenderId: string) => void }) {
  const [items, setItems] = useState<DateCheckItem[]>([]);
  const [showAll, setShowAll] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(
    () =>
      apiJson<{ items: DateCheckItem[] }>('/api/dates-to-check')
        .then(res => {
          if (Array.isArray(res?.items)) setItems(res.items);
        })
        .catch(() => {
          /* best-effort load; ignore when offline or unmocked */
        }),
    []
  );
  useEffect(() => {
    void load();
  }, [load]);

  const confirm = async (tenderId: string) => {
    setFailed(false);
    try {
      await apiMutate(`/api/dates-to-check/${encodeURIComponent(tenderId)}/confirm`, 'POST');
      await load();
    } catch {
      setFailed(true); // shown in the card; the tender stays listed
    }
  };

  if (items.length === 0) return null;
  const shown = showAll ? items : items.slice(0, LIMIT);

  return (
    <Panel testId="today-dates" className="flex min-w-0 flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
        <h2 className="flex min-w-0 items-center gap-2 text-sm font-bold">
          <CalendarSearch className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
          <span className="truncate">Dates to check</span>
          <span className="font-mono text-xs font-semibold text-ink-muted">{items.length}</span>
        </h2>
      </div>
      {failed && (
        <p role="alert" className="px-4 py-2 text-xs font-medium text-danger">
          Could not save that. Try again.
        </p>
      )}
      <ul>
        {shown.map(item => (
          <li key={item.tenderId} className="flex items-center gap-3 border-b border-line px-4 py-2.5 last:border-b-0">
            <button
              type="button"
              onClick={() => onOpenTender(item.tenderId)}
              className="min-w-0 flex-1 cursor-pointer text-left"
            >
              <span className="line-clamp-2 text-sm font-semibold">{item.title}</span>
              <span className="block truncate text-body-sm text-ink-muted">
                {item.organization} · {item.portalName}
              </span>
              <span className="block text-xs text-warn">{problemText(item)}</span>
            </button>
            {item.pipelineStatus !== 'New Opportunity' && (
              <Chip tone="accent">{pipelineStatusLabel(item.pipelineStatus as never)}</Chip>
            )}
            <Button size="sm" onClick={() => void confirm(item.tenderId)}>
              {item.problem === 'no_date' ? 'No date is right' : 'Saved date is right'}
            </Button>
          </li>
        ))}
      </ul>
      {items.length > shown.length && (
        <button
          type="button"
          onClick={() => setShowAll(true)}
          className="w-full cursor-pointer border-t border-line px-4 py-2 text-left text-xs font-semibold text-accent hover:bg-accent-soft"
        >
          +{items.length - shown.length} more · show all
        </button>
      )}
    </Panel>
  );
}
