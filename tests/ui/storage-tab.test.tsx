import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StorageLogsPanel } from '../../src/client/components/sources/StorageLogsPanel';
import type { BackupEntry, StorageSummary } from '../../src/shared/storageTypes';
import type { SessionLogMeta } from '../../src/shared/types';

const json = (body: unknown) =>
  ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body
  }) as Response;

const sampleStorage: StorageSummary = {
  total_bytes: 5_242_880,
  passed_bytes: 1_048_576,
  passed_tenders: 3,
  tenders_with_documents: 12,
  awaiting_scope_count: 4,
  retention: {
    enabled: true,
    graceDays: 7,
    passedRetentionDays: 10,
    pendingSlimCount: 2,
    expiredUnreviewedCount: 5,
    agedOutPassedCount: 1,
    awaitingScopeCount: 4
  },
  backup_status: {
    offsite: {
      lastCopyAt: '2026-12-13T04:00:00Z',
      lastCopyFile: 'tender_tracker_20261213_bundle.zip',
      outcome: 'copied',
      reason: null
    },
    lastVacuumAt: '2026-12-01T02:00:00Z'
  },
  failed_doc_jobs: [
    {
      id: 'job-1',
      tender_id: 't-1',
      tender_title: 'Solar Supply Tender',
      portal_id: 'epads',
      portal_name: 'EPADS',
      doc_url: 'https://example.test/boq.pdf',
      doc_label: 'BOQ',
      attempts: 3,
      max_attempts: 3,
      last_error: 'HTTP 503',
      updated_at: '2026-12-13T09:00:00Z'
    }
  ]
};

const sampleBackups: BackupEntry[] = [
  {
    name: 'tender_tracker_20261213_bundle.zip',
    created_at: '2026-12-13T10:00:00Z',
    size_bytes: 3_000_000,
    kind: 'daily'
  },
  {
    name: 'tender_tracker_20261206_bundle.zip',
    created_at: '2026-12-06T10:00:00Z',
    size_bytes: 2_500_000,
    kind: 'weekly'
  }
];

const sampleLogs: SessionLogMeta[] = [
  {
    filename: 'session-20261213.log',
    createdAt: '2026-12-13T08:00:00Z',
    sizeBytes: 2048,
    isCurrent: true,
    errorCount: 1
  }
];

describe('Settings & data > Storage & logs (ST-1)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('leads with status summary and tucks maintenance counters, actions, and logs inside Details & maintenance', async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(json({ success: true }));
    const onMessage = vi.fn();
    const onReload = vi.fn().mockResolvedValue(undefined);

    render(
      <StorageLogsPanel
        storage={sampleStorage}
        backups={sampleBackups}
        sessionLogs={sampleLogs}
        onMessage={onMessage}
        onReload={onReload}
      />
    );

    expect(screen.getByRole('heading', { name: 'Saved documents & automatic clean-up' })).toBeInTheDocument();
    expect(screen.getByText(/5\.0 MB used across 12 tenders/)).toBeInTheDocument();
    expect(screen.getByText('Auto clean-up ON')).toBeInTheDocument();
    expect(screen.getByText('1 failed download')).toBeInTheDocument();

    const maintenanceSummary = screen.getByText('Details & maintenance');
    const maintenanceDetails = maintenanceSummary.closest('details');
    expect(maintenanceDetails).not.toBeNull();
    expect(maintenanceDetails).not.toHaveAttribute('open');

    await user.click(maintenanceSummary);
    expect(maintenanceDetails).toHaveAttribute('open');

    expect(screen.getByText('Passed, waiting to slim')).toBeInTheDocument();
    expect(screen.getByText('Expired, never reviewed')).toBeInTheDocument();
    expect(screen.getByText('Aged-out Passed')).toBeInTheDocument();
    expect(screen.getByText('Waiting for scope')).toBeInTheDocument();
    expect(screen.getByText('Solar Supply Tender')).toBeInTheDocument();
    expect(screen.getByText('session-20261213.log')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Run retention cleanup now' }));
    await waitFor(() =>
      expect(fetchSpy).toHaveBeenCalledWith('/api/system/retention/run', expect.objectContaining({ method: 'POST' }))
    );

    await user.click(screen.getByRole('button', { name: 'Reconcile files on disk' }));
    await waitFor(() =>
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/system/dossiers/reconcile',
        expect.objectContaining({ method: 'POST' })
      )
    );
  });

  it('shows Auto clean-up OFF when retention is disabled and saves toggle changes', async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(json({ success: true }));

    render(
      <StorageLogsPanel
        storage={{ ...sampleStorage, retention: { ...sampleStorage.retention!, enabled: false } }}
        backups={[]}
        sessionLogs={[]}
        onMessage={vi.fn()}
        onReload={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(screen.getByText('Auto clean-up OFF')).toBeInTheDocument();
    const toggle = screen.getByRole('checkbox', { name: /Enable background automatic cleanup/ });
    expect(toggle).not.toBeChecked();

    await user.click(toggle);
    await waitFor(() =>
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/system/retention/settings',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ autoClean: true })
        })
      )
    );
  });

  it('shows crisp backup status card with latest restore/download and tucks full list in Backup history', async () => {
    const user = userEvent.setup();
    render(
      <StorageLogsPanel
        storage={sampleStorage}
        backups={sampleBackups}
        sessionLogs={[]}
        onMessage={vi.fn()}
        onReload={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(screen.getByText('Last backup')).toBeInTheDocument();
    expect(screen.getByText('OneDrive copy')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back up now' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Download latest' })).toHaveAttribute(
      'href',
      '/api/backups/tender_tracker_20261213_bundle.zip/download'
    );

    const historySummary = screen.getByText(/Backup history/);
    const historyDetails = historySummary.closest('details');
    expect(historyDetails).not.toBeNull();
    expect(historyDetails).not.toHaveAttribute('open');

    await user.click(historySummary);
    expect(historyDetails).toHaveAttribute('open');

    await user.click(screen.getByRole('button', { name: 'Restore latest' }));
    const dialog = screen.getByRole('dialog', { name: 'Restore this backup?' });
    expect(within(dialog).getByText('tender_tracker_20261213_bundle.zip')).toBeInTheDocument();
  });
});
