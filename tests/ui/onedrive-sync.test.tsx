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
    ...overrides
  };
}

describe('OneDriveSyncSection UI', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('pushes snapshot and handles conflict-confirmed pull with reload prompt', async () => {
    const user = userEvent.setup();
    const initial = makeStatus({ localChangesSinceSync: true });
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
});
