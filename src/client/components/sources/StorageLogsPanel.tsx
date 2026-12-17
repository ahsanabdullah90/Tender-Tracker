import { useState } from 'react';
import { ChevronDown, Download, FileText, RotateCw } from 'lucide-react';
import type { SessionLogMeta } from '../../../shared/types';
import { Button, Chip, Dialog } from '../../ui';
import { BackupsSection } from './BackupsSection';
import { apiJson, apiMutate } from '../../utils/apiClient';
import { formatBytes, formatDateTime } from '../../utils/format';
import { BackupEntry, DataSection, StorageSummary, SETTINGS_SECTIONS_CLASS } from './shared';
import { asErrorLike } from '../../../shared/errors.js';

interface StorageLogsPanelProps {
  storage: StorageSummary | null;
  backups: BackupEntry[];
  sessionLogs: SessionLogMeta[];
  onMessage: (msg: string) => void;
  onReload: () => Promise<void>;
}

/** Settings panel for dossier retention, backups and session execution logs (resets live in DangerZonePanel). */
export function StorageLogsPanel({ storage, backups, sessionLogs, onMessage, onReload }: StorageLogsPanelProps) {
  const [selectedLog, setSelectedLog] = useState<{ filename: string; content: string } | null>(null);
  const [loadingLog, setLoadingLog] = useState(false);
  const [pruning, setPruning] = useState(false);
  const [retentionSaving, setRetentionSaving] = useState(false);
  const [retentionRunning, setRetentionRunning] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [busyJobId, setBusyJobId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'prune' | null>(null);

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
    if (pruning) return;
    setConfirm(null);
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

  const prune = async () => {
    if (pruning) return;
    setPruning(true);
    try {
      const r = await apiMutate<{ tenders: number; freed_bytes: number }>('/api/dossiers/prune-passed', 'POST');
      onMessage(
        `Deleted files for ${r.tenders} passed ${r.tenders === 1 ? 'tender' : 'tenders'} and freed ${formatBytes(r.freed_bytes)}.`
      );
      setConfirm(null);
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

  const autoCleanEnabled = Boolean(storage?.retention?.enabled);

  return (
    <>
      <div className={SETTINGS_SECTIONS_CLASS}>
        <DataSection
          title="Saved documents & automatic clean-up"
          description="Downloaded tender files live on disk. Automatic clean-up removes files from tenders you passed and clears expired tenders you never reviewed."
        >
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface-2/60 p-4">
              <div className="space-y-1">
                <div className="text-xs font-semibold text-ink-muted">Storage used</div>
                <div className="text-sm font-semibold text-ink">
                  {storage
                    ? `${formatBytes(storage.total_bytes)} used across ${storage.tenders_with_documents} ${storage.tenders_with_documents === 1 ? 'tender' : 'tenders'}`
                    : 'Checking…'}
                </div>
                {storage && storage.passed_bytes > 0 && (
                  <div className="text-xs text-ink-muted">
                    {formatBytes(storage.passed_bytes)} from passed tenders waiting for clean-up
                  </div>
                )}
              </div>

              {storage?.retention && (
                <div className="flex items-center gap-2">
                  <Chip tone={autoCleanEnabled ? 'ok' : 'neutral'}>
                    {autoCleanEnabled ? 'Auto clean-up ON' : 'Auto clean-up OFF'}
                  </Chip>
                </div>
              )}
            </div>

            {storage?.retention && (
              <div className="space-y-1.5">
                <label className="flex cursor-pointer items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={autoCleanEnabled}
                    onChange={e => void saveRetentionSettings({ autoClean: e.target.checked })}
                    disabled={retentionSaving}
                    className="h-4 w-4 accent-[var(--accent)]"
                  />
                  <span>Enable background automatic cleanup (runs every 5 minutes)</span>
                </label>
                <p className="text-xs text-ink-muted pl-6">
                  Passed tenders have their files removed 2 minutes after passing (records stay for 10 days after
                  closing). Unreviewed closed tenders are removed after the deadline grace period.
                </p>
              </div>
            )}

            <details className="group rounded-lg border border-line">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-lg px-4 py-3 text-sm font-semibold text-ink select-none hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
                <span className="flex flex-wrap items-center gap-2">
                  <span>Details &amp; maintenance</span>
                  {failedJobs.length > 0 && (
                    <Chip tone="warn">
                      {failedJobs.length} failed {failedJobs.length === 1 ? 'download' : 'downloads'}
                    </Chip>
                  )}
                </span>
                <ChevronDown
                  className="h-4 w-4 shrink-0 text-ink-muted transition-transform group-open:rotate-180"
                  aria-hidden="true"
                />
              </summary>

              <div className="space-y-5 border-t border-line p-4">
                {storage?.retention && (
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-ink-muted">Clean-up queue</div>
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                      <div className="rounded-lg bg-surface-2 p-2.5">
                        <div className="text-xs text-ink-muted">Passed, waiting to slim</div>
                        <div className="mt-0.5 font-mono text-sm font-bold">
                          {storage.retention.pendingSlimCount ?? 0}
                        </div>
                      </div>
                      <div className="rounded-lg bg-surface-2 p-2.5">
                        <div className="text-xs text-ink-muted">Expired, never reviewed</div>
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
                        <div className="text-xs text-ink-muted">Waiting for scope</div>
                        <div className="mt-0.5 font-mono text-sm font-bold">
                          {storage.retention.awaitingScopeCount ?? storage.awaiting_scope_count ?? 0}
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                <div className="space-y-2">
                  <div className="text-xs font-semibold text-ink-muted">Manual maintenance</div>
                  <div className="flex flex-wrap items-center gap-3">
                    {storage?.retention && (
                      <Button onClick={() => void runRetentionCleanup()} disabled={retentionRunning}>
                        <RotateCw className={`h-4 w-4 ${retentionRunning ? 'animate-spin' : ''}`} />
                        {retentionRunning ? 'Running cleanup…' : 'Run retention cleanup now'}
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      onClick={() => void runReconcileFiles()}
                      disabled={reconciling}
                      title="Audit disk files against cached_dossiers, prune orphan folders, and clean old trash"
                    >
                      <FileText className="h-4 w-4" />
                      {reconciling ? 'Reconciling…' : 'Reconcile files on disk'}
                    </Button>
                    <Button onClick={() => setConfirm('prune')} disabled={!storage || storage.passed_bytes === 0}>
                      Delete files for passed tenders
                      {storage && storage.passed_bytes > 0 ? ` (${formatBytes(storage.passed_bytes)})` : ''}
                    </Button>
                  </div>
                </div>

                <div className="space-y-2">
                  <div>
                    <div className="text-xs font-semibold text-ink-muted">Failed document downloads</div>
                    <p className="text-xs text-ink-muted">
                      Downloads that exhausted automatic retries. Re-queue or dismiss them individually.
                    </p>
                  </div>
                  {failedJobs.length === 0 ? (
                    <div className="rounded-lg border border-line px-4 py-3 text-xs text-ink-muted">
                      No failed document downloads.
                    </div>
                  ) : (
                    <div className="divide-y divide-line rounded-lg border border-line">
                      {failedJobs.map(job => (
                        <div
                          key={job.id}
                          className="flex flex-wrap items-start justify-between gap-3 px-4 py-3 text-xs"
                        >
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="font-semibold text-ink">
                              {job.tender_title}
                              {job.portal_name && (
                                <span className="ml-2 font-normal text-ink-muted">({job.portal_name})</span>
                              )}
                            </div>
                            <div className="truncate font-mono text-2xs text-ink-muted" title={job.doc_url}>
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
                </div>

                <div className="space-y-2">
                  <div>
                    <div className="text-xs font-semibold text-ink-muted">Recent scan logs</div>
                    <p className="text-xs text-ink-muted">
                      Console outputs, API requests, and crawler errors from the last 3 sessions for troubleshooting.
                    </p>
                  </div>
                  <div className="divide-y divide-line rounded-lg border border-line">
                    {sessionLogs.length === 0 ? (
                      <div className="px-4 py-3 text-xs text-ink-muted">No session logs recorded yet.</div>
                    ) : (
                      sessionLogs.map(log => (
                        <div
                          key={log.filename}
                          className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5"
                        >
                          <div className="flex items-center gap-2">
                            <FileText className="h-4 w-4 shrink-0 text-ink-muted" />
                            <div>
                              <div className="flex items-center gap-2 font-mono text-body-sm font-medium">
                                <span>{log.filename}</span>
                                {log.isCurrent ? <Chip tone="ok">Current run</Chip> : <Chip>Earlier run</Chip>}
                                {Boolean(log.errorCount && log.errorCount > 0) && (
                                  <Chip tone="warn">{log.errorCount} Errors</Chip>
                                )}
                              </div>
                              <div className="text-xs text-ink-muted">
                                {formatDateTime(log.createdAt)} · {formatBytes(log.sizeBytes)}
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
                </div>
              </div>
            </details>
          </div>
        </DataSection>

        <BackupsSection
          backups={backups}
          status={storage?.backup_status ?? null}
          onMessage={onMessage}
          onReload={onReload}
        />
      </div>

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
        open={Boolean(selectedLog)}
        size="xl"
        onClose={() => setSelectedLog(null)}
        title={selectedLog ? `Scan log: ${selectedLog.filename}` : 'Scan log'}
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
