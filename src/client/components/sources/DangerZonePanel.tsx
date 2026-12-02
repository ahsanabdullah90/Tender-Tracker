import { useState } from 'react';
import { Button, Dialog, FIELD_INPUT_CLASS } from '../../ui';

interface DangerZonePanelProps {
  onClearInbox: () => void | Promise<void>;
  onEraseAll: () => void | Promise<void>;
  onMessage: (msg: string) => void;
  onReload: () => Promise<void>;
}

/** Settings & Data → Danger zone: Clear Inbox and Erase all data, each behind a confirmation. */
export function DangerZonePanel({ onClearInbox, onEraseAll, onMessage, onReload }: DangerZonePanelProps) {
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<'inbox' | 'erase' | null>(null);
  const [typed, setTyped] = useState('');

  const closeConfirm = () => {
    if (busy) return;
    setConfirm(null);
    setTyped('');
  };

  return (
    <>
      <section className="rounded-xl border border-danger p-5">
        <h2 className="text-base font-bold text-danger">Danger zone</h2>
        <div className="mt-4 space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="font-semibold">Clear the Inbox</div>
              <p className="text-ink-muted">
                Removes unreviewed opportunities from the inbox. Active bid pursuits, bookmarks, and pipeline records
                are preserved.
              </p>
            </div>
            <Button variant="danger" onClick={() => setConfirm('inbox')}>
              Clear Inbox
            </Button>
          </div>
          <div className="flex items-center justify-between gap-4 border-t border-line pt-4">
            <div>
              <div className="font-semibold">Erase all data</div>
              <p className="text-ink-muted">
                Removes every tender, including your pipeline and notes. This cannot be undone.
              </p>
            </div>
            <Button variant="danger" onClick={() => setConfirm('erase')}>
              Erase all data
            </Button>
          </div>
        </div>
      </section>

      <Dialog
        open={confirm === 'inbox'}
        onClose={closeConfirm}
        title="Clear the Inbox?"
        footer={
          <>
            <Button onClick={closeConfirm} disabled={busy}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await onClearInbox();
                  await onReload();
                  setConfirm(null);
                  setTyped('');
                  onMessage('Inbox cleared.');
                } catch {
                  onMessage('Could not clear the inbox.');
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? 'Clearing…' : 'Clear Inbox'}
            </Button>
          </>
        }
      >
        <p>
          Unreviewed opportunities in the inbox will be cleared. Tenders in your pipeline and bookmarks are preserved.
        </p>
      </Dialog>

      <Dialog
        open={confirm === 'erase'}
        onClose={closeConfirm}
        title="Erase all data?"
        footer={
          <>
            <Button onClick={closeConfirm} disabled={busy}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={typed !== 'CLEAR' || busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await onEraseAll();
                  await onReload();
                  setConfirm(null);
                  setTyped('');
                  onMessage('All tender data erased.');
                } catch {
                  onMessage('Could not erase tender data.');
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? 'Erasing…' : 'Erase everything'}
            </Button>
          </>
        }
      >
        <p className="mb-3">
          Every tender and note will be removed. Type <span className="font-mono font-bold">CLEAR</span> to confirm.
        </p>
        <input
          value={typed}
          onChange={e => setTyped(e.target.value)}
          aria-label="Type CLEAR to confirm"
          className={`${FIELD_INPUT_CLASS} font-mono`}
        />
      </Dialog>
    </>
  );
}
