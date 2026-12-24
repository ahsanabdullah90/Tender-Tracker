import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ClientsPanel } from '../../src/client/components/sources/portals/ClientsPanel.js';
import type { ClientsResponse } from '../../src/shared/clientTypes.js';
import type { PortalHealth } from '../../src/shared/types.js';

const portals = [
  { portal_id: 'pseb', portal_name: 'PSEB' },
  { portal_id: 'worldbank', portal_name: 'World Bank' }
] as PortalHealth[];

function response(): ClientsResponse {
  return {
    clients: [
      {
        id: 1,
        name: 'Quiet Org',
        newspaperOnly: false,
        coverage: 'covered',
        sources: [{ id: 1, kind: 'portal', portal_id: 'pseb', url: null, confirmed: true }],
        tenderCount: 4,
        lastSeenAt: '2026-09-01 04:00:00',
        quiet: true
      },
      {
        id: 2,
        name: 'New Org',
        newspaperOnly: false,
        coverage: 'suggested',
        sources: [{ id: 2, kind: 'portal', portal_id: 'worldbank', url: null, confirmed: false }],
        tenderCount: 1,
        lastSeenAt: null,
        quiet: false
      }
    ],
    quietDays: 60,
    summary: { total: 2, covered: 1, quiet: 1 },
    prompts: [{ tender_id: 't1', title: 'Supply of laptops', client_id: 2, client: 'New Org' }]
  };
}

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const body = url.includes('/found-via') ? { success: true, ...response(), prompts: [] } : response();
    return { ok: true, status: 200, json: async () => body } as Response;
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('Clients panel (EX-4a)', () => {
  it('shows the summary, the quiet client and the suggested source', async () => {
    render(<ClientsPanel portals={portals} />);
    const panel = await screen.findByTestId('clients-panel');
    expect(panel).toHaveTextContent('1 of 2 clients have a source.');
    expect(within(screen.getByTestId('client-1')).getByText('Quiet')).toBeInTheDocument();
    expect(within(screen.getByTestId('client-2')).getByText('Check suggested source')).toBeInTheDocument();
    expect(screen.getByTestId('client-2')).toHaveTextContent('World Bank (suggested)');
  });

  it('confirms the suggested source with Save', async () => {
    const user = userEvent.setup();
    render(<ClientsPanel portals={portals} />);
    await screen.findByTestId('clients-panel');
    await user.click(within(screen.getByTestId('client-2')).getByRole('button', { name: 'Set source' }));
    await user.click(within(screen.getByTestId('client-2')).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/clients/2',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({ newspaper_only: false, sources: [{ kind: 'portal', portal_id: 'worldbank' }] })
        })
      )
    );
  });

  it('asks where a tracked tender was found and saves the answer', async () => {
    const user = userEvent.setup();
    render(<ClientsPanel portals={portals} />);
    const prompts = await screen.findByTestId('found-via-prompts');
    expect(prompts).toHaveTextContent('Where did you find Supply of laptops (New Org)?');
    await user.click(within(prompts).getByRole('button', { name: 'Answer' }));
    expect(within(prompts).getByRole('button', { name: 'Save answer' })).toBeDisabled(); // nothing chosen yet
    await user.selectOptions(within(prompts).getByRole('combobox', { name: 'Where did you find it?' }), 'newspaper');
    await user.click(within(prompts).getByRole('button', { name: 'Save answer' }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/clients/found-via',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ tender_id: 't1', answer: 'newspaper' })
        })
      )
    );
    await waitFor(() => expect(screen.queryByTestId('found-via-prompts')).toBeNull());
  });

  it('confirms all suggested sources, and removes a client after a second press', async () => {
    const user = userEvent.setup();
    render(<ClientsPanel portals={portals} />);
    await user.click(await screen.findByRole('button', { name: 'Confirm all suggested (1)' }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/clients/confirm-suggested',
        expect.objectContaining({ method: 'POST' })
      )
    );
    const row = screen.getByTestId('client-2');
    await user.click(within(row).getByRole('button', { name: 'Set source' }));
    await user.click(within(row).getByRole('button', { name: 'Remove client' }));
    expect(fetchMock).not.toHaveBeenCalledWith('/api/clients/2', expect.objectContaining({ method: 'DELETE' }));
    await user.click(within(row).getByRole('button', { name: 'Confirm remove' }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/api/clients/2', expect.objectContaining({ method: 'DELETE' }))
    );
  });

  it('changes the quiet-days setting', async () => {
    const user = userEvent.setup();
    render(<ClientsPanel portals={portals} />);
    const input = await screen.findByLabelText('Days before a client counts as quiet');
    await user.clear(input);
    await user.type(input, '90');
    await user.tab();
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/clients/quiet-days',
        expect.objectContaining({ method: 'PUT', body: JSON.stringify({ days: 90 }) })
      )
    );
  });
});
