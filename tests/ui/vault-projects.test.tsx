// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ProjectsRegisterPanel } from '../../src/client/components/sources/vault/projects/ProjectsRegisterPanel';
import { StudioBestProjects } from '../../src/client/components/studio/StudioBestProjects';
import { parsePkr } from '../../src/client/components/sources/vault/projects/projectFormState';
import type { FirmProject, FirmProjectSuggestion } from '../../src/shared/firmProjects';
import type { CompanyProfile } from '../../src/shared/types';

const now = new Date().toISOString();
const companies = [
  { id: 'c1', legal_name: 'DNK Education Services', short_name: 'DNK', created_at: now, updated_at: now }
] as CompanyProfile[];

const saved: FirmProject = {
  id: 'p1',
  company_id: 'c1',
  title: 'LMS rollout',
  client: 'HED KP',
  value_pkr: 45_000_000,
  end_date: '2025-06-30',
  role: 'lead',
  confirmed_at: now,
  created_at: now,
  updated_at: now
};

const suggestion: FirmProjectSuggestion = {
  source_card_id: 'k1',
  card_title: 'Teacher portal',
  draft: {
    company_id: 'c1',
    title: 'Teacher portal',
    client: 'Education Department',
    value_pkr: 20_000_000,
    role: 'lead',
    source_card_id: 'k1'
  },
  missing: ['completion date', 'sector']
};

describe('Projects register panel (V1)', () => {
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];

  beforeEach(() => {
    calls.length = 0;
    let projects = [saved];
    let suggestions = [suggestion];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ url, method, body });
        const ok = (data: unknown, status = 200) => ({ ok: true, status, json: async () => data });
        if (method === 'POST' && url === '/api/vault/projects') {
          projects = [...projects, { ...saved, id: 'p2', title: body.title }];
          suggestions = [];
          return ok({ success: true, project: projects[1] }, 201);
        }
        if (method === 'DELETE') {
          projects = [];
          return ok({ success: true });
        }
        if (url.startsWith('/api/vault/projects/suggestions')) return ok({ suggestions });
        return ok({ projects });
      })
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('lists confirmed projects and suggestions, and saves a suggestion only after the operator confirms it', async () => {
    const user = userEvent.setup();
    render(<ProjectsRegisterPanel companies={companies} documents={[]} selectedCompanyId={null} />);
    expect(await screen.findByText('LMS rollout')).toBeTruthy();
    expect(screen.getByText('1 confirmed')).toBeTruthy();
    expect(screen.getByText(/missing: completion date, sector/)).toBeTruthy();
    expect(calls.some(c => c.method === 'POST')).toBe(false);

    await user.click(screen.getByRole('button', { name: 'Review and confirm Teacher portal' }));
    expect(await screen.findByText(/The card did not say: completion date, sector/)).toBeTruthy();
    expect((screen.getByLabelText('Project title') as HTMLInputElement).value).toBe('Teacher portal');
    expect(calls.some(c => c.method === 'POST')).toBe(false);

    await user.click(screen.getByRole('button', { name: 'Confirm and save' }));
    await waitFor(() => expect(calls.some(c => c.method === 'POST')).toBe(true));
    const post = calls.find(c => c.method === 'POST')!;
    expect(post.body).toMatchObject({
      company_id: 'c1',
      title: 'Teacher portal',
      value_pkr: 20_000_000,
      source_card_id: 'k1'
    });
    await waitFor(() => expect(screen.queryByText(/Suggested from your project cards/)).toBeNull());
  });

  it('refuses a form with no title or an unreadable value in plain words, without calling the server', async () => {
    const user = userEvent.setup();
    render(<ProjectsRegisterPanel companies={companies} documents={[]} selectedCompanyId="c1" />);
    await screen.findByText('LMS rollout');
    await user.click(screen.getByRole('button', { name: /Add project/ }));
    await user.click(screen.getByRole('button', { name: 'Save project' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Give the project a title');
    await user.type(screen.getByLabelText('Project title'), 'New job');
    await user.type(screen.getByLabelText('Contract value (PKR)'), 'lots');
    await user.click(screen.getByRole('button', { name: 'Save project' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Write the contract value as a number');
    expect(calls.some(c => c.method === 'POST')).toBe(false);
  });

  it('deletes a project from the register', async () => {
    const user = userEvent.setup();
    render(<ProjectsRegisterPanel companies={companies} documents={[]} selectedCompanyId={null} />);
    await user.click(await screen.findByRole('button', { name: 'Delete project LMS rollout' }));
    await waitFor(() =>
      expect(calls.some(c => c.method === 'DELETE' && c.url === '/api/vault/projects/p1')).toBe(true)
    );
    await waitFor(() => expect(screen.getByText(/No confirmed projects yet/)).toBeTruthy());
  });
});

describe('parsePkr (V1)', () => {
  it('reads rupees the way the operator writes them', () => {
    expect(parsePkr('45,000,000')).toBe(45_000_000);
    expect(parsePkr('45 million')).toBe(45_000_000);
    expect(parsePkr('PKR 4.5m')).toBe(4_500_000);
    expect(parsePkr('2 crore')).toBe(20_000_000);
    expect(parsePkr('lots')).toBeNull();
    expect(parsePkr('')).toBeNull();
  });
});

describe('Best projects strip (V1)', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const stub = (body: unknown) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, status: 200, json: async () => body }))
    );

  it('shows each best project with its reasons and whether it meets the RFP minimums', async () => {
    stub({
      best: [
        {
          project: saved,
          score: 90,
          qualifies: true,
          similar: true,
          reasons: ['Same subject: lms', 'Same funder: World Bank']
        },
        {
          project: { ...saved, id: 'p9', title: 'Small pilot', value_pkr: 1_000_000 },
          score: 20,
          qualifies: false,
          similar: true,
          reasons: ['Value PKR 1M is below the PKR 20M minimum']
        },
        {
          project: { ...saved, id: 'p8', title: 'Road survey' },
          score: 10,
          qualifies: true,
          similar: false,
          reasons: ['No words in common with the RFP subject']
        }
      ],
      considered: 4,
      criteria: { sectorWords: [] }
    });
    render(<StudioBestProjects tenderId="t1" bidTeamKey="c1" />);
    expect(await screen.findByText('Best projects for this bid (3 of 4)')).toBeTruthy();
    expect(screen.getByText('Same subject: lms')).toBeTruthy();
    expect(screen.getByText('Meets the RFP minimums')).toBeTruthy();
    expect(screen.getByText('Below the RFP minimums')).toBeTruthy();
    expect(screen.getByText('Different subject')).toBeTruthy();
  });

  it('points to the Vault when no projects are confirmed, and stays hidden on an odd response', async () => {
    stub({ best: [], considered: 0, criteria: { sectorWords: [] } });
    const { unmount } = render(<StudioBestProjects tenderId="t1" bidTeamKey="" />);
    expect(await screen.findByTestId('best-projects-empty')).toBeTruthy();
    unmount();
    stub({ nothing: true });
    render(<StudioBestProjects tenderId="t2" bidTeamKey="" />);
    await new Promise(r => setTimeout(r, 20));
    expect(screen.queryByTestId('best-projects')).toBeNull();
    expect(screen.queryByTestId('best-projects-empty')).toBeNull();
  });
});
