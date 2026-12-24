import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HealthScreen } from '../../src/client/components/HealthScreen.js';
import type { HealthReport } from '../../src/shared/healthReport.js';

const report: HealthReport = {
  generatedAt: '2026-12-24T12:00:00.000Z',
  overall: 'danger',
  sections: [
    { id: 'portals', title: 'Portals', tone: 'warn', line: '1 of 2 portals need a look.' },
    { id: 'ai', title: 'AI connections', tone: 'ok', line: '1 connection with a key. Spent today: $0.40.' },
    { id: 'backup', title: 'Last backup', tone: 'danger', line: 'There is no backup yet.' },
    { id: 'disk', title: 'Free disk space', tone: 'ok', line: '80 GB free of 400 GB.' }
  ],
  portals: [
    {
      id: 'kppra',
      name: 'KP PPRA',
      tone: 'warn',
      label: 'Quiet',
      line: 'Quiet for 9 days',
      lastGoodScanAt: null,
      layoutAlarm: false
    },
    {
      id: 'sppra',
      name: 'SPPRA',
      tone: 'ok',
      label: 'Healthy',
      line: 'Last new listing today',
      lastGoodScanAt: '2026-12-24 07:00:00',
      layoutAlarm: false
    }
  ],
  aiConnections: [
    { id: 'deepseek', name: 'DeepSeek', hasKey: true },
    { id: 'claude', name: 'Anthropic Claude', hasKey: false }
  ]
};

function respond(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('UP-2: Health screen', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('shows the overall state, each part and the portals, and links to where to act', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => respond(report))
    );
    const onNavigate = vi.fn();
    render(<HealthScreen onNavigate={onNavigate} />);

    expect(await screen.findByTestId('health-overall')).toHaveTextContent('1 thing needs fixing.');
    const backup = screen.getByTestId('health-backup');
    expect(backup).toHaveTextContent('Needs fixing');
    const ai = screen.getByTestId('health-ai');
    expect(within(ai).getByText('Key saved')).toBeInTheDocument();
    expect(within(ai).getByText('No key')).toBeInTheDocument();
    expect(within(screen.getByTestId('health-disk')).queryByRole('button')).toBeNull();

    const row = screen.getByRole('row', { name: /SPPRA Healthy/ });
    expect(row).toHaveTextContent('24 Dec 2026, 12:00');
    expect(screen.getByRole('row', { name: /KP PPRA Quiet/ })).toHaveTextContent('Not yet');

    await userEvent.click(within(backup).getByRole('button', { name: /Open backups/ }));
    expect(onNavigate).toHaveBeenCalledWith('settings', 'storage');
  });

  it('offers a retry when the report cannot be loaded', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(respond({ error: 'nope' }, 500))
      .mockResolvedValue(respond(report));
    vi.stubGlobal('fetch', fetchMock);
    render(<HealthScreen onNavigate={vi.fn()} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByTestId('health-overall')).toBeInTheDocument();
  });

  it('offers the saved page and Accept only on a portal with a layout alarm, and reloads after accepting', async () => {
    const flagged: HealthReport = {
      ...report,
      portals: [
        { ...report.portals[0], label: 'Layout changed?', line: 'Fewer fields filled in', layoutAlarm: true },
        report.portals[1]
      ]
    };
    let accepted = false;
    const fetchMock = vi.fn(async (url: string) => {
      if (!url.includes('layout-ack')) return respond(accepted ? report : flagged);
      accepted = true;
      return respond({ success: true, cleared: true });
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<HealthScreen onNavigate={vi.fn()} />);

    const link = await screen.findByRole('link', { name: 'Download saved page: KP PPRA' });
    expect(link).toHaveAttribute('href', '/api/portals/kppra/layout-snapshot');
    expect(screen.getAllByRole('button', { name: /Accept new layout/ })).toHaveLength(1);

    await userEvent.click(screen.getByRole('button', { name: 'Accept new layout: KP PPRA' }));
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/portals/kppra/layout-ack',
      expect.objectContaining({ method: 'POST' })
    );
    expect(await screen.findByRole('row', { name: /KP PPRA Quiet/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Accept new layout/ })).toBeNull();
  });
});
