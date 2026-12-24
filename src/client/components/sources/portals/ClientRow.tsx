import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { Client } from '../../../../shared/clientTypes';
import { Button, Chip, FIELD_INPUT_CLASS, IconButton } from '../../../ui';
import { formatRelativeAge } from '../../../utils/format';
import type { ClientSourceInput } from '../../../utils/useClients';
import type { PortalOption } from './FoundViaForm';

interface Draft {
  kind: 'portal' | 'own_site';
  portal_id: string;
  url: string;
}

function toDrafts(client: Client): Draft[] {
  return client.sources.map(s => ({ kind: s.kind, portal_id: s.portal_id ?? '', url: s.url ?? '' }));
}

/** One client: its sources and status, with a small editor to confirm where it is found. */
export function ClientRow({
  client,
  portals,
  onSave,
  onRemove
}: {
  client: Client;
  portals: PortalOption[];
  onSave: (id: number, newspaperOnly: boolean, sources: ClientSourceInput[]) => Promise<boolean>;
  onRemove: (id: number) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [newspaperOnly, setNewspaperOnly] = useState(client.newspaperOnly);
  const [drafts, setDrafts] = useState<Draft[]>(() => toDrafts(client));
  const [busy, setBusy] = useState(false);

  const portalName = (id: string | null) => portals.find(p => p.portal_id === id)?.portal_name ?? id ?? '';
  const valid = newspaperOnly || drafts.every(d => (d.kind === 'portal' ? d.portal_id : d.url.trim()));

  const open = () => {
    setNewspaperOnly(client.newspaperOnly);
    setDrafts(toDrafts(client));
    setRemoving(false);
    setEditing(true);
  };
  const save = async () => {
    setBusy(true);
    const sources: ClientSourceInput[] = newspaperOnly
      ? []
      : drafts.map(d =>
          d.kind === 'portal' ? { kind: 'portal', portal_id: d.portal_id } : { kind: 'own_site', url: d.url.trim() }
        );
    const ok = await onSave(client.id, newspaperOnly, sources);
    setBusy(false);
    if (ok) setEditing(false);
  };
  const update = (i: number, patch: Partial<Draft>) =>
    setDrafts(list => list.map((d, n) => (n === i ? { ...d, ...patch } : d)));

  return (
    <li className="border-b border-line px-4 py-3 last:border-b-0" data-testid={`client-${client.id}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">{client.name}</span>
        {client.quiet && (
          <Chip tone="warn" title="No new listing from this client for a while">
            Quiet
          </Chip>
        )}
        {client.coverage === 'covered' && (
          <Chip tone="ok">{client.newspaperOnly ? 'Newspaper only' : 'Source set'}</Chip>
        )}
        {client.coverage === 'suggested' && <Chip tone="accent">Check suggested source</Chip>}
        {client.coverage === 'missing' && <Chip tone="danger">No source</Chip>}
        <span className="ml-auto text-xs text-ink-muted">
          {client.lastSeenAt ? formatRelativeAge(client.lastSeenAt, { prefix: 'Last listing' }) : 'No listing yet'}
        </span>
        {!editing && (
          <Button size="sm" onClick={open}>
            {client.coverage === 'covered' ? 'Edit' : 'Set source'}
          </Button>
        )}
      </div>
      {!editing && client.sources.length > 0 && (
        <p className="mt-1 text-xs text-ink-muted">
          {client.sources
            .map(s => `${s.kind === 'portal' ? portalName(s.portal_id) : s.url}${s.confirmed ? '' : ' (suggested)'}`)
            .join(', ')}
        </p>
      )}
      {editing && (
        <div className="mt-3 space-y-2 rounded-lg bg-surface-2 p-3">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={newspaperOnly} onChange={e => setNewspaperOnly(e.target.checked)} />
            Only in the newspaper (no website or portal)
          </label>
          {!newspaperOnly &&
            drafts.map((d, i) => (
              <div key={i} className="flex items-center gap-2">
                <select
                  value={d.kind}
                  onChange={e => update(i, { kind: e.target.value as Draft['kind'] })}
                  className={`${FIELD_INPUT_CLASS} max-w-40`}
                  aria-label="Source type"
                >
                  <option value="portal">Portal</option>
                  <option value="own_site">Own website</option>
                </select>
                {d.kind === 'portal' ? (
                  <select
                    value={d.portal_id}
                    onChange={e => update(i, { portal_id: e.target.value })}
                    className={FIELD_INPUT_CLASS}
                    aria-label="Portal"
                  >
                    <option value="">Choose a portal…</option>
                    {portals.map(p => (
                      <option key={p.portal_id} value={p.portal_id}>
                        {p.portal_name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="url"
                    value={d.url}
                    onChange={e => update(i, { url: e.target.value })}
                    placeholder="https://client.example.org/tenders"
                    aria-label="Client website address"
                    className={FIELD_INPUT_CLASS}
                  />
                )}
                <IconButton label="Remove source" size="sm" onClick={() => setDrafts(l => l.filter((_, n) => n !== i))}>
                  <Trash2 className="h-4 w-4" />
                </IconButton>
              </div>
            ))}
          {!newspaperOnly && (
            <Button size="sm" onClick={() => setDrafts(l => [...l, { kind: 'portal', portal_id: '', url: '' }])}>
              <Plus className="h-3.5 w-3.5" /> Add source
            </Button>
          )}
          <div className="flex justify-end gap-2">
            {/* Two presses: the first arms it, so a slip does not take a client off the list. */}
            <Button
              size="sm"
              variant="danger"
              className="mr-auto"
              onClick={() => (removing ? void onRemove(client.id) : setRemoving(true))}
            >
              {removing ? 'Confirm remove' : 'Remove client'}
            </Button>
            <Button size="sm" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={busy || !valid || (!newspaperOnly && drafts.length === 0)}
              onClick={() => void save()}
            >
              {busy ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}
