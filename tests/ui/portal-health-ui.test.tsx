import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PortalsTab } from '../../src/client/components/sources/PortalsTab.js';
import { TodayScreen } from '../../src/client/components/TodayScreen.js';
import type { PortalHealth } from '../../src/shared/types.js';
import { activity, activityFetch } from './portal-health-fixtures.js';

function portal(id: string, overrides: Partial<PortalHealth> = {}): PortalHealth {
  return {
    portal_id: id,
    portal_name: `Portal ${id}`,
    category: 'Regulatory',
    tier: 'http',
    base_url: 'https://example.invalid',
    tenders_url: 'https://example.invalid/t',
    status: 'online',
    last_scan_at: '2026-12-10T05:00:00.000Z',
    last_items_found: 0,
    consecutive_zero_yields: 0,
    last_error_message: null,
    ...overrides
  };
}

const portals = [
  portal('ok'),
  portal('quiet'),
  portal('never', { last_scan_at: null }),
  portal('down', { status: 'error', last_error_message: 'Timed out' })
];

const portalActivity = [
  activity('ok', 'healthy', 'Last new listing today', {
    portal_name: 'Portal ok',
    listedLastScan: 42,
    newThisWeek: 3,
    relevantOpen: 5,
    relevantWithDocuments: 4,
    failedDocuments: 1,
    pages_scanned: 3,
    pages_available: 5
  }),
  activity('quiet', 'quiet', 'Quiet for 9 days (usually 2)', { portal_name: 'Portal quiet' }),
  activity('never', 'not_checked', 'Not checked yet: run a scan', { portal_name: 'Portal never', last_scan_at: null }),
  activity('down', 'blocked', 'Blocked since 3 Dec', { portal_name: 'Portal down' })
];

const run = {
  portal_id: 'ok',
  started_at: new Date().toISOString(),
  finished_at: new Date().toISOString(),
  outcome: 'ok',
  error_code: null,
  listed_count: 42,
  new_count: 2,
  relevant_count: 1,
  filtered_count: 0,
  pages_read: 3,
  pages_available: 5,
  duration_ms: 900,
  used_ai_fallback: false
};

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(activityFetch(portalActivity, [run]));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

function renderPortals(onUpdatePortal = vi.fn().mockResolvedValue(true)) {
  render(
    <PortalsTab
      portals={portals}
      onUpdatePortal={onUpdatePortal}
      onAddPortal={vi.fn()}
      onDeletePortal={vi.fn()}
      onPortalsChanged={vi.fn()}
      onLaunchHitl={vi.fn()}
      onVerifyHitl={vi.fn()}
      onScanSinglePortal={vi.fn()}
    />
  );
  return onUpdatePortal;
}

const rowOf = (name: string) => screen.getByText(name).closest('li') as HTMLElement;

