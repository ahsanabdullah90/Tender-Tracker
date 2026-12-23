import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AddProfileDialog } from '../../src/client/components/shell/profile/AddProfileDialog.js';
import { AlsoInTag } from '../../src/client/components/shell/profile/AlsoInTag.js';
import { ProfileProvider } from '../../src/client/components/shell/profile/ProfileProvider.js';
import { ProfileSwitcher } from '../../src/client/components/shell/profile/ProfileSwitcher.js';
import { apiJson } from '../../src/client/utils/apiClient.js';
import { getActiveProfileId, setActiveProfileId, withProfileQuery } from '../../src/client/utils/profileContext.js';
import type { ProfileSummary } from '../../src/shared/profileAdmin.js';

const P1: ProfileSummary = {
  id: 'profile-1',
  name: 'Education',
  is_default: 1,
  created_at: '2026-12-01',
  tender_count: 40,
  backfill_pending: false
};
const P2: ProfileSummary = {
  id: 'profile-2',
  name: 'Roads',
  is_default: 0,
  created_at: '2026-12-23',
  tender_count: 0,
  backfill_pending: true
};

interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

function mockApi(routes: Record<string, unknown | ((call: Call) => unknown)>) {
  const calls: Call[] = [];
  vi.spyOn(global, 'fetch').mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k.toLowerCase()] = v));
    const call: Call = {
      method,
      url: String(input),
      headers,
      body: init?.body ? JSON.parse(String(init.body)) : undefined
    };
    calls.push(call);
    const hit = routes[`${method} ${call.url}`];
    if (hit === undefined) return { ok: false, status: 404, json: async () => ({ message: 'no route' }) } as Response;
    const data = typeof hit === 'function' ? (hit as (c: Call) => unknown)(call) : hit;
    return { ok: true, status: 200, json: async () => data } as Response;
  }) as typeof fetch);
  return calls;
}

describe('the profile of this browser (P-3)', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('sends nothing with no profile chosen, and X-Profile-Id once one is', async () => {
    const calls = mockApi({ 'GET /api/x': {} });
    await apiJson('/api/x');
    expect(calls[0].headers['x-profile-id']).toBeUndefined();
    setActiveProfileId('profile-2');
    await apiJson('/api/x', { headers: { 'X-Test': '1' } });
    expect(calls[1].headers).toMatchObject({ 'x-profile-id': 'profile-2', 'x-test': '1' });
  });

  it('adds ?profile= to links the browser opens itself', () => {
    expect(withProfileQuery('/api/export/ics?scope=pipeline')).toBe('/api/export/ics?scope=pipeline');
    setActiveProfileId('profile-2');
    expect(withProfileQuery('/api/export/ics?scope=pipeline')).toBe('/api/export/ics?scope=pipeline&profile=profile-2');
    expect(withProfileQuery('/api/proposals/drafts/d1/download')).toBe(
      '/api/proposals/drafts/d1/download?profile=profile-2'
    );
  });

  it('picks the stored profile, falls back to the default for an unknown one, and shows the tag only for shared tenders', async () => {
    mockApi({
      'GET /api/profiles': { profiles: [P1, P2], default_id: 'profile-1' },
      'GET /api/profiles/also-in': { t1: ['Roads'] }
    });
    setActiveProfileId('profile-gone');
    render(
      <ProfileProvider>
        <AlsoInTag tenderId="t1" />
        <AlsoInTag tenderId="t2" />
      </ProfileProvider>
    );
    expect(await screen.findByText('Also in Roads')).toBeInTheDocument();
    expect(screen.getAllByTestId('also-in-tag')).toHaveLength(1);
    expect(getActiveProfileId()).toBe('profile-1');
  });

  it('shows the switcher only with two profiles and switches by storing the choice', async () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    const user = userEvent.setup();
    mockApi({
      'GET /api/profiles': { profiles: [P1, P2], default_id: 'profile-1' },
      'GET /api/profiles/also-in': {}
    });
    render(
      <ProfileProvider>
        <ProfileSwitcher />
      </ProfileProvider>
    );
    const select = await screen.findByLabelText('Profile');
    expect(
      within(select)
        .getAllByRole('option')
        .map(o => o.textContent)
    ).toEqual(['Education', 'Roads', '+ Add profile…']);
    await user.selectOptions(select, 'profile-2');
    expect(getActiveProfileId()).toBe('profile-2');
    expect(reload).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('shows no switcher and no tag with one profile', async () => {
    mockApi({ 'GET /api/profiles': { profiles: [P1], default_id: 'profile-1' } });
    render(
      <ProfileProvider>
        <ProfileSwitcher />
        <AlsoInTag tenderId="t1" />
        <p>app</p>
      </ProfileProvider>
    );
    expect(await screen.findByText('app')).toBeInTheDocument();
    expect(screen.queryByLabelText('Profile')).toBeNull();
    expect(screen.queryByTestId('also-in-tag')).toBeNull();
  });
});

