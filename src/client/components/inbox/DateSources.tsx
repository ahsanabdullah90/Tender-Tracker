import { useId, useState } from 'react';
import { CalendarSearch, ChevronDown } from 'lucide-react';
import { dateSourceName, type DateProblem, type DateReading } from '../../../shared/dateCheck';
import { apiJson, apiMutate } from '../../utils/apiClient';
import { formatDate } from '../../utils/format';
import { Button } from '../../ui';

interface Sources {
  readings: DateReading[];
  problem: DateProblem | null;
}

/**
 * UP-6: where this tender's closing date came from, and whether it needs a look. Loaded only when
 * opened, so opening a tender costs no extra request.
 */
export function DateSources({ tenderId }: { tenderId: string }) {
  const bodyId = useId();
  const [open, setOpen] = useState(false);
  const [sources, setSources] = useState<Sources | null>(null);
  const [failed, setFailed] = useState(false);
  const url = `/api/dates-to-check/${encodeURIComponent(tenderId)}`;

  const load = () => {
    setFailed(false);
    apiJson<Sources>(url)
      .then(res => setSources({ readings: res?.readings ?? [], problem: res?.problem ?? null }))
      .catch(() => setFailed(true));
  };
  const toggle = () => {
    setOpen(!open);
    if (!open) load();
  };
  const confirm = () => {
    setFailed(false);
    apiMutate(`${url}/confirm`, 'POST')
      .then(load)
      .catch(() => setFailed(true));
  };

  return (
    <section aria-label="Closing date sources" className="rounded-lg border border-line" data-testid="date-sources">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-controls={bodyId}
        className="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-sm font-semibold text-ink-muted hover:text-ink"
      >
        <CalendarSearch aria-hidden="true" className="h-4 w-4" />
        Closing date sources
        <ChevronDown aria-hidden="true" className={`ml-auto h-4 w-4 transition ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div id={bodyId} className="space-y-2 border-t border-line px-3 py-2 text-body-sm">
          {failed && (
            <p role="alert" className="font-medium text-danger">
              That didn&apos;t work. Close this and try again.
            </p>
          )}
          {sources === null ? (
            !failed && (
              <p className="text-ink-muted" role="status">
                Loading…
              </p>
            )
          ) : (
            <>
              {sources.readings.length === 0 ? (
                <p className="text-ink-muted">No source has been recorded for this tender yet.</p>
              ) : (
                <ul className="space-y-1 text-ink-muted">
                  {sources.readings.map((r, row) => (
                    <li key={`${r.source}|${r.origin}|${row}`}>
                      {dateSourceName(r)}: {r.closing_date ? formatDate(r.closing_date) : 'no date'} · seen{' '}
                      {formatDate(r.seen_at)}
                    </li>
                  ))}
                </ul>
              )}
              {sources.problem && (
                <div className="flex flex-wrap items-center gap-3">
                  <p className="font-semibold text-warn">
                    {sources.problem === 'no_date'
                      ? 'No closing date found. Check the notice.'
                      : 'These do not agree. Check the notice before relying on the saved date.'}
                  </p>
                  <Button size="sm" onClick={confirm}>
                    {sources.problem === 'no_date' ? 'No date is right' : 'Date is right'}
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
