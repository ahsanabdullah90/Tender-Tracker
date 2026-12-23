import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PersonnelSection } from '../../src/client/components/sources/vault/personnel/PersonnelSection.js';
import { KeyPositionsPanel } from '../../src/client/components/studio/KeyPositionsPanel.js';

type Calls = Array<{ method: string; url: string; body: unknown }>;

function mockApi(routes: Record<string, unknown>) {
  const calls: Calls = [];
  vi.spyOn(global, 'fetch').mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const url = String(input);
    calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const key = `${method} ${url}`;
    const body = key in routes ? routes[key] : {};
    return { ok: true, status: 200, json: async () => body } as Response;
  }) as typeof fetch);
  return calls;
}

const person = (over: Record<string, unknown> = {}) => ({
  id: 'p1',
  company_id: 'c1',
  full_name: 'Ayesha Khan',
  degrees: [{ level: 'masters', title: 'MSc Hydrology' }],
  total_years: 16,
  languages: [],
  availability: 'available',
  cv_item_id: null,
  source_card_id: null,
  confirmed: 1,
  notes: '',
  roles: [
    {
      id: 'r1',
      personnel_id: 'p1',
      title: 'Team Leader',
      organization: '',
      project: '',
      start_date: null,
      end_date: null
    }
  ],
  created_at: '',
  updated_at: '',
  ...over
});

describe('Vault personnel section (V2)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('lists people with their confirmed or draft state', async () => {
    mockApi({
      'GET /api/personnel?companyId=c1': [
        person(),
        person({ id: 'p2', full_name: 'Draft Dan', confirmed: 0, total_years: null })
      ],
      'GET /api/personnel/suggestions?companyId=c1': []
    });
    render(<PersonnelSection companyId="c1" documents={[]} />);
    expect(await screen.findByText('Ayesha Khan')).toBeInTheDocument();
    expect(screen.getByText('Draft Dan')).toBeInTheDocument();
    expect(screen.getByText('Confirmed')).toBeInTheDocument();
    expect(screen.getByText('Draft')).toBeInTheDocument();
    expect(screen.getByText(/years not recorded/)).toBeInTheDocument();
    expect(screen.getByText('1 confirmed')).toBeInTheDocument();
  });

  it('opens a CV-card suggestion for review and saves nothing until the operator confirms', async () => {
    const user = userEvent.setup();
    const calls = mockApi({
      'GET /api/personnel?companyId=c1': [],
      'GET /api/personnel/suggestions?companyId=c1': [
        {
          company_id: 'c1',
          full_name: 'Bilal Raza',
          degrees: [{ level: 'bachelors', title: 'BE Civil' }],
          total_years: 12,
          languages: [],
          availability: 'available',
          cv_item_id: null,
          source_card_id: 'card-9',
          notes: '',
          roles: [{ title: 'Procurement Expert', organization: '', project: '', start_date: null, end_date: null }],
          card_title: 'Bilal Raza',
          card_verified: false
        }
      ],
      'POST /api/personnel': person({ id: 'p9', full_name: 'Bilal Raza' })
    });
    render(<PersonnelSection companyId="c1" documents={[]} />);
    await user.click(await screen.findByRole('button', { name: 'Review Bilal Raza' }));

    const form = screen.getByRole('form', { name: 'Review person from CV card' });
    expect(within(form).getByDisplayValue('Bilal Raza')).toBeInTheDocument();
    expect(within(form).getByDisplayValue('12')).toBeInTheDocument();
    expect(calls.some(c => c.method === 'POST')).toBe(false);

    await user.click(within(form).getByRole('button', { name: 'Save and confirm' }));
    await waitFor(() => expect(calls.some(c => c.method === 'POST' && c.url === '/api/personnel')).toBe(true));
    const post = calls.find(c => c.method === 'POST')!;
    expect(post.body).toMatchObject({
      company_id: 'c1',
      full_name: 'Bilal Raza',
      confirmed: true,
      source_card_id: 'card-9',
      total_years: 12
    });
  });

  it('asks before deleting a person', async () => {
    const user = userEvent.setup();
    const calls = mockApi({
      'GET /api/personnel?companyId=c1': [person()],
      'GET /api/personnel/suggestions?companyId=c1': [],
      'DELETE /api/personnel/p1': { success: true }
    });
    render(<PersonnelSection companyId="c1" documents={[]} />);
    await user.click(await screen.findByRole('button', { name: 'Delete Ayesha Khan' }));
    expect(calls.some(c => c.method === 'DELETE')).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Yes, delete Ayesha Khan' }));
    await waitFor(() => expect(calls.some(c => c.method === 'DELETE' && c.url === '/api/personnel/p1')).toBe(true));
  });
});

describe('Studio key positions panel (V2)', () => {
  afterEach(() => vi.restoreAllMocks());

  const position = {
    id: 'a',
    title: 'Team Leader',
    min_years: 15,
    min_degree: 'masters',
    field: '',
    similar_roles: []
  };
  const candidate = {
    person_id: 'p1',
    full_name: 'Ayesha Khan',
    company_id: 'c1',
    score: 90,
    years: 16,
    degree: 'masters',
    meets_years: true,
    meets_degree: true,
    role_fit: 'exact',
    available: true,
    reasons: ['16 years (needs 15)'],
    flags: [],
    fully_meets: true
  };

  it('shows who fits each position and where the gaps are', async () => {
    mockApi({
      'GET /api/personnel/tender/t1/key-positions': {
        tender_id: 't1',
        source: 'ai',
        positions: [position, { ...position, id: 'b', title: 'Hydrologist', min_years: 10 }]
      },
      'GET /api/personnel/tender/t1/match': {
        tender_id: 't1',
        gap_count: 1,
        matches: [
          { position, candidates: [candidate], assigned: candidate, gaps: [] },
          {
            position: { ...position, id: 'b', title: 'Hydrologist', min_years: 10 },
            candidates: [],
            assigned: null,
            gaps: ['Nobody confirmed fits this position']
          }
        ]
      }
    });
    render(<KeyPositionsPanel tenderId="t1" />);
    expect(await screen.findByText('Read from the RFP')).toBeInTheDocument();
    expect(screen.getByText('1 gap')).toBeInTheDocument();
    expect(screen.getByText('Ayesha Khan')).toBeInTheDocument();
    expect(screen.getByText('Meets the minimums')).toBeInTheDocument();
    expect(screen.getByText(/Gap: Nobody confirmed fits this position/)).toBeInTheDocument();
  });

  it('saves hand-edited positions', async () => {
    const user = userEvent.setup();
    const calls = mockApi({
      'GET /api/personnel/tender/t1/key-positions': { tender_id: 't1', source: 'manual', positions: [] },
      'GET /api/personnel/tender/t1/match': { tender_id: 't1', gap_count: 0, matches: [] },
      'PUT /api/personnel/tender/t1/key-positions': { tender_id: 't1', source: 'manual', positions: [] }
    });
    render(<KeyPositionsPanel tenderId="t1" />);
    await user.click(await screen.findByRole('button', { name: 'Add position' }));
    await user.type(screen.getByLabelText('Position 1 title'), 'Team Leader');
    await user.type(screen.getByLabelText('Position 1 minimum years'), '15');
    await user.click(screen.getByRole('button', { name: 'Save positions' }));
    await waitFor(() => expect(calls.some(c => c.method === 'PUT')).toBe(true));
    const put = calls.find(c => c.method === 'PUT')!;
    expect(put.body).toMatchObject({ positions: [{ title: 'Team Leader', min_years: 15 }] });
  });
});
