import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AlertsScreen } from '../../src/client/components/AlertsScreen.js';
import { toDecisions, initialDrafts } from '../../src/client/components/alerts/alertsModel.js';
import { ToastProvider } from '../../src/client/ui/index.js';
import type { TenderAlert } from '../../src/shared/alerts.js';

function alertOf(overrides: Partial<TenderAlert> = {}): TenderAlert {
  return {
    id: 'a1',
    tender_id: 't1',
    tender_title: 'Solar Panels in District Schools',
    portal_name: 'PPRA',
    direct_url: 'https://example.invalid/notice',
    pipeline_status: 'Watching',
    closing_date_formatted: '20 Dec 2026',
    change_type: 'deadline_extension',
    previous_value: '10 Dec 2026',
    new_value: '20 Dec 2026',
    detected_at: '2026-12-10 05:00:00',
    status: 'pending',
    decided_at: null,
    decision_note: null,
    applied_at_detection: true,
    changes: [
      {
        field: 'closing_date',
        label: 'Submission deadline',
        old_value: '10 Dec 2026',
        new_value: '20 Dec 2026',
        old_iso: '2026-12-10',
        new_iso: '2026-12-20'
      }
    ],
    notice_files: [],
    ...overrides
  };
}

type Calls = Array<{ key: string; body: unknown }>;

function mockAlerts(lists: { pending: TenderAlert[]; done?: TenderAlert[] }) {
  const calls: Calls = [];
  const state = { pending: [...lists.pending], done: [...(lists.done ?? [])] };
  vi.spyOn(global, 'fetch').mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ key: `${method} ${url}`, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const decided = /\/api\/alerts\/([^/]+)\/(accept|reject)$/.exec(url);
    if (decided) {
      const [, id, action] = decided;
      const alert = state.pending.find(a => a.id === id)!;
      state.pending = state.pending.filter(a => a.id !== id);
      const done = { ...alert, status: action === 'accept' ? 'accepted' : 'rejected' } as TenderAlert;
      state.done.unshift(done);
      return { ok: true, json: async () => ({ success: true, alert: done, refreshQueued: false }) } as Response;
    }
    const list = url.includes('status=done') ? state.done : state.pending;
    return { ok: true, json: async () => ({ alerts: list, pendingCount: state.pending.length }) } as Response;
  }) as typeof fetch);
  return calls;
}

function renderAlerts(props: Partial<Parameters<typeof AlertsScreen>[0]> = {}) {
  const onAlertsChanged = vi.fn();
  const onOpenTender = vi.fn();
  render(
    <ToastProvider>
      <AlertsScreen onAlertsChanged={onAlertsChanged} onOpenTender={onOpenTender} {...props} />
    </ToastProvider>
  );
  return { onAlertsChanged, onOpenTender };
}

