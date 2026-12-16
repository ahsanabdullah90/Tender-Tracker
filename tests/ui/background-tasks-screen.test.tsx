import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BackgroundTasksScreen } from '../../src/client/components/BackgroundTasksScreen.js';
import { ToastProvider } from '../../src/client/ui/index.js';
import type { BackgroundTasksDashboardSnapshot } from '../../src/shared/backgroundTasks.js';
import type { ScanStatus } from '../../src/shared/types.js';

const mockSnapshot: BackgroundTasksDashboardSnapshot = {
  generatedAt: '2026-12-12T08:00:00.000Z',
  summary: {
    runningCount: 2,
    queuedItemsCount: 5,
    failedJobsCount: 1,
    networkStatus: 'online',
    heavyTasksAllowed: true,
    networkMessage: 'Connection healthy for heavy tasks'
  },
  tasks: [
    {
      id: 'portal_scan',
      title: 'Portal Scanner',
      subtitle: 'Crawls enabled procurement portals',
      state: 'running',
      stateLabel: 'Scanning',
      summary: 'Scanning PPRA (4/18 portals)',
      cadence: 'Scheduled + manual',
      lastRunAt: '2026-12-12T07:55:00.000Z',
      error: null,
      progress: { mode: 'determinate', current: 4, total: 18, unit: 'portals', label: '4 of 18 portals' },
      metrics: [{ label: 'Portals', value: '4/18' }],
      canRunNow: false
    },
    {
      id: 'document_queue',
      title: 'Document Downloads & Reader',
      subtitle: 'Downloads attachments and extracts text',
      state: 'running',
      stateLabel: 'Downloading',
      summary: 'Processing 1 job(s), 2 waiting',
      cadence: 'Every 2 min',
      lastRunAt: null,
      error: null,
      progress: { mode: 'indeterminate', label: 'Downloading & extracting documents…' },
      metrics: [{ label: 'Active', value: '1', tone: 'accent' }],
      canRunNow: false
    },
    {
      id: 'tender_summaries',
      title: 'Structured Tender Summaries',
      subtitle: 'Generates structured briefs',
      state: 'queued',
      stateLabel: 'Queued',
      summary: '8 of 10 open tenders summarized',
      cadence: 'Every 2 min',
      lastRunAt: null,
      error: null,
      progress: {
        mode: 'determinate',
        current: 8,
        total: 10,
        unit: 'tenders',
        label: '8 of 10 open tenders summarized'
      },
      metrics: [{ label: 'Open', value: '10' }],
      canRunNow: true
    },
    {
      id: 'tender_fit',
      title: 'AI Tender Fit Check',
      subtitle: 'Scores new tenders',
      state: 'paused',
      stateLabel: 'Off-peak wait',
      summary: '2 pending; waiting for off-peak window',
      cadence: 'Every 5 min',
      lastRunAt: null,
      error: null,
      progress: null,
      metrics: [{ label: 'Pending', value: '2', tone: 'warn' }],
      canRunNow: true
    },
    {
      id: 'embedding_backfill',
      title: 'Semantic Embedding Backfill',
      subtitle: 'Upgrades vectors to MiniLM',
      state: 'idle',
      stateLabel: 'Complete',
      summary: '10 of 10 tenders indexed',
      cadence: 'Background backfill',
      lastRunAt: null,
      error: null,
      progress: null,
      metrics: [{ label: 'Tenders', value: '10/10', tone: 'good' }],
      canRunNow: true
    },
    {
      id: 'bid_folders',
      title: 'OneDrive Bid Folder Sync',
      subtitle: 'Mirrors documents to OneDrive',
      state: 'disabled',
      stateLabel: 'Disabled',
      summary: 'OneDrive bid folder sync is not enabled',
      cadence: 'Every 2 min',
      lastRunAt: null,
      error: null,
      progress: null,
      metrics: [{ label: 'Folders', value: '0' }],
      canRunNow: false,
      runBlockedReason: 'Enable OneDrive bid folders in Settings & data'
    },
    {
      id: 'alerts_background',
      title: 'Alerts Refresh & Screenshots',
      subtitle: 'Refreshes accepted corrigenda',
      state: 'idle',
      stateLabel: 'Idle',
      summary: 'Waiting for new or accepted alerts',
      cadence: 'Event-driven',
      lastRunAt: null,
      error: null,
      progress: null,
      metrics: [{ label: 'Refresh queue', value: '0' }],
      canRunNow: false
    },
    {
      id: 'maintenance',
      title: 'Scheduled Maintenance & Network',
      subtitle: 'Runs retention cleanup',
      state: 'idle',
      stateLabel: 'Healthy',
      summary: 'Network online',
      cadence: 'Hourly',
      lastRunAt: null,
      error: null,
      progress: null,
      metrics: [{ label: 'Network', value: 'online', tone: 'good' }],
      canRunNow: true
    }
  ],
  activeDocumentJobs: [
    {
      id: 'job-act-1',
      tender_id: 't-100',
      tender_title: 'Grid Substation Rehabilitation',
      portal_id: 'ppra',
      portal_name: 'PPRA',
      doc_url: 'https://example.com/rfp.pdf',
      doc_label: 'RFP Document',
      status: 'processing',
      defer_reason: null,
      attempts: 1,
      max_attempts: 3,
      next_retry_at: '2026-12-12T08:00:00.000Z',
      created_at: '2026-12-12T07:59:00.000Z'
    }
  ],
  failedDocumentJobs: [
    {
      id: 'job-fail-1',
      tender_id: 't-101',
      tender_title: 'Highway Culvert Package',
      portal_id: 'sppra',
      portal_name: 'SPPRA',
      doc_url: 'https://example.com/boq.pdf',
      doc_label: 'BOQ',
      attempts: 3,
      max_attempts: 3,
      last_error: 'HTTP 504 Gateway Timeout',
      updated_at: '2026-12-12T07:50:00.000Z'
    }
  ],
  recentActivity: [
    {
      id: 'act-1',
      taskId: 'maintenance',
      taskTitle: 'Scheduled Maintenance & Network',
      level: 'success',
      message: 'Maintenance completed (0 slimmed, 0 expired deleted)',
      at: '2026-12-12T07:58:00.000Z'
    }
  ]
};

