import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { OneDriveSyncSection } from '../../src/client/components/sources/OneDriveSyncSection';
import type { OneDriveSyncStatus } from '../../src/shared/types';

function makeStatus(overrides: Partial<OneDriveSyncStatus> = {}): OneDriveSyncStatus {
  return {
    available: true,
    reason: null,
    syncDir: 'C:\\OneDrive\\DNK Work\\Tender Tracker Sync',
    machineId: 'pc-a',
    hostname: 'OFFICE-PC',
    lastPushAt: null,
    lastPullAt: null,
    autoPushOnScan: false,
    localChangesSinceSync: false,
    latestLocalWriteAt: null,
    remoteManifest: {
      machineId: 'pc-b',
      hostname: 'HOME-PC',
      publishedAt: '2026-12-14T09:00:00.000Z',
      schemaVersion: 23,
      appVersion: '1.9.0',
      bundleFile: 'tender_tracker_sync_20261214_090000_bundle.zip',
      tenderCount: 42,
      activePipelineCount: 5,
      vaultCardCount: 12
    },
    updateAvailable: true,
    rollbackCount: 2,
    pushWouldReplaceNewer: false,
    bidFoldersOnOtherPc: null,
    ...overrides
  };
}

describe('OneDriveSyncSection UI', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('pushes snapshot and handles conflict-confirmed pull with reload prompt', async () => {
    const user = userEvent.setup();
    const initial = makeStatus({ localChangesSinceSync: true, bothChanged: true });
    const afterPull = makeStatus({
      localChangesSinceSync: false,
      updateAvailable: false,
      lastPullAt: '2026-12-14T09:00:00.000Z'
    });

    const fetchSpy = vi
      .spyOn(global, 'fetch')
      .mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/sync/onedrive/status') {
          return { ok: true, json: async () => initial } as unknown as Response;
        }
        if (url === '/api/sync/onedrive/push' && init?.method === 'POST') {
          return {
            ok: true,
            json: async () => ({
              success: true,
              manifest: initial.remoteManifest,
              sizeBytes: 3_200_000,
              pruned: [],
              status: initial
            })
          } as unknown as Response;
        }
        if (url === '/api/sync/onedrive/pull' && init?.method === 'POST') {
          return {
            ok: true,
            json: async () => ({
              success: true,
              needsConfirmation: false,
              manifest: initial.remoteManifest,
              restore: { restoredFrom: 'b.zip', safetyBackup: 'pre-sync_1.zip', vaultFiles: 2, proposalFiles: 1 },
              status: afterPull
            })
          } as unknown as Response;
        }
        return { ok: true, json: async () => ({}) } as unknown as Response;
      });

    const onMessage = vi.fn();
    render(<OneDriveSyncSection onMessage={onMessage} onReload={vi.fn().mockResolvedValue(undefined)} />);

    expect(await screen.findByText(/Update available from HOME-PC/i)).toBeInTheDocument();
    expect(screen.getByText('1 kept (single copy)')).toBeInTheDocument();
    expect(screen.getByText(/OneDrive version history/i)).toBeInTheDocument();
    expect(screen.getByTestId('onedrive-remote-manifest')).toHaveTextContent('Tenders: 42');

    await user.click(screen.getByRole('button', { name: 'Push snapshot to OneDrive' }));
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith('/api/sync/onedrive/push', expect.objectContaining({ method: 'POST' }));
    });

    // Pull with localChangesSinceSync opens confirmation dialog first
    await user.click(screen.getByRole('button', { name: 'Pull latest from OneDrive' }));
    expect(await screen.findByText('Replace local data with OneDrive snapshot?')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Pull & replace local data' }));
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/sync/onedrive/pull',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ force: true })
        })
      );
      expect(screen.getByRole('button', { name: 'Reload now' })).toBeInTheDocument();
    });
  });

  it('asks before replacing a newer snapshot from the other PC, then forces the push', async () => {
    const user = userEvent.setup();
    // The marker moved but no newer manifest is visible yet, so Push stays available and asks.
    const status = makeStatus({
      updateAvailable: false,
      pushWouldReplaceNewer: true,
      autoPushOnScan: true,
      bidFoldersOnOtherPc: 'HOME-PC'
    });
    const pushBodies: string[] = [];

    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/sync/onedrive/push' && init?.method === 'POST') {
        pushBodies.push(String(init.body));
        if (pushBodies.length === 1) {
          return {
            ok: false,
            status: 409,
            json: async () => ({ code: 'SYNC_REMOTE_NEWER', needsConfirmation: true, message: 'HOME-PC pushed later.' })
          } as unknown as Response;
        }
        return {
          ok: true,
          json: async () => ({ success: true, manifest: status.remoteManifest, sizeBytes: 1000, pruned: [], status })
        } as unknown as Response;
      }
      return { ok: true, json: async () => status } as unknown as Response;
    });

    render(<OneDriveSyncSection onMessage={vi.fn()} onReload={vi.fn().mockResolvedValue(undefined)} />);

    expect(await screen.findByText(/Auto-push is paused until you pull it/i)).toBeInTheDocument();
    expect(screen.getByText(/OneDrive bid folders run on HOME-PC/i)).toBeInTheDocument();
    expect(screen.getByText('Not synced yet')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Push snapshot to OneDrive' }));
    expect(await screen.findByText("Replace the other PC's snapshot?")).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Push & replace' }));
    await waitFor(() =>
      expect(pushBodies).toEqual([JSON.stringify({ force: false }), JSON.stringify({ force: true })])
    );
  });

  it('turns Push off until a newer snapshot is pulled, unless this PC has changes of its own (UP-9)', async () => {
    const behind = makeStatus({ pushWouldReplaceNewer: true });
    vi.spyOn(global, 'fetch').mockResolvedValue({ ok: true, json: async () => behind } as unknown as Response);
    const view = render(<OneDriveSyncSection onMessage={vi.fn()} />);
    expect(await screen.findByText(/Push is off until you do/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Push snapshot to OneDrive' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Pull latest from OneDrive' })).toBeEnabled();
    view.unmount();

    const both = makeStatus({ pushWouldReplaceNewer: true, bothChanged: true, localChangesSinceSync: true });
    vi.spyOn(global, 'fetch').mockResolvedValue({ ok: true, json: async () => both } as unknown as Response);
    render(<OneDriveSyncSection onMessage={vi.fn()} />);
    expect(await screen.findByText(/have unsynced changes/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Push snapshot to OneDrive' })).toBeEnabled();
  });

  it('shows both-changed notice when both this PC and OneDrive have unsynced changes', async () => {
    const status = makeStatus({ bothChanged: true, localChangesSinceSync: true, updateAvailable: true });
    vi.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => status
    } as unknown as Response);

    render(<OneDriveSyncSection onMessage={vi.fn()} />);
    expect(await screen.findByText(/Both this PC and HOME-PC have unsynced changes/i)).toBeInTheDocument();
  });

  it('supports editing, browsing, and opening the Sync folder', async () => {
    const user = userEvent.setup();
    const initial = makeStatus({ syncDirExists: true });
    const updated = makeStatus({ syncDir: 'D:\\Custom\\Sync', syncDirExists: true });

    const fetchSpy = vi
      .spyOn(global, 'fetch')
      .mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/sync/onedrive/status') {
          return { ok: true, json: async () => initial } as unknown as Response;
        }
        if (url === '/api/sync/onedrive/browse' && init?.method === 'POST') {
          return {
            ok: true,
            json: async () => ({ path: 'D:\\Custom\\Sync', cancelled: false })
          } as unknown as Response;
        }
        if (url === '/api/sync/onedrive/settings' && init?.method === 'PUT') {
          return { ok: true, json: async () => updated } as unknown as Response;
        }
        if (url === '/api/sync/onedrive/open-folder' && init?.method === 'POST') {
          return { ok: true, json: async () => ({ success: true, path: 'D:\\Custom\\Sync' }) } as unknown as Response;
        }
        return { ok: true, json: async () => ({}) } as unknown as Response;
      });

    const onMessage = vi.fn();
    render(<OneDriveSyncSection onMessage={onMessage} />);
    const input = await screen.findByDisplayValue('C:\\OneDrive\\DNK Work\\Tender Tracker Sync');
    expect(input).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Browse/ }));
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/sync/onedrive/settings',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({ syncDir: 'D:\\Custom\\Sync' })
        })
      );
    });
    expect(onMessage).toHaveBeenCalledWith('Sync folder location saved.');

    await user.click(screen.getByRole('button', { name: /Open folder/ }));
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/sync/onedrive/open-folder',
        expect.objectContaining({ method: 'POST' })
      );
    });
  });
});
