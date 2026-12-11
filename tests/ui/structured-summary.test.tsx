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
});
