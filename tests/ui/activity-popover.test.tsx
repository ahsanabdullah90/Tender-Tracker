import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AppShell } from '../../src/client/components/AppShell.js';
import type { ScanStatus, NetworkStatus } from '../../src/shared/types.js';

const idleScan: ScanStatus = {
  isScanning: false,
  currentPortal: null,
  progressPercent: 0,
  completedPortals: 0,
  totalPortals: 18,
  newTendersFound: 0,
  corrigendaFound: 0,
  lastScanTimestamp: '2026-05-10T14:30:00+05:00',
  docQueue: {
    isFetching: true,
    totalPending: 4,
    readyPending: 4,
    awaitingScopePending: 0,
    processing: 1,
    processingTenders: 1
  } as ScanStatus['docQueue']
};

function renderShell(scanStatus: ScanStatus, networkStatus?: NetworkStatus) {
  const onRecheck = vi.fn();
  render(
    <AppShell
      section="inbox"
      onNavigate={vi.fn()}
      scanStatus={scanStatus}
      onRunScan={vi.fn()}
      onRunDeepScan={vi.fn()}
      networkStatus={networkStatus ?? null}
      onRecheckNetwork={onRecheck}
      themePref="system"
      onThemePref={vi.fn()}
    >
      <div>Content</div>
    </AppShell>
  );
  return { onRecheck };
}

describe('Sidebar Activity popover', () => {
  it('keeps the footer to one status line, Scan now + Deep and the theme switch', () => {
    renderShell(idleScan, { state: 'online', latencyMs: 30 } as NetworkStatus);
    const trigger = screen.getByTestId('activity-status');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveTextContent(/^Synced/);
    expect(trigger).toHaveAccessibleName(/^Activity: Synced .*network healthy.*documents processing/);
    expect(screen.getByRole('button', { name: /Scan now/ })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Run deep multi-page scan' })).toBeVisible();
    expect(screen.getByRole('radiogroup', { name: 'Theme' })).toBeVisible();

    // Details stay mounted (existing test ids keep working) but hidden until the popover opens
    const panel = screen.getByTestId('activity-panel');
    expect(panel).not.toBeVisible();
    expect(within(panel).getByTestId('network-status-indicator')).toBeInTheDocument();
    expect(within(panel).getByTestId('doc-queue-indicator')).toHaveTextContent('Downloading Inbox docs (4 left)');
  });

  it('opens from the status line, moves focus in, and Escape closes and returns focus', async () => {
    const user = userEvent.setup();
    const { onRecheck } = renderShell(idleScan, { state: 'online', latencyMs: 30 } as NetworkStatus);
    const trigger = screen.getByTestId('activity-status');
    await user.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const panel = screen.getByRole('dialog', { name: 'Activity' });
    expect(panel).toBeVisible();
    const recheck = within(panel).getByRole('button', { name: 'Recheck network connectivity' });
    expect(recheck).toHaveFocus();
    await user.click(recheck);
    expect(onRecheck).toHaveBeenCalledTimes(1);

    await user.keyboard('{Escape}');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveFocus();
  });

  it('shows offline and a paused scan on the status line itself', () => {
    renderShell({ ...idleScan, docQueue: undefined, pausedReason: 'Scan paused: portal maintenance window' }, {
      state: 'offline',
      heavyTasksPaused: true,
      deferredHeavyTasks: {}
    } as unknown as NetworkStatus);
    const trigger = screen.getByTestId('activity-status');
    expect(trigger).toHaveTextContent('Offline · scans paused');
    expect(trigger).toHaveAccessibleName(/network offline.*scan paused/);
    // Live announcements stay outside the popover so screen readers still hear them
    const panel = screen.getByTestId('activity-panel');
    expect(within(panel).queryByTestId('status-announcer')).toBeNull();
    expect(screen.getByTestId('alert-announcer')).toHaveTextContent(/Network offline/);
  });
});
