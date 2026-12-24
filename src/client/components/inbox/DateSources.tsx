import { useCallback, useEffect, useState } from 'react';
import { dateSourceName, type DateProblem, type DateReading } from '../../../shared/dateCheck';
import type { Tender } from '../../../shared/types';
import { apiJson, apiMutate } from '../../utils/apiClient';
import { formatDate } from '../../utils/format';
import { Button, Panel } from '../../ui';

interface Sources {
  readings: DateReading[];
  problem: DateProblem | null;
}

/** UP-6: where this tender's closing date came from, and whether it needs a look. */
export function DateSources({ tender }: { tender: Pick<Tender, 'id' | 'closing_date'> }) {
  const [sources, setSources] = useState<Sources | null>(null);
  const [failed, setFailed] = useState(false);
  const url = `/api/dates-to-check/${encodeURIComponent(tender.id)}`;

  const load = useCallback(
    () =>
      apiJson<Sources>(url)
        .then(res => {
          if (Array.isArray(res?.readings)) setSources(res);
        })
        .catch(() => {
          /* best-effort load; ignore when offline or unmocked */
        }),
    [url]
  );
  useEffect(() => {
    void load();
  }, [load, tender.closing_date]);

  const confirm = async () => {
    setFailed(false);
    try {
      await apiMutate(`${url}/confirm`, 'POST');
      await load();
    } catch {
      setFailed(true); // shown in the panel
    }
  };

  if (!sources || (sources.readings.length === 0 && !sources.problem)) return null;

  return (
    <Panel testId="date-sources" className="space-y-2 p-4">
      <h3 className="text-sm font-bold">Closing date sources</h3>
      <ul className="space-y-1 text-xs text-ink-muted">
        {sources.readings.map(r => (
          <li key={`${r.source}|${r.origin}`}>
            {dateSourceName(r)}: {r.closing_date ? formatDate(r.closing_date) : 'no date'} · seen{' '}
            {formatDate(r.seen_at)}
          </li>
        ))}
      </ul>
      {sources.problem && (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-xs font-semibold text-warn">
            {sources.problem === 'no_date'
              ? 'No closing date found. Check the notice.'
              : 'These do not agree. Check the notice before relying on the saved date.'}
          </p>
          <Button size="sm" onClick={() => void confirm()}>
            {sources.problem === 'no_date' ? 'No date is right' : 'Date is right'}
          </Button>
        </div>
      )}
      {failed && (
        <p role="alert" className="text-xs font-medium text-danger">
          Could not save that. Try again.
        </p>
      )}
    </Panel>
  );
}
