import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { StructuredSummary } from '../../src/client/components/inbox/StructuredSummary.js';
import type { TenderSummary } from '../../src/shared/types.js';

const base: TenderSummary = {
  scope: '40KW hybrid solar power system at IBA Community College Khairpur.',
  buyer: 'Sukkur IBA University',
  location: null,
  keyDates: [],
  whoCanBid: [],
  money: [],
  howToBid: [],
  documents: [],
  source: 'listing',
  generatedAt: '2026-12-11T00:00:00.000Z'
};

describe('StructuredSummary source line', () => {
  it('says which attached files were left out', () => {
    render(
      <StructuredSummary
        summary={{ ...base, sourceNote: 'The attached files are not tender documents (pay order).' }}
      />
    );
    expect(
      screen.getByText('From the portal listing only. The attached files are not tender documents (pay order).')
    ).toBeTruthy();
  });

  it('keeps the plain source line when nothing was left out', () => {
    render(<StructuredSummary summary={base} />);
    expect(screen.getByText('From the portal listing only; updates when documents arrive')).toBeTruthy();
  });

  it('renders consolidated quick-facts and registrations from summary or legacy bidBrief', () => {
    render(
      <StructuredSummary
        summary={{
          ...base,
          bidSecurity: '2% CDR',
          bidMethod: 'Single Stage - Two Envelope',
          requiredRegistrations: ['PEC C-4', 'KPRA']
        }}
        bidBrief={{
          bidSecurityAmount: '1% CDR',
          tenderFee: 'PKR 2,000',
          bidMethod: 'Legacy Method',
          requiredRegistrations: ['NTN'],
          requiredExperience: null,
          deliverablesSummary: []
        }}
      />
    );
    expect(screen.getByTestId('summary-quick-facts')).toBeTruthy();
    expect(screen.getByText('2% CDR')).toBeTruthy();
    expect(screen.getByText('PKR 2,000')).toBeTruthy();
    expect(screen.getByText('Single Stage - Two Envelope')).toBeTruthy();
    expect(screen.getByText('PEC C-4')).toBeTruthy();
    expect(screen.getByText('KPRA')).toBeTruthy();
  });
});
