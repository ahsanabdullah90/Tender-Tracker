import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StorageLogsPanel } from '../../src/client/components/sources/StorageLogsPanel';

describe('Upgrade 4.1: Restore action in Storage & Logs', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const backups = [
    { name: 'tender_tracker_20261201_bundle.zip', created_at: '2026-12-01T10:00:00Z', size_bytes: 5000 },
    { name: 'tender_tracker_20261201.db', created_at: '2026-12-01T10:00:00Z', size_bytes: 4000 }
  ];

  it('only offers Restore on bundle rows and requires typing RESTORE before calling the API', async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({ success: true, safetyBackup: 'tender_tracker_x_pre_restore.db' })
    } as Response);
    const onMessage = vi.fn();
    const onReload = vi.fn().mockResolvedValue(undefined);

    render(
      <StorageLogsPanel storage={null} backups={backups} sessionLogs={[]} onMessage={onMessage} onReload={onReload} />
    );

    expect(screen.queryByRole('button', { name: 'Restore tender_tracker_20261201.db' })).not.toBeInTheDocument();
    expect(screen.getAllByText('Database only (older format)')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Download tender_tracker_20261201.db' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Restore tender_tracker_20261201_bundle.zip' }));

    const dialog = screen.getByRole('dialog', { name: 'Restore this backup?' });
    const confirmBtn = within(dialog).getByRole('button', { name: 'Restore backup' });
    expect(confirmBtn).toBeDisabled();
    await user.type(within(dialog).getByLabelText('Type RESTORE to confirm'), 'restore');
    expect(confirmBtn).toBeDisabled();
    await user.clear(within(dialog).getByLabelText('Type RESTORE to confirm'));
    await user.type(within(dialog).getByLabelText('Type RESTORE to confirm'), 'RESTORE');
    expect(confirmBtn).toBeEnabled();
    await user.click(confirmBtn);

    await waitFor(() => expect(onMessage).toHaveBeenCalledWith('Backup restored.'));
    const call = fetchSpy.mock.calls.find(c => String(c[0]).includes('/restore'));
    expect(String(call?.[0])).toBe('/api/backups/tender_tracker_20261201_bundle.zip/restore');
    expect((call?.[1] as RequestInit | undefined)?.method).toBe('POST');
    expect(screen.getByRole('status')).toHaveTextContent(/Reload the app/);
    expect(screen.getByRole('button', { name: 'Reload now' })).toBeInTheDocument();
  });

  it('keeps the dialog open with the server error when the bundle is rejected', async () => {
    const user = userEvent.setup();
    vi.spyOn(global, 'fetch').mockResolvedValue({
      ok: false,
      status: 400,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({ success: false, error: 'SHA-256 mismatch for database/x.db', code: 'BAD_REQUEST' })
    } as Response);

    render(
      <StorageLogsPanel storage={null} backups={backups} sessionLogs={[]} onMessage={vi.fn()} onReload={vi.fn()} />
    );
    await user.click(screen.getByRole('button', { name: 'Restore tender_tracker_20261201_bundle.zip' }));
    const dialog = screen.getByRole('dialog', { name: 'Restore this backup?' });
    await user.type(within(dialog).getByLabelText('Type RESTORE to confirm'), 'RESTORE');
    await user.click(within(dialog).getByRole('button', { name: 'Restore backup' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/SHA-256 mismatch/);
  });
});
