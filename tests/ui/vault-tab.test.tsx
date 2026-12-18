import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { VaultTab, expiryStatus } from '../../src/client/components/sources/VaultTab.js';
import { Dialog } from '../../src/client/ui/index.js';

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

  it('loads once even when the parent passes a new warnings callback on every render (CL-1)', async () => {
    const fetchMock = mockVault({
      '/api/vault/companies': [],
      '/api/vault/documents': [],
      '/api/vault/cards': [],
      '/api/vault/warnings': { expiringStatutoryCards: [{ id: 'w1', title: 'NTN', is_expired: true }] }
    });
    const seen: number[] = [];
    // Like the old App wiring: a new arrow each render that also makes the parent re-render.
    function Parent() {
      const [, setCount] = useState(0);
      return (
        <VaultTab
          onWarningsChange={count => {
            seen.push(count);
            setCount(c => c + 1);
          }}
        />
      );
    }
    render(<Parent />);
    await screen.findByRole('heading', { name: 'Start by adding your company' });
    await new Promise(r => setTimeout(r, 50));
    const warningCalls = fetchMock.mock.calls.filter(([url]) => String(url) === '/api/vault/warnings');
    expect(warningCalls).toHaveLength(1);
    expect(seen).toEqual([1]);
  });

  it('expiryStatus labels expired, soon and later dates', () => {
    const now = new Date('2026-12-02T12:00:00').getTime();
    expect(expiryStatus(null, now)).toBeNull();
    expect(expiryStatus('2026-12-01', now)?.tone).toBe('danger');
    expect(expiryStatus('2026-12-02', now)?.label).toBe('Expires today');
    expect(expiryStatus('2026-12-20', now)).toEqual({ tone: 'warn', label: 'Expires in 18 days' });
    expect(expiryStatus('2027-06-01', now)?.tone).toBe('neutral');
  });

  it('opens Add company in a landscape xl dialog with grouped sections and accessible uploaders', async () => {
    const user = userEvent.setup();
    mockVault({
      '/api/vault/companies': [],
      '/api/vault/documents': [],
      '/api/vault/cards': [],
      '/api/vault/warnings': { expiringStatutoryCards: [] }
    });
    render(<VaultTab />);
    await user.click(await screen.findByRole('button', { name: /Add company/i }));
    const dialog = screen.getByRole('dialog', { name: 'Add company' });
    expect(dialog.className).toContain('max-w-4xl');
    expect(within(dialog).getByRole('heading', { name: 'Company identity' })).toBeInTheDocument();
    expect(within(dialog).getByRole('heading', { name: /Tax & statutory registrations/i })).toBeInTheDocument();
    expect(within(dialog).getByRole('heading', { name: 'Authorized signatory' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /Brand assets/i })).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Upload company logo')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Upload letterhead')).toBeInTheDocument();
  });

  it('supports company role, entity type, dynamic PEC registrations, and collapsed JV brand assets (V-1)', async () => {
    const user = userEvent.setup();
    mockVault({
      '/api/vault/companies': [
        {
          id: 'c1',
          legal_name: 'Alpha Ltd',
          short_name: 'Alpha',
          firm_role: 'own_primary',
          registrations: [
            { id: 'r1', authorityKey: 'ntn', authorityLabel: 'NTN (FBR)', regNo: '1234567-8' },
            { id: 'r2', authorityKey: 'pec', authorityLabel: 'PEC', regNo: '999', pecCategory: 'C-2' }
          ]
        },
        {
          id: 'c2',
          legal_name: 'Beta JV',
          short_name: 'Beta',
          firm_role: 'jv_partner',
          registrations: []
        }
      ],
      '/api/vault/documents': [],
      '/api/vault/cards': [],
      '/api/vault/warnings': { expiringStatutoryCards: [] },
      '/api/vault/registration-types': []
    });
    render(<VaultTab />);
    expect(await screen.findByText('Primary')).toBeInTheDocument();
    expect(screen.getByText('JV Partner')).toBeInTheDocument();
    expect(screen.getByText('NTN (FBR) 1234567-8')).toBeInTheDocument();
    expect(screen.getByText('PEC C-2')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Add company/i }));
    const dialog = screen.getByRole('dialog', { name: 'Add company' });

    // Switching role to jv_partner collapses Brand assets
    await user.selectOptions(within(dialog).getByLabelText('Company role'), 'jv_partner');
    expect(within(dialog).queryByLabelText('Upload company logo')).toBeNull();

    // Selecting entity type
    await user.selectOptions(within(dialog).getByLabelText('Entity type'), 'sole_prop');
    expect(within(dialog).getByLabelText('Entity type')).toHaveValue('sole_prop');

    // Adding a PEC registration shows Category, Codes, License No., and Valid until
    await user.click(within(dialog).getByRole('button', { name: /Add registration/i }));
    await user.selectOptions(within(dialog).getByLabelText('Registration authority'), 'pec');
    expect(within(dialog).getByLabelText('PEC Category')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('PEC Codes')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('PEC License No.')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Valid until')).toBeInTheDocument();
  });

  it('Dialog supports md, lg, and xl landscape sizes', () => {
    const { rerender } = render(
      <Dialog open={true} onClose={() => undefined} title="Medium">
        Body
      </Dialog>
    );
    expect(screen.getByRole('dialog', { name: 'Medium' }).className).toContain('max-w-md');
    rerender(
      <Dialog open={true} onClose={() => undefined} title="Large" size="lg">
        Body
      </Dialog>
    );
    expect(screen.getByRole('dialog', { name: 'Large' }).className).toContain('max-w-2xl');
    rerender(
      <Dialog open={true} onClose={() => undefined} title="XL" size="xl">
        Body
      </Dialog>
    );
    expect(screen.getByRole('dialog', { name: 'XL' }).className).toContain('max-w-4xl');
  });
});
