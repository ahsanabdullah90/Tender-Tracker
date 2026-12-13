import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BackupsSection } from '../../src/client/components/sources/BackupsSection';
import type { BackupEntry } from '../../src/shared/storageTypes';

const backups: BackupEntry[] = [
  {
    name: 'tender_tracker_20261213_bundle.zip',
    created_at: '2026-12-13T10:00:00Z',
    size_bytes: 3000000,
    kind: 'daily'
  },
  {
    name: 'tender_tracker_20261206_bundle.zip',
    created_at: '2026-12-06T10:00:00Z',
    size_bytes: 3000000,
    kind: 'weekly'
  },
  {
    name: 'tender_tracker_20261130_bundle.zip',
    created_at: '2026-11-30T10:00:00Z',
    size_bytes: 3000000,
    kind: 'monthly'
  },
  { name: 'before-fix-20261201_101530.zip', created_at: '2026-12-01T10:15:30Z', size_bytes: 15000000, kind: 'safety' },
  { name: 'tender_tracker_20261001.db', created_at: '2026-10-01T10:00:00Z', size_bytes: 40000000, kind: 'older' }
];

const json = (body: unknown) =>
  ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body
  }) as Response;

describe('Settings > Data > Backups', () => {
  afterEach(() => vi.restoreAllMocks());

  it('groups backups, shows copy status, and offers Delete only on safety copies', async () => {
    const status = {
      offsite: {
        lastCopyAt: '2026-12-13T04:00:00Z',
        lastCopyFile: 'x_bundle.zip',
        outcome: 'copied' as const,
        reason: null
      },
      lastVacuumAt: null
    };
    render(
      <BackupsSection
        backups={backups}
        status={status}
        onMessage={vi.fn()}
        onReload={vi.fn().mockResolvedValue(undefined)}
      />
    );

    for (const title of ['Daily', 'Weekly', 'Monthly', 'Safety copies', 'Older format']) {
      expect(screen.getByRole('heading', { name: new RegExp(`^${title}`) })).toBeInTheDocument();
    }
    expect(screen.getByText(/Last copy to OneDrive/)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Delete / })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Restore tender_tracker_20261001.db' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Restore before-fix-20261201_101530.zip' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Download before-fix-20261201_101530.zip' })).toHaveAttribute(
      'href',
      '/api/backups/safety/before-fix-20261201_101530.zip/download'
    );
  });

  it('asks before deleting a safety copy and calls the safety endpoint', async () => {
    const user = userEvent.setup();
    const onReload = vi.fn().mockResolvedValue(undefined);
    const spy = vi.spyOn(global, 'fetch').mockResolvedValue(json({ success: true }));
    render(<BackupsSection backups={backups} status={null} onMessage={vi.fn()} onReload={onReload} />);

    await user.click(screen.getByRole('button', { name: 'Delete before-fix-20261201_101530.zip' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete this safety copy?' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete safety copy' }));
    await waitFor(() => expect(onReload).toHaveBeenCalled());
    const call = spy.mock.calls.find(c => (c[1] as RequestInit | undefined)?.method === 'DELETE');
    expect(String(call?.[0])).toBe('/api/backups/safety/before-fix-20261201_101530.zip');
  });

  it('restores a safety copy through the safety endpoint after typing RESTORE', async () => {
    const user = userEvent.setup();
    const spy = vi.spyOn(global, 'fetch').mockResolvedValue(json({ success: true, safetyBackup: 'pre-restore-1.zip' }));
    render(
      <BackupsSection
        backups={backups}
        status={null}
        onMessage={vi.fn()}
        onReload={vi.fn().mockResolvedValue(undefined)}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Restore before-fix-20261201_101530.zip' }));
    const dialog = screen.getByRole('dialog', { name: 'Restore this backup?' });
    await user.type(within(dialog).getByLabelText('Type RESTORE to confirm'), 'RESTORE');
    await user.click(within(dialog).getByRole('button', { name: 'Restore backup' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/pre-restore-1\.zip/));
    const call = spy.mock.calls.find(c => String(c[0]).endsWith('/restore'));
    expect(String(call?.[0])).toBe('/api/backups/safety/before-fix-20261201_101530.zip/restore');
  });
});