describe('Alerts screen', () => {
  afterEach(() => vi.restoreAllMocks());

  it('shows the change old to new, says there is no picture, and accepts it', async () => {
    const user = userEvent.setup();
    const calls = mockAlerts({
      pending: [alertOf(), alertOf({ id: 'a2', tender_id: 't2', tender_title: 'Water Plant' })]
    });
    const { onAlertsChanged } = renderAlerts();

    const detail = await screen.findByTestId('alert-detail');
    expect(within(detail).getByRole('heading', { name: 'Solar Panels in District Schools' })).toBeInTheDocument();
    expect(within(detail).getByText('Submission deadline')).toBeInTheDocument();
    expect(within(detail).getByText('10 Dec 2026')).toBeInTheDocument();
    expect(within(detail).getByText(/already in the tender/)).toBeInTheDocument();
    const missing = within(detail).getByTestId('notice-picture-missing');
    expect(missing).toHaveTextContent('No picture of the notice yet.');
    expect(within(missing).getByRole('link', { name: /Open on portal/ })).toHaveAttribute(
      'href',
      'https://example.invalid/notice'
    );

    await user.click(within(detail).getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(onAlertsChanged).toHaveBeenCalled());
    expect(calls.find(c => c.key === 'POST /api/alerts/a1/accept')?.body).toEqual({ changes: [] });
    // The next alert is selected so a run of alerts can be worked down.
    expect(await screen.findByRole('heading', { name: 'Water Plant' })).toBeInTheDocument();
  });

  it('sends the corrected value after Edit, and Reject posts a reject', async () => {
    const user = userEvent.setup();
    const calls = mockAlerts({
      pending: [alertOf(), alertOf({ id: 'a2', tender_id: 't2', tender_title: 'Water Plant' })]
    });
    renderAlerts();

    const detail = await screen.findByTestId('alert-detail');
    await user.click(within(detail).getByRole('button', { name: 'Edit' }));
    await user.type(within(detail).getByLabelText('Correct the new value'), '22 Dec 2026');
    await user.click(within(detail).getByRole('button', { name: 'Save and accept' }));
    await waitFor(() =>
      expect(calls.find(c => c.key === 'POST /api/alerts/a1/accept')?.body).toEqual({
        changes: [{ field: 'closing_date', value: '22 Dec 2026' }]
      })
    );

    const next = await screen.findByTestId('alert-detail');
    await within(next).findByRole('heading', { name: 'Water Plant' });
    await user.click(within(next).getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(calls.some(c => c.key === 'POST /api/alerts/a2/reject')).toBe(true));
    expect(await screen.findByText('No changes waiting')).toBeInTheDocument();
  });

  it('shows the portal screenshot when there is no notice file, and a tick box per corrigendum line', async () => {
    const user = userEvent.setup();
    const calls = mockAlerts({
      pending: [
        alertOf({
          applied_at_detection: false,
          screenshot_url: '/api/alerts/a1/screenshot',
          changes: [
            ...alertOf().changes,
            { field: 'pre_bid_meeting', label: 'Pre-bid meeting', old_value: null, new_value: '15 Dec 2026' },
            { field: 'bid_security', label: 'Bid security', old_value: 'PKR 500,000', new_value: 'PKR 350,000' }
          ]
        })
      ]
    });
    renderAlerts();

    const detail = await screen.findByTestId('alert-detail');
    const shot = within(detail).getByTestId('notice-screenshot');
    expect(within(shot).getByRole('img', { name: /portal page/ })).toHaveAttribute('src', '/api/alerts/a1/screenshot');
    expect(within(detail).queryByTestId('notice-picture-missing')).toBeNull();
    expect(within(detail).getByText(/kept in its change history/)).toBeInTheDocument();

    await user.click(within(detail).getByRole('checkbox', { name: 'Apply Bid security' }));
    await user.click(within(detail).getByRole('button', { name: 'Accept' }));
    await waitFor(() =>
      expect(calls.find(c => c.key === 'POST /api/alerts/a1/accept')?.body).toEqual({
        changes: [{ field: 'bid_security', apply: false }]
      })
    );
  });

  it('opens on the focused tender and lists decided alerts under Done', async () => {
    const user = userEvent.setup();
    mockAlerts({
      pending: [alertOf(), alertOf({ id: 'a2', tender_id: 't2', tender_title: 'Water Plant' })],
      done: [
        alertOf({
          id: 'a0',
          tender_id: 't3',
          tender_title: 'Road Repair',
          status: 'rejected',
          decided_at: '2026-12-09 06:00:00',
          decision_note: 'Rejected by you. Submission deadline stays 1 Dec 2026.'
        })
      ]
    });
    const { onOpenTender } = renderAlerts({ focusTenderId: 't2' });

    const detail = await screen.findByTestId('alert-detail');
    await within(detail).findByRole('heading', { name: 'Water Plant' });
    await user.click(within(detail).getByRole('button', { name: 'Open tender' }));
    expect(onOpenTender).toHaveBeenCalledWith('t2');

    await user.click(screen.getByRole('tab', { name: /Done/ }));
    const done = await screen.findByTestId('alert-decision-note');
    expect(done).toHaveTextContent('Rejected by you.');
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
  });
});

describe('alertsModel.toDecisions', () => {
  it('sends only unticked or corrected lines', () => {
    const changes = [
      { field: 'closing_date', label: 'Deadline', old_value: 'a', new_value: '20 Dec 2026' },
      { field: 'reference_no', label: 'Reference', old_value: null, new_value: 'R-1' },
      { field: 'estimated_value', label: 'Value', old_value: null, new_value: '100' }
    ];
    const drafts = initialDrafts(changes);
    drafts.reference_no = { apply: false, value: '' };
    drafts.estimated_value = { apply: true, value: ' 120 ' };
    drafts.closing_date = { apply: true, value: '20 Dec 2026' };
    expect(toDecisions(changes, drafts)).toEqual([
      { field: 'reference_no', apply: false },
      { field: 'estimated_value', value: '120' }
    ]);
  });
});
