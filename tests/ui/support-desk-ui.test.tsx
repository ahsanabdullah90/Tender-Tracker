import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NotificationCentre } from '../../src/client/components/NotificationCentre.js';
import { SupportDeskSection } from '../../src/client/components/sources/SupportDeskSection.js';
import { PortalsTab } from '../../src/client/components/sources/PortalsTab.js';
import type { PortalHealth } from '../../src/shared/types.js';
import type { SupportDeskResponse } from '../../src/shared/supportDesk.js';
import { activity } from './portal-health-fixtures.js';

const desk: SupportDeskResponse = {
  contact: 'Hira, 0300 1234567',
  problems: [
    {
      portalId: 'ok',
      portalName: 'Portal ok',
      total: 2,
      items: [
        {
          tenderId: 't1',
          reference: 'REF-1',
          title: 'Road works',
          state: 'failed',
          detail: 'HTTP 500',
          since: '2026-12-18T06:00:00.000Z'
        }
      ]
    }
  ]
};

function portal(id: string): PortalHealth {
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
    last_error_message: null
  };
}

let saved: string;
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  saved = desk.contact;
  fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    let body: unknown = {};
    if (url.includes('/api/system/support-desk')) {
      if (init?.method === 'PUT') {
        saved = (JSON.parse(String(init.body)) as { contact: string }).contact;
        body = { success: true, contact: saved };
      } else body = { ...desk, contact: saved };
    } else if (url.includes('/api/portals/activity')) {
      body = {
        generatedAt: '2026-12-10T05:00:00.000Z',
        portals: [activity('ok', 'healthy', 'Last new listing today')]
      };
    }
    return { ok: true, status: 200, json: async () => body } as Response;
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('Contact the Support Desk (DR-6)', () => {
  it('shows the notice in the bell, counts it, and copies the details with the contact', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    render(
      <NotificationCentre
        corrigenda={[]}
        portals={[portal('ok')]}
        onLaunchHitl={vi.fn()}
        onOpenAlerts={vi.fn()}
        onOpenPortals={vi.fn()}
      />
    );
    const bell = await screen.findByRole('button', { name: 'Notifications, 1 need attention' });
    await user.click(bell);
    const notice = await screen.findByTestId('support-desk-notice');
    expect(within(notice).getByText('Contact the Support Desk')).toBeInTheDocument();
    expect(notice).toHaveTextContent('2 tenders at Portal ok: the documents could not be downloaded after all retries');
    expect(notice).toHaveTextContent('Support Desk: Hira, 0300 1234567');

    await user.click(within(notice).getByRole('button', { name: 'Copy details' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const report = String(writeText.mock.calls[0][0]);
    expect(report).toContain('Portal: Portal ok (ok)');
    expect(report).toContain('Last error: HTTP 500');
    expect(report).toContain('Support Desk: Hira, 0300 1234567');
  });

  it('saves the problem report as a text file', async () => {
    const user = userEvent.setup();
    const created: Blob[] = [];
    URL.createObjectURL = vi.fn((b: Blob | MediaSource) => {
      created.push(b as Blob);
      return 'blob:report';
    });
    URL.revokeObjectURL = vi.fn();
    render(
      <PortalsTab
        portals={[portal('ok')]}
        onUpdatePortal={vi.fn()}
        onAddPortal={vi.fn()}
        onDeletePortal={vi.fn()}
        onPortalsChanged={vi.fn()}
        onLaunchHitl={vi.fn()}
        onVerifyHitl={vi.fn()}
        onScanSinglePortal={vi.fn()}
      />
    );
    const row = screen.getByText('Portal ok').closest('li') as HTMLElement;
    const save = await within(row).findByRole('button', { name: 'Save problem report' });
    await user.click(save);
    expect(created).toHaveLength(1);
    expect(created[0].type).toContain('text/plain');
    expect(await created[0].text()).toContain('Portal: Portal ok (ok)');
  });

  it('saves the Support Desk contact from Settings', async () => {
    const user = userEvent.setup();
    const onMessage = vi.fn();
    render(<SupportDeskSection onMessage={onMessage} />);
    const field = await screen.findByLabelText(/^Support Desk contact/);
    await waitFor(() => expect(field).toHaveValue('Hira, 0300 1234567'));
    await user.clear(field);
    await user.type(field, 'help@example.com');
    await user.click(screen.getByRole('button', { name: 'Save contact' }));
    await waitFor(() => expect(onMessage).toHaveBeenCalledWith('Support Desk contact saved.'));
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/system/support-desk',
      expect.objectContaining({ method: 'PUT', body: JSON.stringify({ contact: 'help@example.com' }) })
    );
  });
});
