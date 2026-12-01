import { useState } from 'react';
import { Download, FileText, RotateCw } from 'lucide-react';
import type { SessionLogMeta } from '../../../shared/types';
import { Button, Chip, Dialog, FIELD_INPUT_CLASS } from '../../ui';
import { apiJson, apiMutate } from '../../utils/apiClient';
import { formatBytes } from '../../utils/format';
import { BackupEntry, DataSection, StorageSummary } from './shared';
import { asErrorLike } from '../../../shared/errors.js';

interface StorageLogsPanelProps {
  storage: StorageSummary | null;
  backups: BackupEntry[];
  sessionLogs: SessionLogMeta[];
  onClearInbox: () => void;
  onEraseAll: () => void;
  onMessage: (msg: string) => void;
  onReload: () => Promise<void>;
}

/** Settings panel for dossier retention, backups, session execution logs, and destructive resets. */
export function StorageLogsPanel({
  storage,
  backups,
  sessionLogs,
  onClearInbox,
  onEraseAll,
  onMessage,
  onReload
}: StorageLogsPanelProps) {
  const [selectedLog, setSelectedLog] = useState<{ filename: string; content: string } | null>(null);
  const [loadingLog, setLoadingLog] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pruning, setPruning] = useState(false);
  const [dangerBusy, setDangerBusy] = useState(false);
  const [retentionSaving, setRetentionSaving] = useState(false);
  const [retentionRunning, setRetentionRunning] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [busyJobId, setBusyJobId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'inbox' | 'prune' | 'erase' | null>(null);
  const [typed, setTyped] = useState('');

  const failedJobs = storage?.failed_doc_jobs ?? [];

  const handleRetryFailedJob = async (jobId: string) => {
    setBusyJobId(jobId);
    try {
      await apiMutate(`/api/system/ingest-jobs/${encodeURIComponent(jobId)}/retry`, 'POST');
      onMessage('Queued failed document download for retry.');
      await onReload();
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      onMessage(err?.message || 'Could not retry failed document job.');
    } finally {
      setBusyJobId(null);
    }
  };

  const handleDismissFailedJob = async (jobId: string) => {
    setBusyJobId(jobId);
    try {
      await apiMutate(`/api/system/ingest-jobs/${encodeURIComponent(jobId)}`, 'DELETE');
      onMessage('Dismissed failed document job.');
      await onReload();
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      onMessage(err?.message || 'Could not dismiss failed document job.');
    } finally {
      setBusyJobId(null);
    }
  };

  const closeConfirm = () => {
    if (pruning || dangerBusy) return;
    setConfirm(null);
    setTyped('');
  };

  const viewLog = async (filename: string) => {
    setLoadingLog(true);
    try {
      const data = await apiJson<{ filename: string; content: string }>(
        `/api/system/logs/${encodeURIComponent(filename)}`
      );
      setSelectedLog(data);
    } catch (err) {
      const isHttpError = (err as { name?: string } | null)?.name === 'ApiError';
      onMessage(isHttpError ? 'Could not load session log content.' : 'Failed to fetch session log.');
    } finally {
      setLoadingLog(false);
    }
  };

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

  const prune = async () => {
    if (pruning) return;
    setPruning(true);
    try {
      const r = await apiMutate<{ tenders: number; freed_bytes: number }>('/api/dossiers/prune-passed', 'POST');
      onMessage(
        `Deleted files for ${r.tenders} passed ${r.tenders === 1 ? 'tender' : 'tenders'} and freed ${formatBytes(r.freed_bytes)}.`
      );
      setConfirm(null);
      setTyped('');
      await onReload();
    } catch {
      onMessage('Could not delete the files.');
    } finally {
      setPruning(false);
    }
  };

  const saveRetentionSettings = async (newSettings: { autoClean: boolean }) => {
    setRetentionSaving(true);
    try {
      await apiMutate('/api/system/retention/settings', 'POST', newSettings);
      onMessage('Retention settings saved.');
      void onReload();
    } catch (err) {
      const isHttpError = (err as { name?: string } | null)?.name === 'ApiError';
      onMessage(isHttpError ? 'Failed to save retention settings.' : 'Error updating retention settings.');
    } finally {
      setRetentionSaving(false);
    }
  };

  const runRetentionCleanup = async () => {
    setRetentionRunning(true);
    try {
      const data = await apiMutate<{
        slimmedCount?: number;
        expiredDeletedCount?: number;
        passedRetiredCount?: number;
      }>('/api/system/retention/run', 'POST');
      onMessage(
        `Retention cycle complete: slimmed ${data.slimmedCount ?? 0} passed tenders, deleted ${data.expiredDeletedCount ?? 0} expired unreviewed tenders, and purged ${data.passedRetiredCount ?? 0} aged-out records.`
      );
      void onReload();
    } catch (err) {
      const isHttpError = (err as { name?: string } | null)?.name === 'ApiError';
      onMessage(isHttpError ? 'Failed to execute retention cycle.' : 'Error executing retention cycle.');
    } finally {
      setRetentionRunning(false);
    }
  };

  const runReconcileFiles = async () => {
    setReconciling(true);
    try {
      const data = await apiMutate<{
        orphanFoldersCount?: number;
        missingFilesRemovedFromTenders?: number;
        trashCleanedBytes?: number;
      }>('/api/system/dossiers/reconcile', 'POST');
      onMessage(
        `File reconciliation complete: removed ${data.orphanFoldersCount ?? 0} orphan folders, pruned ${data.missingFilesRemovedFromTenders ?? 0} missing DB records, cleaned ${formatBytes(data.trashCleanedBytes ?? 0)} of old trash.`
      );
      void onReload();
    } catch (err) {
      const isHttpError = (err as { name?: string } | null)?.name === 'ApiError';
      onMessage(isHttpError ? 'Failed to reconcile dossier files.' : 'Error reconciling dossier files.');
    } finally {
      setReconciling(false);
    }
  };

  return (
    <>
      <div className="space-y-4">
        <DataSection
          title="Saved documents"
          description={
            storage
              ? `${formatBytes(storage.total_bytes)} used across ${storage.tenders_with_documents} tenders.`
              : 'Checking…'
          }
        >
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <Button onClick={() => setConfirm('prune')} disabled={!storage || storage.passed_bytes === 0}>
                Delete files for passed tenders
                {storage && storage.passed_bytes > 0 ? ` (${formatBytes(storage.passed_bytes)})` : ''}
              </Button>
              <Button
                variant="ghost"
                onClick={() => void runReconcileFiles()}
                disabled={reconciling}
                title="Audit disk files against cached_dossiers, prune orphan folders, and clean old trash"
              >
                <FileText className="h-4 w-4" />
                {reconciling ? 'Reconciling…' : 'Reconcile files on disk'}
              </Button>
            </div>

            {storage?.retention && (
              <div className="rounded-lg border border-line p-4 space-y-3">
                <div className="font-semibold text-sm">Automated Retention & Cleanup Policy</div>
                <p className="text-xs text-ink-muted">
                  Passed tenders are slimmed 2 minutes after passing (purging dossier files while keeping pipeline
                  records for 10 days post-closing). Unreviewed closed opportunities are automatically cleaned after the
                  deadline grace period. Backups are retained for 15 days.
                </p>

                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 pt-2">
                  <div className="rounded-lg bg-surface-2 p-2.5">
                    <div className="text-xs text-ink-muted">Pending Passed Slim</div>
                    <div className="mt-0.5 font-mono text-sm font-bold">{storage.retention.pendingSlimCount ?? 0}</div>
                  </div>
                  <div className="rounded-lg bg-surface-2 p-2.5">
                    <div className="text-xs text-ink-muted">Expired Unreviewed</div>
                    <div className="mt-0.5 font-mono text-sm font-bold">
                      {storage.retention.expiredUnreviewedCount ?? 0}
                    </div>
                  </div>
                  <div className="rounded-lg bg-surface-2 p-2.5">
                    <div className="text-xs text-ink-muted">Aged-out Passed</div>
                    <div className="mt-0.5 font-mono text-sm font-bold">
                      {storage.retention.agedOutPassedCount ?? 0}
                    </div>
                  </div>
                  <div className="rounded-lg bg-surface-2 p-2.5">
                    <div className="text-xs text-ink-muted">Awaiting Scope</div>
                    <div className="mt-0.5 font-mono text-sm font-bold">
                      {storage.retention.awaitingScopeCount ?? storage.awaiting_scope_count ?? 0}
                    </div>
                  </div>
                </div>

                <div className="pt-2">
                  <label className="flex cursor-pointer items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={Boolean(storage.retention.enabled)}
                      onChange={e => void saveRetentionSettings({ autoClean: e.target.checked })}
                      disabled={retentionSaving}
                      className="h-4 w-4 accent-[var(--accent)]"
                    />
                    <span>Enable background automatic cleanup (runs every 5 minutes)</span>
                  </label>
                </div>

                <div className="pt-2">
                  <Button onClick={() => void runRetentionCleanup()} disabled={retentionRunning}>
                    <RotateCw className={`h-4 w-4 ${retentionRunning ? 'animate-spin' : ''}`} />
                    {retentionRunning ? 'Running cleanup…' : 'Run retention cleanup now'}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </DataSection>

        <DataSection
          title="Backups"
          description="A backup is made automatically every day. Backups older than 15 days are removed."
        >
          <Button onClick={backUp} disabled={busy}>
            {busy ? 'Backing up…' : 'Back up now'}
          </Button>
          <div className="mt-4 divide-y divide-line rounded-lg border border-line">
            {backups.length === 0 ? (
              <div className="px-4 py-3 text-ink-muted">No backups yet.</div>
            ) : (
              backups.map(b => (
                <div key={b.name} className="flex items-center justify-between gap-3 px-4 py-2.5">
                  <div className="min-w-0">
                    <div>
                      {new Date(b.created_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}
                    </div>
                    <div className="truncate font-mono text-[11px] text-ink-muted">{b.name}</div>
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    <span className="font-mono text-[13px] text-ink-muted">{formatBytes(b.size_bytes)}</span>
                    <a
                      href={`/api/backups/${encodeURIComponent(b.name)}/download`}
                      aria-label={`Download ${b.name}`}
                      className="inline-flex h-7 items-center gap-1 rounded border border-line bg-surface px-2 text-xs font-semibold hover:bg-surface-2"
                    >
                      <Download className="h-3 w-3" /> Download
                    </a>
                  </div>
                </div>
              ))
            )}
          </div>
        </DataSection>

        <DataSection
          title="Failed Document Downloads"
          description="Inspect document ingest jobs that exhausted automatic retries and re-queue or dismiss them individually."
        >
          {failedJobs.length === 0 ? (
            <div className="rounded-lg border border-line px-4 py-3 text-xs text-ink-muted">
              No failed document downloads.
            </div>
          ) : (
            <div className="divide-y divide-line rounded-lg border border-line">
              {failedJobs.map(job => (
                <div key={job.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3 text-xs">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="font-semibold text-ink">
                      {job.tender_title}
                      {job.portal_name && <span className="ml-2 font-normal text-ink-muted">({job.portal_name})</span>}
                    </div>
                    <div className="truncate font-mono text-[11px] text-ink-muted" title={job.doc_url}>
                      {job.doc_label ? `${job.doc_label} · ` : ''}
                      {job.doc_url}
                    </div>
                    <div className="text-danger">
                      {job.last_error || 'Download failed'} · Attempts: {job.attempts}/{job.max_attempts}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busyJobId === job.id}
                      onClick={() => void handleRetryFailedJob(job.id)}
                    >
                      {busyJobId === job.id ? 'Retrying…' : 'Retry'}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busyJobId === job.id}
                      onClick={() => void handleDismissFailedJob(job.id)}
                    >
                      Dismiss
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </DataSection>

        <DataSection
          title="Session Execution Logs (Last 3 Runs)"
          description="Preserves full terminal console outputs, API requests, and crawler errors for the last 3 sessions to enable easy troubleshooting."
        >
          <div className="divide-y divide-line rounded-lg border border-line">
            {sessionLogs.length === 0 ? (
              <div className="px-4 py-3 text-ink-muted">No session logs recorded yet.</div>
            ) : (
              sessionLogs.map(log => (
                <div key={log.filename} className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
                  <div className="flex items-center gap-2">
                    <FileText className="h-4 w-4 text-ink-muted shrink-0" />
                    <div>
                      <div className="flex items-center gap-2 font-mono text-[13px] font-medium">
                        <span>{log.filename}</span>
                        {log.isCurrent ? <Chip tone="ok">Active Session</Chip> : <Chip>Past Session</Chip>}
                        {Boolean(log.errorCount && log.errorCount > 0) && (
                          <Chip tone="warn">{log.errorCount} Errors</Chip>
                        )}
                      </div>
                      <div className="text-xs text-ink-muted">
                        {new Date(log.createdAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })} ·{' '}
                        {formatBytes(log.sizeBytes)}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button size="sm" onClick={() => void viewLog(log.filename)} disabled={loadingLog}>
                      View
                    </Button>
                    <Button
                      size="sm"
                      onClick={() => {
                        window.location.href = `/api/system/logs/${encodeURIComponent(log.filename)}?download=true`;
                      }}
                    >
                      <Download className="h-3.5 w-3.5" /> Download
                    </Button>
                  </div>
                </div>
              ))
            )}
          </div>
        </DataSection>

        <section className="rounded-xl border border-danger p-5">
          <h2 className="text-base font-bold text-danger">Danger zone</h2>
          <div className="mt-4 space-y-4">
            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="font-semibold">Clear Inbox</div>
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
      </div>

      <Dialog
        open={confirm === 'inbox'}
        onClose={closeConfirm}
        title="Clear the Inbox?"
        footer={
          <>
            <Button onClick={closeConfirm} disabled={dangerBusy}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={dangerBusy}
              onClick={async () => {
                setDangerBusy(true);
                try {
                  await onClearInbox();
                  await onReload();
                  setConfirm(null);
                  setTyped('');
                  onMessage('Inbox cleared.');
                } catch {
                  onMessage('Could not clear the inbox.');
                } finally {
                  setDangerBusy(false);
                }
              }}
            >
              {dangerBusy ? 'Clearing…' : 'Clear Inbox'}
            </Button>
          </>
        }
      >
        <p>
          Unreviewed opportunities in the inbox will be cleared. Tenders in your pipeline and bookmarks are preserved.
        </p>
      </Dialog>

      <Dialog
        open={confirm === 'prune'}
        onClose={closeConfirm}
        title="Delete files for passed tenders?"
        footer={
          <>
            <Button onClick={closeConfirm} disabled={pruning}>
              Cancel
            </Button>
            <Button variant="danger" onClick={() => void prune()} disabled={pruning}>
              {pruning ? 'Deleting…' : 'Delete files'}
            </Button>
          </>
        }
      >
        <p>
          The saved documents for tenders you passed will be deleted. The tenders stay listed, and the originals remain
          on the portals.
        </p>
      </Dialog>

      <Dialog
        open={confirm === 'erase'}
        onClose={closeConfirm}
        title="Erase all data?"
        footer={
          <>
            <Button onClick={closeConfirm} disabled={dangerBusy}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={typed !== 'CLEAR' || dangerBusy}
              onClick={async () => {
                setDangerBusy(true);
                try {
                  await onEraseAll();
                  await onReload();
                  setConfirm(null);
                  setTyped('');
                  onMessage('All tender data erased.');
                } catch {
                  onMessage('Could not erase tender data.');
                } finally {
                  setDangerBusy(false);
                }
              }}
            >
              {dangerBusy ? 'Erasing…' : 'Erase everything'}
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

      <Dialog
        open={Boolean(selectedLog)}
        onClose={() => setSelectedLog(null)}
        title={selectedLog ? `Session Log: ${selectedLog.filename}` : 'Session Log'}
        footer={
          <div className="flex w-full items-center justify-between">
            {selectedLog && (
              <Button
                size="sm"
                onClick={() => {
                  window.location.href = `/api/system/logs/${encodeURIComponent(selectedLog.filename)}?download=true`;
                }}
              >
                <Download className="h-4 w-4" /> Download File
              </Button>
            )}
            <Button onClick={() => setSelectedLog(null)}>Close</Button>
          </div>
        }
      >
        {selectedLog && (
          <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-surface p-3 font-mono text-xs select-text text-ink">
            {selectedLog.content}
          </pre>
        )}
      </Dialog>
    </>
  );
}
