import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { VaultTab, expiryStatus } from '../../src/client/components/sources/VaultTab.js';

type Routes = Record<string, unknown>;
const mockVault = (routes: Routes) => {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(input)}`;
    const body = key in routes ? routes[key] : String(input) in routes ? routes[String(input)] : {};
    return { ok: true, json: async () => body } as Response;
  });
  vi.spyOn(global, 'fetch').mockImplementation(fetchMock as typeof fetch);
  return fetchMock;
};

describe('Firm Vault (3.6)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('guides a new user with three steps and opens the company dialog', async () => {
    const user = userEvent.setup();
    mockVault({
      '/api/vault/companies': [],
      '/api/vault/documents': [],
      '/api/vault/cards': [],
      '/api/vault/warnings': { expiringStatutoryCards: [] }
    });
    render(<VaultTab />);
    expect(await screen.findByRole('heading', { name: 'Start by adding your company' })).toBeInTheDocument();
    const steps = within(screen.getByTestId('vault-get-started')).getAllByRole('listitem');
    expect(steps).toHaveLength(3);
    expect(steps[2]).toHaveTextContent(/Gap analysis/);
    expect(steps[1]).toHaveTextContent(/Proposal Studio/);
    // Documents and cards wait until a company exists.
    expect(screen.queryByRole('button', { name: 'Upload documents' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Add company' }));
    const dialog = screen.getByRole('dialog', { name: 'Add company' });
    expect(within(dialog).getByLabelText('Legal name *')).toBeInTheDocument();
  });

  it('adds a card from a dialog and shows expiry status chips', async () => {
    const user = userEvent.setup();
    const now = Date.now();
    const iso = (days: number) => new Date(now + days * 86_400_000).toISOString().slice(0, 10);
    const fetchMock = mockVault({
      '/api/vault/companies': [{ id: 'c1', legal_name: 'Apex Ltd', short_name: 'Apex' }],
      '/api/vault/documents': [],
      'GET /api/vault/cards': [
        {
          id: 'k1',
          company_id: 'c1',
          card_type: 'statutory_proof',
          title: 'Old NTN',
          verified: 1,
          valid_until: iso(-3),
          fields: {}
        },
        {
          id: 'k2',
          company_id: 'c1',
          card_type: 'statutory_proof',
          title: 'PEC',
          verified: 1,
          valid_until: iso(10),
          fields: {}
        },
        {
          id: 'k3',
          company_id: 'c1',
          card_type: 'statutory_proof',
          title: 'SECP',
          verified: 0,
          valid_until: iso(200),
          fields: {}
        }
      ],
      '/api/vault/warnings': { expiringStatutoryCards: [] },
      'POST /api/vault/cards': { success: true }
    });
    render(<VaultTab />);
    await screen.findByText('Old NTN');
    const chips = screen.getAllByTestId('card-expiry').map(c => c.textContent);
    expect(chips[0]).toMatch(/^Expired /);
    expect(chips[1]).toMatch(/^Expires in (9|10) days$/);
    expect(chips[2]).toMatch(/^Valid until /);

    await user.click(screen.getByRole('button', { name: 'Add card' }));
    const dialog = screen.getByRole('dialog', { name: 'Add card' });
    await user.type(within(dialog).getByLabelText('Title or credential *'), 'PSEB Registration');
    await user.click(within(dialog).getByRole('button', { name: 'Add card' }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/api/vault/cards', expect.objectContaining({ method: 'POST' }))
    );
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add card' })).toBeNull());
  });

  it('expiryStatus labels expired, soon and later dates', () => {
    const now = new Date('2026-12-02T12:00:00').getTime();
    expect(expiryStatus(null, now)).toBeNull();
    expect(expiryStatus('2026-12-01', now)?.tone).toBe('danger');
    expect(expiryStatus('2026-12-02', now)?.label).toBe('Expires today');
    expect(expiryStatus('2026-12-20', now)).toEqual({ tone: 'warn', label: 'Expires in 18 days' });
    expect(expiryStatus('2027-06-01', now)?.tone).toBe('neutral');
  });
});
