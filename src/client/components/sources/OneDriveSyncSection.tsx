import { useCallback, useEffect, useState } from 'react';
import { CloudDownload, CloudUpload, FolderOpen, FolderSearch, RefreshCw } from 'lucide-react';
import type { BrowseFolderResult } from '../../../shared/bidFolderTypes';
import type { OneDriveSyncPullResult, OneDriveSyncPushResult, OneDriveSyncStatus } from '../../../shared/types';
import { Button, Chip, Dialog, FIELD_INPUT_CLASS } from '../../ui';
import { Notice } from '../../ui/panels';
import { apiJson, apiMutate } from '../../utils/apiClient';
import { formatBytes, formatDateTime } from '../../utils/format';
import { otherPcWarning } from '../app/SyncStartupNotice';
import { markLocalRestore } from '../../utils/restoreSignal';
import { asErrorLike } from '../../../shared/errors.js';
import { DataSection, Field } from './shared';

/** Settings: OneDrive machine-to-machine compact snapshot Push/Pull sync (Phase 0B). */
export function OneDriveSyncSection({
  active = true,
  onMessage,
  onReload
}: {
  active?: boolean;
  onMessage: (msg: string) => void;
  onReload?: () => Promise<void>;
}) {
  const [status, setStatus] = useState<OneDriveSyncStatus | null>(null);
  const [syncDirInput, setSyncDirInput] = useState('');
  const [busy, setBusy] = useState<'load' | 'push' | 'pull' | 'settings' | null>(null);
  const [confirmPull, setConfirmPull] = useState<'local_changes' | 'older_snapshot' | false>(false);
  const [confirmPush, setConfirmPush] = useState<string | null>(null);
  const [needsReload, setNeedsReload] = useState(false);

  const applyStatus = useCallback((next: OneDriveSyncStatus) => {
    setStatus(next);
    setSyncDirInput(next.syncDir ?? '');
  }, []);

  const load = useCallback(async () => {
    setBusy('load');
    try {
      applyStatus(await apiJson<OneDriveSyncStatus>('/api/sync/onedrive/status'));
    } catch (errCaught) {
      onMessage(asErrorLike(errCaught).message || 'Could not check OneDrive sync status.');
    } finally {
      setBusy(null);
    }
  }, [applyStatus, onMessage]);

  useEffect(() => {
    if (!active) return;
    // oxlint-disable-next-line react/set-state-in-effect -- async fetch syncs with the API; state is set after await
    void load();
  }, [active, load]);

  // A newer push from the other PC, with nothing of this PC's to lose: pull it before anything is pushed.
  const pullFirst = Boolean(status?.updateAvailable && !status.bothChanged);

  const handlePush = async (force = false) => {
    setBusy('push');
    try {
      const res = await apiMutate<OneDriveSyncPushResult>('/api/sync/onedrive/push', 'POST', { force });
      setConfirmPush(null);
      applyStatus(res.status);
      onMessage(`Pushed snapshot (${res.manifest.tenderCount} tenders, ${formatBytes(res.sizeBytes)}) to OneDrive.`);
    } catch (errCaught) {
      const err = errCaught as { status?: number; data?: { code?: string } };
      if (!force && err?.status === 409 && err?.data?.code === 'SYNC_REMOTE_NEWER') {
        setConfirmPush(asErrorLike(errCaught).message);
      } else {
        onMessage(asErrorLike(errCaught).message || 'Failed to push snapshot to OneDrive.');
      }
    } finally {
      setBusy(null);
    }
  };

  const runPull = async (force: boolean) => {
    setBusy('pull');
    try {
      markLocalRestore();
      const res = await apiMutate<OneDriveSyncPullResult>('/api/sync/onedrive/pull', 'POST', { force });
      setConfirmPull(false);
      applyStatus(res.status);
      setNeedsReload(true);
      onMessage(
        `Pulled snapshot from ${res.manifest.hostname} (${res.manifest.tenderCount} tenders). Safety copy: ${res.restore?.safetyBackup ?? 'saved'}.`
      );
      await onReload?.();
    } catch (errCaught) {
      const err = errCaught as {
        status?: number;
        data?: { needsConfirmation?: boolean; confirmReason?: 'local_changes' | 'older_snapshot' };
        message?: string;
      };
      if (!force && (err?.status === 409 || err?.data?.needsConfirmation)) {
        setConfirmPull(err?.data?.confirmReason ?? 'local_changes');
      } else {
        onMessage(asErrorLike(errCaught).message || 'Failed to pull snapshot from OneDrive.');
      }
    } finally {
      setBusy(null);
    }
  };

  const handleToggleAutoPush = async (checked: boolean) => {
    setBusy('settings');
    try {
      applyStatus(
        await apiMutate<OneDriveSyncStatus>('/api/sync/onedrive/settings', 'PUT', { autoPushOnScan: checked })
      );
      onMessage(checked ? 'Auto-push after scans is on.' : 'Auto-push after scans is off.');
    } catch (errCaught) {
      onMessage(asErrorLike(errCaught).message || 'Could not save OneDrive sync setting.');
    } finally {
      setBusy(null);
    }
  };

  const handleSaveSyncDir = async (nextDir: string) => {
    setBusy('settings');
    try {
      applyStatus(await apiMutate<OneDriveSyncStatus>('/api/sync/onedrive/settings', 'PUT', { syncDir: nextDir }));
      onMessage(nextDir.trim() ? 'Sync folder location saved.' : 'Sync folder reset to default OneDrive location.');
    } catch (errCaught) {
      onMessage(asErrorLike(errCaught).message || 'Could not save Sync folder location.');
    } finally {
      setBusy(null);
    }
  };

  const handleBrowseSyncDir = async () => {
    setBusy('settings');
    try {
      const picked = await apiMutate<BrowseFolderResult>('/api/sync/onedrive/browse', 'POST');
      if (picked.unsupported) {
        onMessage('Folder picker is only available on Windows. Type the path directly instead.');
        return;
      }
      if (!picked.cancelled && picked.path) {
        setSyncDirInput(picked.path);
        applyStatus(
          await apiMutate<OneDriveSyncStatus>('/api/sync/onedrive/settings', 'PUT', { syncDir: picked.path })
        );
        onMessage('Sync folder location saved.');
      }
    } catch (errCaught) {
      onMessage(asErrorLike(errCaught).message || 'Could not open folder picker.');
    } finally {
      setBusy(null);
    }
  };

  const handleOpenSyncFolder = async () => {
    setBusy('settings');
    try {
      await apiMutate<{ success: boolean }>('/api/sync/onedrive/open-folder', 'POST');
    } catch (errCaught) {
      onMessage(asErrorLike(errCaught).message || 'Could not open the Sync folder.');
    } finally {
      setBusy(null);
    }
  };

  if (!status) return null;
  const syncDirDirty = syncDirInput.trim() !== (status.syncDir ?? '').trim();

  return (
    <>
      <DataSection
        title="OneDrive machine sync"
        description="Sync tenders, fit scores, summaries, alerts, Firm Vault, and proposal drafts between PCs via atomic compact snapshots in OneDrive. Each PC keeps its own API keys and portal logins. Tender documents are not copied: after a Pull they are listed as being on the other PC until they are downloaded here."
      >
        <div className="space-y-4">
          {needsReload && (
            <Notice tone="ok" onDismiss={() => setNeedsReload(false)}>
              <span className="flex flex-wrap items-center gap-3">
                <span>Pulled snapshot from OneDrive. Reload the window to load the synced tenders and settings.</span>
                <Button size="sm" variant="primary" onClick={() => window.location.reload()}>
                  Reload now
                </Button>
              </span>
            </Notice>
          )}

          <div className="flex flex-wrap items-center gap-2 text-xs">
            {!status.available ? (
              <Chip tone="danger">Unavailable: {status.reason}</Chip>
            ) : status.updateAvailable && status.remoteManifest ? (
              <Chip tone="warn">Update available from {status.remoteManifest.hostname}</Chip>
            ) : (
              <Chip tone="ok">Ready</Chip>
            )}
            <Chip tone="neutral">This PC: {status.hostname}</Chip>
            {!status.lastPushAt && !status.lastPullAt ? (
              <Chip tone="neutral">Not synced yet</Chip>
            ) : (
              status.localChangesSinceSync && <Chip tone="warn">Local changes since last sync</Chip>
            )}
          </div>

          {status.otherPcOpen && <Notice tone="warn">{otherPcWarning(status.otherPcOpen)}</Notice>}
          {status.bothChanged && status.remoteManifest && (
            <Notice tone="warn">
              Both this PC and {status.remoteManifest.hostname} have unsynced changes. Pull to replace local data (after
              a safety backup), or Push to replace the OneDrive snapshot.
            </Notice>
          )}
          {status.pushWouldReplaceNewer && status.remoteManifest && !status.bothChanged && (
            <Notice tone="warn">
              {status.remoteManifest.hostname} pushed a newer snapshot that this PC has not pulled.{' '}
              {status.autoPushOnScan ? 'Auto-push is paused until you pull it. ' : ''}
              {pullFirst
                ? 'Pull it before you work; Push is off until you do.'
                : 'A manual push asks before it replaces that snapshot.'}
            </Notice>
          )}
          {status.bidFoldersOnOtherPc && (
            <Notice tone="info">
              OneDrive bid folders run on {status.bidFoldersOnOtherPc}. They run on one PC only, so a second PC asks
              before it turns them on.
            </Notice>
          )}

          <Field
            label="Sync folder"
            hint="Machine-local folder for compact sync snapshots. Leave blank to use the default OneDrive folder; each PC keeps its own path."
          >
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={syncDirInput}
                onChange={e => setSyncDirInput(e.target.value)}
                spellCheck={false}
                className={`${FIELD_INPUT_CLASS} min-w-0 flex-1 font-mono`}
              />
              <Button size="sm" variant="secondary" disabled={busy !== null} onClick={() => void handleBrowseSyncDir()}>
                <FolderSearch aria-hidden="true" className="h-3.5 w-3.5" /> Browse…
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={busy !== null || !status.syncDir || status.syncDirExists === false}
                onClick={() => void handleOpenSyncFolder()}
              >
                <FolderOpen aria-hidden="true" className="h-3.5 w-3.5" /> Open folder
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={busy !== null || !syncDirDirty}
                onClick={() => void handleSaveSyncDir(syncDirInput)}
              >
                Save location
              </Button>
            </div>
          </Field>

          <div className="grid gap-3 text-xs sm:grid-cols-3">
            <div className="rounded-lg bg-surface-2 p-2.5">
              <div className="text-ink-muted">Last pushed</div>
              <div className="mt-0.5 font-semibold text-ink">
                {status.lastPushAt ? formatDateTime(status.lastPushAt) : 'Never'}
              </div>
            </div>
            <div className="rounded-lg bg-surface-2 p-2.5">
              <div className="text-ink-muted">Last pulled</div>
              <div className="mt-0.5 font-semibold text-ink">
                {status.lastPullAt ? formatDateTime(status.lastPullAt) : 'Never'}
              </div>
            </div>
            <div className="rounded-lg bg-surface-2 p-2.5">
              <div className="text-ink-muted">Snapshots in OneDrive</div>
              <div className="mt-0.5 font-semibold text-ink">
                {status.rollbackCount > 0 ? '1 kept (single copy)' : 'None yet'}
              </div>
            </div>
          </div>

          {status.remoteManifest && (
            <div
              className="rounded-lg border border-line bg-surface-2/60 p-3 text-xs"
              data-testid="onedrive-remote-manifest"
            >
              <div className="font-semibold text-ink">
                Latest OneDrive snapshot from {status.remoteManifest.hostname}
              </div>
              <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-ink-muted">
                <span>Published: {formatDateTime(status.remoteManifest.publishedAt)}</span>
                <span>Tenders: {status.remoteManifest.tenderCount}</span>
                <span>Active pipeline: {status.remoteManifest.activePipelineCount}</span>
                <span>Vault cards: {status.remoteManifest.vaultCardCount}</span>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              size="sm"
              disabled={busy !== null || !status.available || pullFirst}
              onClick={() => void handlePush()}
            >
              <CloudUpload aria-hidden="true" className="h-3.5 w-3.5" />
              {busy === 'push' ? 'Pushing…' : 'Push snapshot to OneDrive'}
            </Button>
            <Button
              size="sm"
              disabled={busy !== null || !status.available || !status.remoteManifest}
              onClick={() => (status.localChangesSinceSync ? setConfirmPull('local_changes') : void runPull(false))}
            >
              <CloudDownload aria-hidden="true" className="h-3.5 w-3.5" />
              {busy === 'pull' ? 'Pulling…' : 'Pull latest from OneDrive'}
            </Button>
            <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => void load()}>
              <RefreshCw
                aria-hidden="true"
                className={`h-3.5 w-3.5 ${busy === 'load' ? 'motion-safe:animate-spin' : ''}`}
              />
              Check now
            </Button>
          </div>

          <label className="flex cursor-pointer items-center gap-2.5 text-sm font-medium">
            <input
              type="checkbox"
              checked={status.autoPushOnScan}
              disabled={busy !== null}
              onChange={e => void handleToggleAutoPush(e.target.checked)}
              className="h-4 w-4 cursor-pointer accent-[var(--color-accent)]"
            />
            <span>Auto-push snapshot to OneDrive after scans finish</span>
          </label>

          <p className="text-xs text-ink-muted">
            Sync runs automatically on launch (pulling when OneDrive is newer and this PC is unchanged) and on close
            (pushing local changes when safe). Only one snapshot copy is kept in OneDrive; as a last resort, you can
            restore an earlier copy from <strong className="font-semibold text-ink">OneDrive version history</strong>.
          </p>
        </div>
      </DataSection>

      <Dialog
        open={confirmPush !== null}
        size="md"
        onClose={() => {
          if (busy !== 'push') setConfirmPush(null);
        }}
        title="Replace the other PC's snapshot?"
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmPush(null)} disabled={busy === 'push'}>
              Cancel
            </Button>
            <Button variant="primary" onClick={() => void handlePush(true)} disabled={busy === 'push'}>
              {busy === 'push' ? 'Pushing…' : 'Push & replace'}
            </Button>
          </>
        }
      >
        <p className="text-xs text-ink-muted">
          {confirmPush} Pushing now makes this PC&apos;s data the single snapshot in OneDrive; as a last resort, an
          earlier copy can be recovered from OneDrive version history.
        </p>
      </Dialog>

      <Dialog
        open={confirmPull !== false}
        size="md"
        onClose={() => {
          if (busy !== 'pull') setConfirmPull(false);
        }}
        title="Replace local data with OneDrive snapshot?"
        subtitle={
          status.remoteManifest
            ? `From ${status.remoteManifest.hostname} (${formatDateTime(status.remoteManifest.publishedAt)})`
            : undefined
        }
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmPull(false)} disabled={busy === 'pull'}>
              Cancel
            </Button>
            <Button variant="primary" onClick={() => void runPull(true)} disabled={busy === 'pull'}>
              {busy === 'pull' ? 'Pulling…' : 'Pull & replace local data'}
            </Button>
          </>
        }
      >
        <p className="text-xs text-ink-muted">
          {confirmPull === 'older_snapshot'
            ? 'This snapshot is older than the last one this PC pushed, so pulling it brings older work back. '
            : 'This PC has newer local changes since the last sync. '}
          Pulling will save a <strong className="font-semibold text-ink">pre-sync</strong> safety backup first, restore
          the OneDrive snapshot, rebuild the search index, and keep your local API keys and portal logins intact.
        </p>
      </Dialog>
    </>
  );
}
