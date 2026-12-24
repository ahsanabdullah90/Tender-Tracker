import { useState } from 'react';
import type { PortalHealth } from '../../../../shared/types';
import { Button, Chip, EmptyState, FIELD_INPUT_CLASS, Panel } from '../../../ui';
import { SECTION_LABEL_CLASS } from '../../../ui/panels';
import { useClients } from '../../../utils/useClients';
import { ClientRow } from './ClientRow';
import { FoundViaForm } from './FoundViaForm';

/**
 * Client list on the Portals page (EX-4a): who issues the operator's tenders, where each is found, which have gone
 * quiet, and the tracked tenders still waiting for a "where did you find it?" answer.
 */
export function ClientsPanel({ portals }: { portals: PortalHealth[] }) {
  const { data, error, saveClient, saveFoundVia, saveQuietDays, removeClient, confirmSuggested } = useClients(true);
  const [days, setDays] = useState<string | null>(null);
  const [answering, setAnswering] = useState<string | null>(null);

  if (!data) return error ? <p className="text-sm text-danger">{error}</p> : null;
  const options = portals.map(p => ({ portal_id: p.portal_id, portal_name: p.portal_name }));
  const open = data.clients.length - data.summary.covered;
  const suggested = data.clients.filter(c => c.coverage === 'suggested').length;

  return (
    <section aria-labelledby="clients-heading" className="space-y-2" data-testid="clients-panel">
      <h3 id="clients-heading" className={`flex items-center gap-2 px-1 ${SECTION_LABEL_CLASS}`}>
        Clients <span className="font-mono normal-case">{data.summary.total}</span>
        {data.summary.quiet > 0 && <Chip tone="warn">{data.summary.quiet} quiet</Chip>}
      </h3>
      <Panel>
        <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3 text-sm text-ink-muted">
          <span>
            <span className="font-semibold text-ink">
              {data.summary.covered} of {data.summary.total} clients have a source.
            </span>{' '}
            {open > 0 ? `${open} still to set.` : 'All set.'}
          </span>
          {suggested > 0 && (
            <Button size="sm" onClick={() => void confirmSuggested()}>
              Confirm all suggested ({suggested})
            </Button>
          )}
          <label className="ml-auto flex items-center gap-2 text-xs">
            Quiet after
            <input
              type="number"
              min={7}
              max={365}
              value={days ?? String(data.quietDays)}
              onChange={e => setDays(e.target.value)}
              onBlur={() => {
                const n = Number(days);
                if (days !== null && Number.isFinite(n) && n !== data.quietDays) void saveQuietDays(Math.round(n));
                setDays(null);
              }}
              className={`${FIELD_INPUT_CLASS} w-20`}
              aria-label="Days before a client counts as quiet"
            />
            days
          </label>
        </div>
        {data.prompts.length > 0 && (
          <ul className="border-b border-line bg-warn-soft px-4 py-3 text-sm" data-testid="found-via-prompts">
            {data.prompts.map(p => (
              <li key={p.tender_id} className="py-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span>
                    Where did you find <span className="font-semibold">{p.title}</span> ({p.client})?
                  </span>
                  {answering !== p.tender_id && (
                    <Button size="sm" onClick={() => setAnswering(p.tender_id)}>
                      Answer
                    </Button>
                  )}
                </div>
                {answering === p.tender_id && (
                  <div className="mt-2">
                    <FoundViaForm
                      tenderId={p.tender_id}
                      portals={options}
                      onSave={saveFoundVia}
                      onSkip={() => setAnswering(null)}
                      skipLabel="Cancel"
                    />
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {data.clients.length === 0 ? (
          <EmptyState
            title="No clients yet"
            body="Clients appear here once you track or submit a tender. You can then say where each one is found."
          />
        ) : (
          <ul>
            {[...data.clients]
              .sort((a, b) => Number(b.quiet) - Number(a.quiet) || a.coverage.localeCompare(b.coverage))
              .map(c => (
                <ClientRow
                  key={`${c.id}:${c.sources.length}:${c.coverage}`}
                  client={c}
                  portals={options}
                  onSave={saveClient}
                  onRemove={removeClient}
                />
              ))}
          </ul>
        )}
      </Panel>
      {error && <p className="px-1 text-sm text-danger">{error}</p>}
    </section>
  );
}
