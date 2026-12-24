import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FactRegisterPanel } from '../../src/client/components/sources/vault/facts/FactRegisterPanel.js';
import type { FirmFact } from '../../src/shared/factTypes.js';
import type { CompanyProfile } from '../../src/shared/types.js';

const company = {
  id: 'c1',
  legal_name: 'Example Assessments Ltd',
  short_name: 'EA',
  annual_turnover_pkr: '50 million'
} as CompanyProfile;
const fact: FirmFact = {
  id: 'f1',
  company_id: 'c1',
  fact_key: 'professional_staff',
  label: 'Professional staff',
  value_number: 1500,
  value_text: null,
  unit: 'staff',
  period_start: null,
  period_year: 2020,
  completion: 'not_applicable',
  proof_item_id: null,
  proof_page: null,
  proof_title: null,
  confirmed_at: '2020-07-01',
  created_at: '2020-07-01',
  updated_at: '2020-07-01'
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('Fact register panel (EX-1a)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('shows each fact with its value and says when it has no proof', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        json(url.includes('project-counts') ? [{ company_id: 'c1', with_certificate: 2, total: 3 }] : [fact])
      )
    );
    render(<FactRegisterPanel companies={[company]} documents={[]} selectedCompanyId="c1" />);
    expect(await screen.findByText('1,500 staff', { exact: false })).toBeTruthy();
    expect(screen.getByText('No proof')).toBeTruthy();
    const record = screen.getByTestId('fact-company-record').textContent ?? '';
    expect(record).toContain('turnover 50 million');
    await waitFor(() => expect(screen.getByTestId('fact-company-record').textContent).toContain('2 with a completion'));
  });

  it('saves a new fact and shows why a second value is refused', async () => {
    const calls: Array<{ url: string; method: string; body: string }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, method: init?.method ?? 'GET', body: String(init?.body ?? '') });
        if (init?.method === 'POST') return json({ success: false, message: 'Already recorded as 9 years.' }, 409);
        return json([]);
      })
    );
    const user = userEvent.setup();
    render(<FactRegisterPanel companies={[company]} documents={[]} selectedCompanyId="c1" />);
    await user.click(await screen.findByRole('button', { name: 'Add fact' }));
    await user.selectOptions(screen.getByLabelText('Fact'), 'years_in_business');
    await user.type(screen.getByLabelText(/^Value/), '10');
    await user.type(screen.getByLabelText('Year it is for'), '2020');
    await user.click(screen.getByRole('button', { name: 'Save fact' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Already recorded'));
    const post = calls.find(c => c.method === 'POST');
    expect(post?.url).toBe('/api/vault/facts');
    expect(JSON.parse(post?.body ?? '{}')).toMatchObject({
      company_id: 'c1',
      fact_key: 'years_in_business',
      value_text: '10',
      period_year: 2020
    });
  });
});
