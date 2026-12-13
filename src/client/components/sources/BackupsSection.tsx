import { useState } from 'react';
import { Download, History, Trash2 } from 'lucide-react';
import { Button, Dialog } from '../../ui';
import { RestoreBackupDialog } from './RestoreBackupDialog';
import { apiMutate } from '../../utils/apiClient';
import { formatBytes, formatDateTime } from '../../utils/format';
import { asErrorLike } from '../../../shared/errors.js';
import { DataSection, type BackupEntry, type BackupKind, type BackupStatus } from './shared';

const GROUPS: { kind: BackupKind; title: string; hint: string }[] = [
  { kind: 'daily', title: 'Daily', hint: 'Every backup of the last 7 days.' },
  { kind: 'weekly', title: 'Weekly', hint: 'The newest backup of each of the last 4 weeks.' },
  { kind: 'monthly', title: 'Monthly', hint: 'The newest backup of each of the last 6 months.' },
  {
    kind: 'safety',
    title: 'Safety copies',
    hint: 'Taken before data fixes and restores. Kept 90 days, at most 10. Delete is only offered here.'
  },
  {
    kind: 'older',
    title: 'Older format',
    hint: 'Loose database files from before bundles. Never cleaned automatically.'
  }
];

/** Where the file lives in the API: safety copies sit under `/backups/safety/`. */
const refOf = (b: BackupEntry) => (b.kind === 'safety' ? `safety/${b.name}` : b.name);
const apiPath = (ref: string) =>
  ref.startsWith('safety/') ? `safety/${encodeURIComponent(ref.slice(7))}` : encodeURIComponent(ref);
/** Backups from before `kind` existed: loose `.db` files are the older format, bundles count as daily. */
const kindOf = (b: BackupEntry): BackupKind => b.kind ?? (/\.db$/i.test(b.name) ? 'older' : 'daily');

interface BackupsSectionProps {
  backups: BackupEntry[];
  status: BackupStatus | null;
  onMessage: (msg: string) => void;
  onReload: () => Promise<void>;
}