describe('Portals page health (UI-3)', () => {
  it('shows a never-scanned portal as Not checked yet and does not count it as Working', async () => {
    renderPortals();
    expect(screen.getByTestId('portals-summary')).toHaveTextContent('2 of 4 portals are working. 1 not checked yet.');
    expect(screen.getByRole('tab', { name: /^Working\s*2$/ })).toBeInTheDocument();
    expect(within(rowOf('Portal never')).getByText('Not checked yet')).toBeInTheDocument();
    expect(within(rowOf('Portal never')).queryByText('Working')).toBeNull();
    expect(within(rowOf('Portal never')).getByRole('button', { name: 'Scan' })).toBeInTheDocument();
    expect(within(rowOf('Portal down')).getByText('Offline')).toBeInTheDocument();
  });

  it('shows the activity numbers and the Quiet chip once activity loads', async () => {
    renderPortals();
    expect(await within(rowOf('Portal quiet')).findByText('Quiet')).toHaveAttribute(
      'title',
      'Quiet for 9 days (usually 2)'
    );
    expect(within(rowOf('Portal ok')).getByTestId('portal-activity')).toHaveTextContent(
      'Listed last scan 42 · New this week 3 · Relevant open 5 (4 with documents, 1 failed)'
    );
    expect(within(rowOf('Portal ok')).getByTestId('portal-activity')).toHaveTextContent('Pages read 3 of 5');
    expect(fetchMock).toHaveBeenCalledWith('/api/portals/activity');
  });

  it('shows "Retry all missing" only on portals with failed documents and sends just the portal id (DR-4)', async () => {
    const user = userEvent.setup();
    renderPortals();
    const button = await within(rowOf('Portal ok')).findByRole('button', {
      name: 'Retry all missing documents for Portal ok'
    });
    expect(button).toHaveTextContent('Retry all missing (1)');
    expect(within(rowOf('Portal quiet')).queryByRole('button', { name: /Retry all missing/ })).toBeNull();
    await user.click(button);
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/tenders/retry-missing-documents',
        expect.objectContaining({ method: 'POST', body: JSON.stringify({ portalId: 'ok' }) })
      )
    );
  });

  it('expands a 14-day strip that loads the portal runs, with a text fallback per day', async () => {
    const user = userEvent.setup();
    renderPortals();
    const toggle = within(rowOf('Portal ok')).getByRole('button', { name: 'Last 14 days of scans for Portal ok' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const strip = await within(rowOf('Portal ok')).findByRole('list', { name: 'Scans per day for Portal ok' });
    const cells = within(strip).getAllByRole('listitem');
    expect(cells).toHaveLength(14);
    expect(cells[13]).toHaveAttribute('data-tone', 'ok');
    expect(cells[13]).toHaveTextContent(/1 scan, ok\. Listed 42, new 2, relevant 1, pages 3 of 5/);
    expect(fetchMock).toHaveBeenCalledWith('/api/portals/ok/runs?days=14');
    // Never-scanned portals have no history to show.
    expect(within(rowOf('Portal never')).queryByRole('button', { name: /Last 14 days/ })).toBeNull();
  });

  it('saves "Warn if quiet for more than N days" as quiet_after_days, blank as null', async () => {
    const user = userEvent.setup();
    const onUpdate = renderPortals();
    await user.click(screen.getByRole('button', { name: 'Edit Portal ok' }));
    const dialog = screen.getByRole('dialog', { name: /Edit Portal ok/ });
    const field = within(dialog).getByLabelText(/Warn if quiet for more than N days/);
    await user.type(field, '14');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith('ok', expect.objectContaining({ quiet_after_days: 14 })));
  });

  it('clears a saved quiet setting back to learned (null) and rejects out-of-range days', async () => {
    const user = userEvent.setup();
    const onUpdate = vi.fn().mockResolvedValue(true);
    render(
      <PortalsTab
        portals={[portal('ok', { quiet_after_days: 10 })]}
        onUpdatePortal={onUpdate}
        onAddPortal={vi.fn()}
        onDeletePortal={vi.fn()}
        onPortalsChanged={vi.fn()}
        onLaunchHitl={vi.fn()}
        onVerifyHitl={vi.fn()}
        onScanSinglePortal={vi.fn()}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Edit Portal ok' }));
    const dialog = screen.getByRole('dialog', { name: /Edit Portal ok/ });
    const field = within(dialog).getByLabelText(/Warn if quiet for more than N days/);
    expect(field).toHaveValue(10);
    await user.clear(field);
    await user.type(field, '120');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getByText(/whole number of days from 1 to 90/)).toBeInTheDocument();
    expect(onUpdate).not.toHaveBeenCalled();
    await user.clear(field);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(onUpdate).toHaveBeenCalledWith('ok', expect.objectContaining({ quiet_after_days: null }))
    );
  });
});

describe('Today Portal watch', () => {
  const renderToday = (onOpenPortals = vi.fn()) => {
    render(
      <TodayScreen
        stats={{
          totalTracked: 1,
          closingSoon: 0,
          inPipeline: 0,
          unackCorrigenda: 0,
          totalPortals: 4,
          onlinePortals: 4,
          hitlRequiredCount: 0
        }}
        tenders={[]}
        corrigenda={[]}
        portals={portals}
        vaultWarnings={[]}
        vaultWarningCount={0}
        onOpenTender={vi.fn()}
        onLaunchHitl={vi.fn()}
        onOpenPortals={onOpenPortals}
        onOpenInbox={vi.fn()}
        onOpenVault={vi.fn()}
      />
    );
    return onOpenPortals;
  };

  it('lists only portals needing attention and opens Portals from each one', async () => {
    const user = userEvent.setup();
    const onOpenPortals = renderToday();
    const line = await screen.findByTestId('portal-watch');
    expect(line).toHaveTextContent(
      'Portal watch: Portal down – Blocked since 3 Dec · Portal quiet – Quiet for 9 days (usually 2)'
    );
    expect(line).not.toHaveTextContent('Portal never');
    await user.click(within(line).getByRole('button', { name: 'Portal quiet – Quiet for 9 days (usually 2)' }));
    expect(onOpenPortals).toHaveBeenCalledTimes(1);
  });

  it('counts only checked, responding portals as online (never-checked excluded)', () => {
    renderToday();
    const kpis = screen.getByRole('group', { name: 'Key figures' });
    expect(within(kpis).getByRole('button', { name: /Portals online/ })).toHaveTextContent('2/4');
  });

  it('hides the line when nothing needs attention', async () => {
    fetchMock.mockImplementation(activityFetch([portalActivity[0]]));
    renderToday();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/portals/activity'));
    expect(screen.queryByTestId('portal-watch')).toBeNull();
  });
});
