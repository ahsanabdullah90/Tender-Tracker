import { useCallback, useEffect, useState } from 'react';
import { CloudDownload, CloudUpload, RefreshCw } from 'lucide-react';
import type { OneDriveSyncPullResult, OneDriveSyncPushResult, OneDriveSyncStatus } from '../../../shared/types';
import { Button, Chip, Dialog } from '../../ui';
import { Notice } from '../../ui/panels';
import { apiJson, apiMutate } from '../../utils/apiClient';
import { formatBytes, formatDateTime } from '../../utils/format';
import { markLocalRestore } from '../../utils/restoreSignal';
import { asErrorLike } from '../../../shared/errors.js';
import { DataSection } from './shared';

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
  const [busy, setBusy] = useState<'load' | 'push' | 'pull' | 'settings' | null>(null);
  const [confirmPull, setConfirmPull] = useState(false);
  const [needsReload, setNeedsReload] = useState(false);

  const load = useCallback(async () => {
    setBusy('load');
    try {
      setStatus(await apiJson<OneDriveSyncStatus>('/api/sync/onedrive/status'));
    } catch (errCaught) {
      onMessage(asErrorLike(errCaught).message || 'Could not check OneDrive sync status.');
    } finally {
      setBusy(null);
    }
  }, [onMessage]);

  useEffect(() => {
    if (!active) return;
    // oxlint-disable-next-line react/set-state-in-effect -- async fetch syncs with the API; state is set after await
    void load();
  }, [active, load]);

  const handlePush = async () => {
    setBusy('push');
    try {
      const res = await apiMutate<OneDriveSyncPushResult>('/api/sync/onedrive/push', 'POST');
      setStatus(res.status);
      onMessage(`Pushed snapshot (${res.manifest.tenderCount} tenders, ${formatBytes(res.sizeBytes)}) to OneDrive.`);
    } catch (errCaught) {
      onMessage(asErrorLike(errCaught).message || 'Failed to push snapshot to OneDrive.');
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
      setStatus(res.status);
      setNeedsReload(true);
      onMessage(
        `Pulled snapshot from ${res.manifest.hostname} (${res.manifest.tenderCount} tenders). Safety copy: ${res.restore?.safetyBackup ?? 'saved'}.`
      );
      await onReload?.();
    } catch (errCaught) {
      const err = errCaught as { status?: number; data?: { needsConfirmation?: boolean }; message?: string };
      if (!force && (err?.status === 409 || err?.data?.needsConfirmation)) {
        setConfirmPull(true);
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
      setStatus(await apiMutate<OneDriveSyncStatus>('/api/sync/onedrive/settings', 'PUT', { autoPushOnScan: checked }));
      onMessage(checked ? 'Auto-push after scans is on.' : 'Auto-push after scans is off.');
    } catch (errCaught) {
      onMessage(asErrorLike(errCaught).message || 'Could not save OneDrive sync setting.');
    } finally {
      setBusy(null);
    }
  };

  if (!status) return null;

  return (
    <>
      <DataSection
        title="OneDrive machine sync"
        description="Sync tenders, fit scores, summaries, alerts, Firm Vault, and proposal drafts between PCs via atomic compact snapshots in OneDrive. Each PC keeps its own API keys and portal logins."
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
            {status.localChangesSinceSync && <Chip tone="warn">Local changes since last sync</Chip>}
          </div>

          {status.syncDir && (
            <div className="rounded-lg border border-line bg-surface-2 px-3 py-2 text-xs">
              <div className="text-ink-muted">Sync folder</div>
              <div className="mt-0.5 font-mono text-ink [overflow-wrap:anywhere]">{status.syncDir}</div>
            </div>
          )}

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
              <div className="mt-0.5 font-semibold text-ink">{status.rollbackCount} kept (up to 4)</div>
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
              disabled={busy !== null || !status.available}
              onClick={() => void handlePush()}
            >
              <CloudUpload aria-hidden="true" className="h-3.5 w-3.5" />
              {busy === 'push' ? 'Pushing…' : 'Push snapshot to OneDrive'}
            </Button>
            <Button
              size="sm"
              disabled={busy !== null || !status.available || !status.remoteManifest}
              onClick={() => (status.localChangesSinceSync ? setConfirmPull(true) : void runPull(false))}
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
        </div>
      </DataSection>

      <Dialog
        open={confirmPull}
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
          This PC has newer local changes since the last sync. Pulling will save a{' '}
          <strong className="font-semibold text-ink">pre-sync</strong> safety backup first, restore the OneDrive
          snapshot, rebuild the search index, and keep your local API keys and portal logins intact.
        </p>
      </Dialog>
    </>
  );
}