/** Settings > Data > Backups: grouped list, Back up now, Restore, Download, Delete (safety copies only) and copy status. */
export function BackupsSection({ backups: backupsProp, status, onMessage, onReload }: BackupsSectionProps) {
  const backups = Array.isArray(backupsProp) ? backupsProp : [];
  const [busy, setBusy] = useState(false);
  const [restoreTarget, setRestoreTarget] = useState<string | null>(null);
  const [restoredNotice, setRestoredNotice] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const backUp = async () => {
    setBusy(true);
    try {
      await apiMutate('/api/backups', 'POST');
      onMessage('Backup created.');
    } catch {
      onMessage('Backup failed. Please try again.');
    } finally {
      setBusy(false);
      void onReload();
    }
  };

  const deleteSafety = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      await apiMutate(`/api/backups/safety/${encodeURIComponent(deleteTarget)}`, 'DELETE');
      onMessage('Safety copy deleted.');
      setDeleteTarget(null);
      await onReload();
    } catch (errCaught) {
      onMessage(asErrorLike(errCaught)?.message || 'Could not delete the safety copy.');
    } finally {
      setDeleting(false);
    }
  };

  const offsite = status?.offsite;
  const offsiteLine = !offsite
    ? null
    : offsite.lastCopyAt
      ? `Last copy to OneDrive: ${formatDateTime(offsite.lastCopyAt)}${offsite.lastCopyFile ? ` (${offsite.lastCopyFile})` : ''}.`
      : 'No copy to OneDrive yet.';
  const offsiteProblem = offsite && offsite.outcome && offsite.outcome !== 'copied' ? offsite.reason : null;

  return (
    <>
      <DataSection
        title="Backups"
        description="A compact backup (one file with the database, Firm Vault and proposals) is made every day. The last 7 days, 4 weeks and 6 months are kept, and a copy goes to OneDrive once a week."
      >
        {restoredNotice && (
          <div
            role="status"
            className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface-2 px-4 py-3 text-sm"
          >
            <span>{restoredNotice} Reload the app to see the restored data.</span>
            <Button size="sm" variant="primary" onClick={() => window.location.reload()}>
              Reload now
            </Button>
          </div>
        )}
        <Button onClick={backUp} disabled={busy}>
          {busy ? 'Backing up…' : 'Back up now'}
        </Button>
        {status && (
          <div className="mt-3 space-y-0.5 text-xs text-ink-muted">
            {offsiteLine && <div>{offsiteLine}</div>}
            {offsiteProblem && <div>Copy to OneDrive skipped: {offsiteProblem}</div>}
            <div>
              Database tidy-up (monthly, at night):{' '}
              {status.lastVacuumAt ? `last run ${formatDateTime(status.lastVacuumAt)}` : 'not run yet'}.
            </div>
          </div>
        )}
        {backups.length === 0 ? (
          <div className="mt-4 rounded-lg border border-line px-4 py-3 text-ink-muted">No backups yet.</div>
        ) : (
          GROUPS.map(group => {
            const rows = backups.filter(b => kindOf(b) === group.kind);
            if (rows.length === 0) return null;
            const headingId = `backups-group-${group.kind}`;
            return (
              <section key={group.kind} aria-labelledby={headingId} className="mt-4">
                <h4 id={headingId} className="text-sm font-semibold">
                  {group.title}
                  <span className="ml-2 font-normal text-ink-muted">({rows.length})</span>
                </h4>
                <p className="mb-1.5 text-xs text-ink-muted">{group.hint}</p>
                <div className="divide-y divide-line rounded-lg border border-line">
                  {rows.map(b => {
                    const ref = refOf(b);
                    const restorable = /\.zip$/i.test(b.name) && (b.kind === 'safety' || /_bundle\.zip$/i.test(b.name));
                    return (
                      <div key={ref} className="flex items-center justify-between gap-3 px-4 py-2.5">
                        <div className="min-w-0">
                          <div>{formatDateTime(b.created_at)}</div>
                          <div className="truncate font-mono text-2xs text-ink-muted">{b.name}</div>
                          {/\.db$/i.test(b.name) && (
                            <div className="text-2xs text-ink-muted">Database only (older format)</div>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-3">
                          <span className="font-mono text-body-sm text-ink-muted">{formatBytes(b.size_bytes)}</span>
                          {restorable && (
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={`Restore ${b.name}`}
                              onClick={() => setRestoreTarget(ref)}
                            >
                              <History className="h-3 w-3" /> Restore
                            </Button>
                          )}
                          <a
                            href={`/api/backups/${apiPath(ref)}/download`}
                            aria-label={`Download ${b.name}`}
                            className="inline-flex h-7 items-center gap-1 rounded border border-line bg-surface px-2 text-xs font-semibold hover:bg-surface-2"
                          >
                            <Download className="h-3 w-3" /> Download
                          </a>
                          {b.kind === 'safety' && (
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={`Delete ${b.name}`}
                              onClick={() => setDeleteTarget(b.name)}
                            >
                              <Trash2 className="h-3 w-3" /> Delete
                            </Button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })
        )}
      </DataSection>

      <RestoreBackupDialog
        target={restoreTarget}
        onClose={() => setRestoreTarget(null)}
        onRestored={(target, safetyBackup) => {
          setRestoredNotice(`Restored ${target.replace(/^safety\//, '')}. Safety copy saved as ${safetyBackup}.`);
          onMessage('Backup restored.');
          setRestoreTarget(null);
          void onReload();
        }}
      />

      <Dialog
        open={deleteTarget !== null}
        onClose={() => {
          if (!deleting) setDeleteTarget(null);
        }}
        title="Delete this safety copy?"
        footer={
          <>
            <Button onClick={() => setDeleteTarget(null)} disabled={deleting}>
              Cancel
            </Button>
            <Button variant="danger" onClick={() => void deleteSafety()} disabled={deleting}>
              {deleting ? 'Deleting…' : 'Delete safety copy'}
            </Button>
          </>
        }
      >
        <p>
          <span className="font-mono text-xs">{deleteTarget}</span> will be deleted for good. Nothing else is changed.
        </p>
      </Dialog>
    </>
  );
}
