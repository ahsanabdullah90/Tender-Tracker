import { useState } from 'react';
import { History } from 'lucide-react';
import type { KeywordChangeEntry } from '../../../shared/keywordChangeTypes';
import { apiJson } from '../../utils/apiClient';
import { formatDateTime } from '../../utils/format';
import { Button, Panel, errorMessageOf } from '../../ui';

function countsLine(entry: KeywordChangeEntry): string {
  const parts: string[] = [];
  if (entry.hidden_count) parts.push(`${entry.hidden_count} moved to Filtered out`);
  if (entry.returned_count) parts.push(`${entry.returned_count} back in the Inbox`);
  return parts.join(', ') || 'No tenders moved';
}

/** "Recent changes" on the Keywords page: loads only when opened, with Undo on each change. */
export function KeywordHistory({ onUndo }: { onUndo: (id: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<KeywordChangeEntry[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    try {
      setError(null);
      setItems((await apiJson<{ items: KeywordChangeEntry[] }>('/api/tracks/history?limit=20')).items);
    } catch (err) {
      setError(errorMessageOf(err));
    }
  };

  const undo = async (id: string) => {
    setBusyId(id);
    try {
      await onUndo(id);
      await load();
    } catch (err) {
      setError(errorMessageOf(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) void load();
        }}
        className="flex cursor-pointer items-center gap-1.5 rounded-md px-1 text-xs font-semibold text-accent hover:underline"
      >
        <History className="h-3.5 w-3.5" /> {open ? 'Hide recent changes' : 'Recent changes'}
      </button>
      {open && (
        <Panel className="mt-2">
          {error && (
            <div role="alert" className="px-5 py-3 text-xs text-danger">
              {error}
            </div>
          )}
          {items === null && !error && <div className="px-5 py-3 text-xs text-ink-muted">Loading…</div>}
          {items?.length === 0 && <div className="px-5 py-3 text-xs text-ink-muted">No keyword changes yet.</div>}
          {items?.map(entry => (
            <div
              key={entry.id}
              className="flex items-start justify-between gap-4 border-b border-line px-5 py-3 last:border-b-0"
            >
              <div className="min-w-0 text-xs">
                <div className="font-medium">{entry.summary}</div>
                <div className="text-ink-muted">
                  {formatDateTime(entry.changed_at)} · {countsLine(entry)}
                  {entry.undone_at && ' · undone'}
                </div>
              </div>
              {entry.canUndo && (
                <Button size="sm" onClick={() => void undo(entry.id)} disabled={busyId !== null}>
                  {busyId === entry.id ? 'Undoing…' : 'Undo'}
                </Button>
              )}
            </div>
          ))}
        </Panel>
      )}
    </div>
  );
}
