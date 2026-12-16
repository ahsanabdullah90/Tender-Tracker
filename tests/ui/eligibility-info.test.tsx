import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EligibilityChip, EligibilitySection } from '../../src/client/components/inbox/EligibilityInfo.js';
import type { EligibilityReport } from '../../src/shared/eligibility.js';
import type { Tender } from '../../src/shared/types.js';

const report: EligibilityReport = {
  generated_at: '2026-12-16T00:00:00.000Z',
  model: 'claude-haiku-5-5',
  verdict: 'knockout_gap',
  summary: 'Knockout gap: Needs PEC C-2; Vault holds C-4 \u2014 RFP p. 18.',
  lead: 'Acme',
  partner: null,
  rules: { clauses: [], jv: { allowed: null, maxPartners: null, leadSharePct: null, citation: null } },
  clauses: [
    {
      kind: 'pec_category',
      requirement: 'PEC category C-2',
      value: 'C-2',
      citation: '[RFP.pdf p.18]',
      status: 'gap',
      by: null,
      evidence: [],
      note: 'Needs PEC C-2; Vault holds C-4 \u2014 RFP p. 18'
    },
    {
      kind: 'registration',
      requirement: 'Valid NTN',
      value: 'NTN',
      citation: '[RFP.pdf p.3]',
      status: 'met',
      by: 'Acme',
      evidence: ['NTN 1234567-8'],
      note: ''
    }
  ]
};

const tender = (extra: Partial<Tender> = {}) => ({ id: 't-1', ...extra }) as Tender;

afterEach(() => vi.restoreAllMocks());

describe('Eligibility badge and section', () => {
  it('shows nothing until a check has run, then the verdict (with the JV partner)', () => {
    const { rerender } = render(<EligibilityChip tender={tender()} />);
    expect(screen.queryByTestId('eligibility-chip')).toBeNull();
    rerender(<EligibilityChip tender={tender({ eligibility_status: 'knockout_gap', eligibility_report: report })} />);
    expect(screen.getByText('Knockout gap')).toBeTruthy();
    rerender(
      <EligibilityChip
        tender={tender({
          eligibility_status: 'eligible_jv',
          eligibility_report: { ...report, verdict: 'eligible_jv', partner: 'Beta' }
        })}
      />
    );
    expect(screen.getByText('Eligible with JV (Beta)')).toBeTruthy();
  });

  it('lists each clause with its page and the gap note', () => {
    render(
      <EligibilitySection
        tender={tender({ eligibility_report: report, eligibility_status: 'knockout_gap' })}
        onTenderSaved={vi.fn()}
      />
    );
    expect(screen.getByText('PEC category C-2')).toBeTruthy();
    expect(screen.getByText('[RFP.pdf p.18]')).toBeTruthy();
    expect(screen.getByText('Needs PEC C-2; Vault holds C-4 \u2014 RFP p. 18')).toBeTruthy();
    expect(screen.getByText('Acme: NTN 1234567-8')).toBeTruthy();
  });

  it('runs Check eligibility and hands the saved tender back', async () => {
    const saved = tender({ eligibility_report: report, eligibility_status: 'knockout_gap' });
    const spy = vi.spyOn(global, 'fetch').mockImplementation(
      async () =>
        new Response(JSON.stringify({ success: true, eligibility_report: report, tender: saved }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
    );
    const onSaved = vi.fn();
    render(<EligibilitySection tender={tender()} onTenderSaved={onSaved} />);
    expect(screen.getByText(/Not checked yet/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Check eligibility' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(saved));
    const call = spy.mock.calls[0];
    expect(String(call[0])).toContain('/api/tenders/t-1/eligibility');
    expect(call[1]?.method).toBe('POST');
  });

  it('shows the error when the check fails', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(
      async () =>
        new Response(JSON.stringify({ success: false, message: 'This tender has no readable document text yet.' }), {
          status: 422,
          headers: { 'Content-Type': 'application/json' }
        })
    );
    render(<EligibilitySection tender={tender()} onTenderSaved={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Check eligibility' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
  });
});