describe('+ Add profile (P-3)', () => {
  afterEach(() => vi.restoreAllMocks());

  const baseRoutes = {
    'GET /api/profiles/new-defaults': {
      rules: { excludeRepairMaintenance: true, minTenderValuePkr: 25_000_000 },
      keyword_sources: [{ id: 'profile-1', name: 'Education', group_count: 6 }]
    },
    'POST /api/profiles': { id: 'profile-2', profiles: [P1, P2] }
  };

  it('starts from Profile 1’s rules, creates the profile, then asks about old tenders with a count and a cost', async () => {
    const user = userEvent.setup();
    const onCreated = vi.fn();
    const calls = mockApi({
      ...baseRoutes,
      'GET /api/profiles/profile-2/backfill-preview': {
        profile_id: 'profile-2',
        group_count: 3,
        open_listings: 120,
        matching_listings: 18,
        fit_checks: 18,
        estimated_cost_usd: 0.01
      },
      'POST /api/profiles/profile-2/backfill': { profile_id: 'profile-2', added: 18 }
    });
    render(<AddProfileDialog open onClose={() => {}} onCreated={onCreated} onSwitch={() => {}} />);
    const floor = await screen.findByLabelText(/Leave out tenders worth up to/);
    await waitFor(() => expect(floor).toHaveValue(25));
    expect(screen.getByLabelText(/repair and maintenance/)).toBeChecked();

    await user.type(screen.getByLabelText(/^Name/), 'Roads');
    await user.type(screen.getByLabelText(/What this profile wants/), 'Road works');
    await user.clear(floor);
    await user.type(floor, '10');
    await user.selectOptions(screen.getByLabelText(/^Keyword groups/), 'profile-1');
    await user.click(screen.getByRole('button', { name: 'Add profile' }));

    const create = calls.find(c => c.method === 'POST' && c.url === '/api/profiles');
    expect(create?.body).toMatchObject({
      name: 'Roads',
      fit_description: 'Road works',
      rules: { excludeRepairMaintenance: true, minTenderValuePkr: 10_000_000 },
      copy_keywords_from: 'profile-1'
    });
    expect(onCreated).toHaveBeenCalled();

    // Nothing is taken up until the operator says yes, and they see the count and the cost first.
    expect(await screen.findByText(/18 of 120 open stored tenders/)).toBeInTheDocument();
    expect(screen.getByText('$0.01')).toBeInTheDocument();
    expect(calls.some(c => c.url.endsWith('/backfill'))).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Take up 18 old tenders' }));
    await waitFor(() => expect(calls.find(c => c.url.endsWith('/backfill'))?.body).toEqual({ action: 'apply' }));
    expect(await screen.findByText(/18 old tenders taken up/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Switch to Roads' })).toBeInTheDocument();
  });

  it('"Not now" leaves the old tenders out, and a profile with no keyword groups cannot take any', async () => {
    const user = userEvent.setup();
    const calls = mockApi({
      ...baseRoutes,
      'GET /api/profiles/profile-2/backfill-preview': {
        profile_id: 'profile-2',
        group_count: 0,
        open_listings: 120,
        matching_listings: 0,
        fit_checks: 0,
        estimated_cost_usd: 0
      },
      'POST /api/profiles/profile-2/backfill': { profiles: [P1, P2] }
    });
    render(<AddProfileDialog open onClose={() => {}} onCreated={() => {}} onSwitch={() => {}} />);
    await user.type(await screen.findByLabelText(/^Name/), 'Roads');
    await user.click(screen.getByRole('button', { name: 'Add profile' }));
    expect(await screen.findByText(/no keyword groups yet/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Take up old tenders' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(calls.find(c => c.url.endsWith('/backfill'))?.body).toEqual({ action: 'skip' }));
  });
});
