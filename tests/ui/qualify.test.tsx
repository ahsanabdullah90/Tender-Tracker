import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QualifyPanel } from '../../src/client/components/studio/qualify/QualifyPanel.js';
import type { QualifyReport } from '../../src/shared/qualify.js';
import type { Tender } from '../../src/shared/types.js';

const report: QualifyReport = {
  tender_id: 't1',
  team: ['EA'],
  conditions: [
    { id: 'c1', text: 'In business for 15 years', source: 'RFP.pdf p.2', result: 'fail', note: 'Short.', claims: [] }
  ],
  criteria: [
    {
      id: 'k1',
      text: 'Similar assignments',
      source: 'RFP.pdf p.5',
      scoring: 'counted',
      max: 20,
      strict: 8,
      accepted: 12,
      strict_band: '2 projects = 8 marks',
      accepted_band: '3 projects = 12 marks',
      next: '1 project more gives 12 marks',
      flags: [],
      claims: []
    }
  ],
  totals: {
    marks: 20,
    counted: 20,
    judged: 0,
    unset: 0,
    unchecked: 0,
    strict: 8,
    accepted: 12,
    judged_share: 0
  },
  pass_mark: { marks: 14, from: 'Pass mark 14' },
  pass_mark_check: null,
  price_lines: 0,
  needs_judged: null,
  verdict: 'skip',
  reasons: ['Not met: In business for 15 years'],
  questions: [],
  earlier_lines: 0
};

const tender = (pipeline_status: string) => ({ id: 't1', title: 'T', pipeline_status }) as unknown as Tender;

function mockApi() {
  const calls: { url: string; method: string; body: unknown }[] = [];
  vi.spyOn(global, 'fetch').mockImplementation((async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(url),
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : null
    });
    const body = String(url).endsWith('/qualify') ? report : { success: true };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch);
  return calls;
}

afterEach(() => vi.restoreAllMocks());

describe('Qualify panel (EX-1b)', () => {
  it('shows the verdict, the marks and each line, then drops an untracked tender with one tap', async () => {
    const calls = mockApi();
    const updated = vi.fn();
    const user = userEvent.setup();
    render(<QualifyPanel tender={tender('New Opportunity')} onTenderUpdated={updated} />);

    expect(await screen.findByText('Skip')).toBeInTheDocument();
    expect(screen.getByText('8 of 20 marks proven')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /can we bid/i }));
    expect(screen.getByText('Proven 8 of 20 · if accepted 12')).toBeInTheDocument();
    expect(screen.getByText('Not met')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'No partner' }));
    await waitFor(() => expect(updated).toHaveBeenCalled());
    expect(calls.find(c => c.method === 'PATCH')).toMatchObject({
      url: expect.stringContaining('/api/tenders/t1/status'),
      body: { status: 'Passed', pass_reason: 'No partner' }
    });
    expect(screen.getByText('Dropped: No partner.')).toBeInTheDocument();
  });

  it('asks again before dropping a tracked bid', async () => {
    const calls = mockApi();
    const user = userEvent.setup();
    render(<QualifyPanel tender={tender('Planned')} />);

    await user.click(await screen.findByRole('button', { name: 'Too little time' }));
    expect(calls.some(c => c.method === 'PATCH')).toBe(false);
    expect(screen.getByText(/moves to the Recycle Bin/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Drop the bid' }));
    await waitFor(() => expect(calls.some(c => c.method === 'PATCH')).toBe(true));
  });
});
