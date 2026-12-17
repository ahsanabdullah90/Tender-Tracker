import { useState } from 'react';
import { ChevronDown, Download, History, Trash2 } from 'lucide-react';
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
    hint: 'Taken before data fixes and restores. Kept 30 days, at most 5. Delete is only offered here.'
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

const isRestorable = (b: BackupEntry) =>
  /\.zip$/i.test(b.name) && (b.kind === 'safety' || /_bundle\.zip$/i.test(b.name));

/** Settings > Data > Backups: status-first card, Back up now, latest restore/download, and collapsible Backup history. */
export function BackupsSection({ backups: backupsProp, status, onMessage, onReload }: BackupsSectionProps) {
  const backups = Array.isArray(backupsProp) ? backupsProp : [];
  const latestBackup =
    backups.length === 0 ? null : [...backups].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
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
        description="A daily backup saves your database, Firm Vault, and proposals in one file. The last 7 days, 4 weeks, and 6 months are kept, and a copy goes to OneDrive once a week."
      >
        <div className="space-y-4">
          {restoredNotice && (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface-2 px-4 py-3 text-sm"
            >
              <span>{restoredNotice} Reload the app to see the restored data.</span>
              <Button size="sm" variant="primary" onClick={() => window.location.reload()}>
                Reload now
              </Button>
            </div>
          )}

          <div className="rounded-lg border border-line bg-surface-2/60 p-4 space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <div className="text-xs font-semibold text-ink-muted">Last backup</div>
                {latestBackup ? (
                  <div className="mt-0.5 text-sm font-semibold text-ink">
                    {formatDateTime(latestBackup.created_at)}{' '}
                    <span className="font-mono text-xs font-normal text-ink-muted">
                      ({formatBytes(latestBackup.size_bytes)})
                    </span>
                  </div>
                ) : (
                  <div className="mt-0.5 text-sm text-ink-muted">No backups yet.</div>
                )}
              </div>
              <div>
                <div className="text-xs font-semibold text-ink-muted">OneDrive copy</div>
                <div className="mt-0.5 text-sm text-ink">{offsiteLine ?? 'Automatic weekly copy to OneDrive.'}</div>
                {offsiteProblem && (
                  <div className="mt-0.5 text-xs text-warn">Copy to OneDrive skipped: {offsiteProblem}</div>
                )}
              </div>
            </div>

            {status && (
              <div className="text-xs text-ink-muted">
                Database tidy-up (monthly, at night):{' '}
                {status.lastVacuumAt ? `last run ${formatDateTime(status.lastVacuumAt)}` : 'not run yet'}.
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button variant="primary" onClick={backUp} disabled={busy}>
                {busy ? 'Backing up…' : 'Back up now'}
              </Button>
              {latestBackup && isRestorable(latestBackup) && (
                <Button variant="secondary" onClick={() => setRestoreTarget(refOf(latestBackup))}>
                  <History className="h-3.5 w-3.5" /> Restore latest
                </Button>
              )}
              {latestBackup && (
                <a
                  href={`/api/backups/${apiPath(refOf(latestBackup))}/download`}
                  className="inline-flex h-10 items-center gap-2 rounded-lg border border-line bg-surface px-4 text-sm font-semibold hover:bg-surface-2"
                >
                  <Download className="h-3.5 w-3.5" /> Download latest
                </a>
              )}
            </div>
          </div>

          {backups.length > 0 && (
            <details className="group rounded-lg border border-line">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-lg px-4 py-3 text-sm font-semibold text-ink select-none hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
                <span>
                  Backup history <span className="ml-1 font-normal text-ink-muted">({backups.length})</span>
                </span>
                <ChevronDown
                  className="h-4 w-4 shrink-0 text-ink-muted transition-transform group-open:rotate-180"
                  aria-hidden="true"
                />
              </summary>

              <div className="space-y-4 border-t border-line p-4">
                {GROUPS.map(group => {
                  const rows = backups.filter(b => kindOf(b) === group.kind);
                  if (rows.length === 0) return null;
                  const headingId = `backups-group-${group.kind}`;
                  return (
                    <section key={group.kind} aria-labelledby={headingId}>
                      <h4 id={headingId} className="text-sm font-semibold">
                        {group.title}
                        <span className="ml-2 font-normal text-ink-muted">({rows.length})</span>
                      </h4>
                      <p className="mb-1.5 text-xs text-ink-muted">{group.hint}</p>
                      <div className="divide-y divide-line rounded-lg border border-line">
                        {rows.map(b => {
                          const ref = refOf(b);
                          const restorable = isRestorable(b);
                          return (
                            <div key={ref} className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
                              <div className="min-w-0">
                                <div>{formatDateTime(b.created_at)}</div>
                                <div className="truncate font-mono text-2xs text-ink-muted">{b.name}</div>
                                {/\.db$/i.test(b.name) && (
                                  <div className="text-2xs text-ink-muted">Database only (older format)</div>
                                )}
                              </div>
                              <div className="flex shrink-0 items-center gap-3">
                                <span className="font-mono text-body-sm text-ink-muted">
                                  {formatBytes(b.size_bytes)}
                                </span>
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
                })}
              </div>
            </details>
          )}
        </div>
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
