import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../../src/client/App.js';

/*
  App-level feedback: toasts for failed actions, Keywords dialog errors,
  and the Inbox / Pipeline loading, error and empty states.
*/

class MockEventSource {
  onmessage: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  addEventListener = vi.fn();
  removeEventListener = vi.fn();
  close = vi.fn();
}

const tender = {
  id: 't-1',
  reference_no: 'REF-001',
  title: 'Solar Power System',
  description: 'Supply of solar panels',
  portal_id: 'sppra',
  portal_name: 'Sindh PPRA',
  organization: 'WAPDA',
  closing_date: new Date(Date.now() + 10 * 86_400_000).toISOString(),
  pipeline_status: 'New Opportunity',
  is_bookmarked: 0,
  created_at: '2026-10-01T10:00:00Z',
  updated_at: '2026-10-01T10:00:00Z'
};

const pipelineTender = { ...tender, id: 't-2', title: 'Bridge Repair Works', pipeline_status: 'Under Review' };

const track = { id: 'track-1', name: 'Renewable Energy', positive_keywords: ['solar'], negative_keywords: [] };

type Handler = (url: string, method: string) => Response | Promise<Response> | undefined;

const json = (body: unknown, status = 200) =>
  ({ ok: status < 400, status, json: async () => body }) as unknown as Response;

function mockFetch(override?: Handler) {
  return vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method || 'GET';
    const custom = override?.(url, method);
    if (custom) return custom;
    if (url.startsWith('/api/tenders?')) {
      return json(url.includes('status=New+Opportunity') ? [tender] : [tender, pipelineTender]);
    }
    if (url.startsWith('/api/tracks') && method === 'GET') return json([track]);
    if (url.startsWith('/api/portals') && method === 'GET') return json([]);
    if (url.startsWith('/api/corrigenda')) return json([]);
    if (url.startsWith('/api/kpis')) {
      return json({
        totalTracked: 1,
        closingSoon: 0,
        inPipeline: 1,
        unackCorrigenda: 0,
        totalPortals: 0,
        onlinePortals: 0,
        hitlRequiredCount: 0
      });
    }
    if (url.startsWith('/api/system/network')) return json({ state: 'online', latencyMs: 20 });
    return json({ success: true });
  });
}

describe('App feedback (toasts, dialogs, load states)', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    vi.stubGlobal('EventSource', MockEventSource);
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows an error toast when toggling a bookmark fails', async () => {
    const user = userEvent.setup();
    mockFetch((url, method) =>
      url.includes('/bookmark') && method === 'PATCH' ? json({ success: false, error: 'DB locked' }, 500) : undefined
    );
    render(<App />);
    await user.click(await screen.findByRole('button', { name: /^Bookmark$/i }, { timeout: 5000 }));

    const alert = await screen.findByTestId('toast');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent("Couldn't update the bookmark");
    expect(alert).toHaveTextContent('DB locked');
    expect(console.error).toHaveBeenCalledWith('Failed to toggle bookmark:', expect.any(Error));
  });

  it('keeps the Keywords dialog open with an inline error when saving a domain fails', async () => {
    const user = userEvent.setup();
    localStorage.setItem('tt_section', 'keywords');
    mockFetch((url, method) =>
      url === '/api/tracks' && method === 'POST'
        ? json({ success: false, error: 'Name already exists' }, 409)
        : undefined
    );
    render(<App />);

    await user.click(await screen.findByRole('button', { name: /Add domain/i }));
    const dialog = screen.getByRole('dialog', { name: 'Add domain' });
    await user.type(within(dialog).getByLabelText('Domain name'), 'Roads');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(within(dialog).getByRole('alert')).toHaveTextContent('Name already exists');
    });
    expect(screen.getByRole('dialog', { name: 'Add domain' })).toBeInTheDocument();
    // The dialog's own message is the only error: no duplicate toast.
    expect(screen.queryByTestId('toast')).not.toBeInTheDocument();
  });

  it('closes the Keywords dialog and confirms with a toast when saving succeeds', async () => {
    const user = userEvent.setup();
    localStorage.setItem('tt_section', 'keywords');
    mockFetch();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: /Add domain/i }));
    const dialog = screen.getByRole('dialog', { name: 'Add domain' });
    await user.type(within(dialog).getByLabelText('Domain name'), 'Roads');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add domain' })).not.toBeInTheDocument());
    const toast = await screen.findByTestId('toast');
    expect(toast).toHaveAttribute('role', 'status');
    expect(toast).toHaveTextContent('Domain added');
  });

  it('keeps the delete-domain dialog open with an inline error when deleting fails', async () => {
    const user = userEvent.setup();
    localStorage.setItem('tt_section', 'keywords');
    mockFetch((url, method) =>
      url.startsWith('/api/tracks/') && method === 'DELETE' ? json({ success: false, error: 'In use' }, 500) : undefined
    );
    render(<App />);

    await user.click(await screen.findByRole('button', { name: 'Delete Renewable Energy' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete this domain?' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('In use'));
    expect(screen.getByRole('dialog', { name: 'Delete this domain?' })).toBeInTheDocument();
  });
});
