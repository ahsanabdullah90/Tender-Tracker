/** Typed-confirmation dialog that restores a verified *_bundle.zip backup (Upgrade 4.1). */
import { useState } from 'react';
import { Button, Dialog } from '../../ui';
import { apiMutate } from '../../utils/apiClient';
import { markLocalRestore } from '../../utils/restoreSignal';
import { asErrorLike } from '../../../shared/errors.js';

export interface RestoreBackupDialogProps {
  /** Backup bundle name to restore; null keeps the dialog closed. */
  target: string | null;
  onClose: () => void;
  /** Called after a successful restore with the safety backup's name. */
  onRestored: (target: string, safetyBackup: string) => void;
}

/** safety/<name> targets live under /backups/safety/; other names are top-level backups. */
function restorePath(target: string): string {
  return target.startsWith('safety/') ? `safety/${encodeURIComponent(target.slice(7))}` : encodeURIComponent(target);
}

export function RestoreBackupDialog({ target, onClose, onRestored }: RestoreBackupDialogProps) {
  const [typed, setTyped] = useState('');
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shownTarget, setShownTarget] = useState(target);

  // Each newly chosen backup starts with an empty confirmation and no stale error.
  if (target !== shownTarget) {
    setShownTarget(target);
    setTyped('');
    setError(null);
  }

  const close = () => {
    if (!restoring) onClose();
  };

  const restore = async () => {
    if (!target || typed.trim() !== 'RESTORE' || restoring) return;
    setRestoring(true);
    setError(null);
    // The server tells every tab about the restore; this tab shows its own notice instead.
    markLocalRestore();
    try {
      const r = await apiMutate<{ safetyBackup: string }>(`/api/backups/${restorePath(target)}/restore`, 'POST');
      onRestored(target, r.safetyBackup);
    } catch (errCaught) {
      setError(asErrorLike(errCaught)?.message || 'Restore failed. Your current data was kept.');
    } finally {
      setRestoring(false);
    }
  };

  return (
    <Dialog
      open={target !== null}
      onClose={close}
      title="Restore this backup?"
      footer={
        <>
          <Button onClick={close} disabled={restoring}>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => void restore()} disabled={restoring || typed.trim() !== 'RESTORE'}>
            {restoring ? 'Restoring…' : 'Restore backup'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p>
          The database, Firm Vault files and proposal drafts will be replaced with the contents of{' '}
          <span className="font-mono text-xs">{target}</span>. A safety backup of the current state is taken first, so
          this can be undone by restoring that safety copy.
        </p>
        <label className="block text-sm">
          <span className="text-ink-muted">
            Type <strong>RESTORE</strong> to confirm
          </span>
          <input
            aria-label="Type RESTORE to confirm"
            value={typed}
            onChange={e => setTyped(e.target.value)}
            className="mt-1 w-full rounded border border-line bg-surface px-2 py-1.5 font-mono"
            autoComplete="off"
          />
        </label>
        {error && (
          <p role="alert" className="text-danger text-sm">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