const idleScan: ScanStatus = {
  isScanning: false,
  currentPortal: null,
  progressPercent: 0,
  completedPortals: 0,
  totalPortals: 18,
  newTendersFound: 0,
  corrigendaFound: 0,
  lastScanTimestamp: null
};

describe('BackgroundTasksScreen', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/system/tasks') && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify(mockSnapshot), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.includes('/api/system/tasks/') && url.endsWith('/run')) {
        return new Response(JSON.stringify({ success: true, started: true, snapshot: mockSnapshot }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.includes('/api/system/ingest-jobs/')) {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response('Not found', { status: 404 });
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('renders all 8 subsystem cards, native progress bars without fallback text or tabindex, and polite live status', async () => {
    render(
      <ToastProvider>
        <BackgroundTasksScreen
          scanStatus={idleScan}
          onRunQuickScan={vi.fn()}
          onRunDeepScan={vi.fn()}
          onOpenTender={vi.fn()}
        />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('task-card-portal_scan')).toBeInTheDocument();
    });

    expect(screen.getByRole('status')).toHaveTextContent('2 running, 5 queued, 1 failed');

    const progressBars = document.querySelectorAll('progress.task-progress');
    expect(progressBars.length).toBe(3);

    const portalProgress = screen.getByLabelText('4 of 18 portals');
    expect(portalProgress.tagName).toBe('PROGRESS');
    expect(portalProgress).toHaveAttribute('value', '4');
    expect(portalProgress).toHaveAttribute('max', '18');
    expect(portalProgress).not.toHaveAttribute('tabindex');
    expect(portalProgress.textContent).toBe('');

    const docProgress = screen.getByLabelText('Downloading & extracting documents…');
    expect(docProgress.tagName).toBe('PROGRESS');
    expect(docProgress).not.toHaveAttribute('value');
    expect(docProgress).not.toHaveAttribute('tabindex');
    expect(docProgress.textContent).toBe('');
  });

  it('triggers manual task run, failed job retry, and tender open callbacks', async () => {
    const user = userEvent.setup();
    const onOpenTender = vi.fn();

    render(
      <ToastProvider>
        <BackgroundTasksScreen
          scanStatus={idleScan}
          onRunQuickScan={vi.fn()}
          onRunDeepScan={vi.fn()}
          onOpenTender={onOpenTender}
        />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('task-card-tender_summaries')).toBeInTheDocument();
    });

    const summaryCard = screen.getByTestId('task-card-tender_summaries');
    const runBtn = summaryCard.querySelector('button')!;
    await user.click(runBtn);

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        '/api/system/tasks/tender_summaries/run',
        expect.objectContaining({ method: 'POST' })
      );
    });

    await user.click(screen.getByRole('button', { name: 'Grid Substation Rehabilitation' }));
    expect(onOpenTender).toHaveBeenCalledWith('t-100');

    await user.click(screen.getByRole('button', { name: /Retry/ }));
    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        '/api/system/ingest-jobs/job-fail-1/retry',
        expect.objectContaining({ method: 'POST' })
      );
    });
  });

  it('shows Cancel on the running Firm Vault import card and stops it', async () => {
    const user = userEvent.setup();
    const importing: BackgroundTasksDashboardSnapshot = {
      ...mockSnapshot,
      tasks: [
        ...mockSnapshot.tasks,
        {
          id: 'vault_import',
          title: 'Firm Vault Folder Import',
          subtitle: 'Reads documents from a Firm Vault folder',
          state: 'running',
          stateLabel: 'Importing',
          summary: 'Importing 3 of 10 file(s)',
          cadence: 'On demand (Firm Vault)',
          lastRunAt: null,
          error: null,
          progress: { mode: 'determinate', current: 3, total: 10, unit: 'files', label: '3 of 10 files' },
          metrics: [],
          canRunNow: false,
          canCancel: true
        }
      ]
    };
    const calls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      const body = url.endsWith('/cancel') ? { success: true, cancelled: true, snapshot: importing } : importing;
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    render(
      <ToastProvider>
        <BackgroundTasksScreen
          scanStatus={idleScan}
          onRunQuickScan={vi.fn()}
          onRunDeepScan={vi.fn()}
          onOpenTender={vi.fn()}
        />
      </ToastProvider>
    );
    const card = await screen.findByTestId('task-card-vault_import');
    expect(card).toHaveTextContent('Importing 3 of 10 file(s)');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(calls).toContain('POST /api/system/tasks/vault_import/cancel');
  });
});
