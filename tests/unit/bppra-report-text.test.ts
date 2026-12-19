import { describe, expect, it } from 'vitest';
import { buildBppraFullReportText } from '../../src/server/scrapers/bppra/bppraReportText.js';

describe('B-1: BPPRA full report text', () => {
  const payload = {
    BiddingData: JSON.stringify([
      { Bidding_ID: 106847, TSENumber: 'TSE-2627121231861', TenderName: 'Road works', ApprovedBudget: 1500000 }
    ]),
    EligibilityCriteria: [
      { EligibilityFactor: 'Registration', FactorDescription: 'PEC <b>license</b> required&nbsp;now' }
    ],
    TenderItems: JSON.stringify([
      { ItemName: 'Excavation', Quantity: 10, ItemDetail: 'Earthwork in <br/>cutting' },
      { ItemName: 'Asphalt', Quantity: 5, ItemDetail: null }
    ]),
    Remarks: 'Bids are invited from registered firms.',
    Empty: ''
  };

  it('keeps every field and every item row, not only a short digest', () => {
    const text = buildBppraFullReportText(payload);
    expect(text).toContain('Remarks: Bids are invited from registered firms.');
    expect(text).toContain('## Bidding Data (1)');
    expect(text).toContain('TSENumber: TSE-2627121231861');
    expect(text).toContain('Approved Budget: 1500000');
    expect(text).toContain('## Tender Items (2)');
    expect(text).toContain('Item Name: Excavation');
    expect(text).toContain('Item Name: Asphalt');
    expect(text).toContain('Factor Description: PEC license required now');
  });

  it('reduces HTML in values to plain text and skips empty values', () => {
    const text = buildBppraFullReportText(payload);
    expect(text).not.toMatch(/<[a-z/]/i);
    expect(text).toContain('Item Detail: Earthwork in cutting');
    expect(text).not.toContain('Empty:');
  });

  it('keeps a long report whole (far more than the 3 KB digest)', () => {
    const items = Array.from({ length: 400 }, (_, i) => ({
      ItemName: `Item number ${i}`,
      Quantity: i,
      ItemDetail: 'Detailed specification text that repeats '.repeat(5)
    }));
    const text = buildBppraFullReportText({ TenderItems: items });
    expect(text.length).toBeGreaterThan(50_000);
    expect(text).toContain('Item number 399');
    expect(text).toContain('## Tender Items (400)');
  });

  it('returns an empty string for a payload that is not an object', () => {
    expect(buildBppraFullReportText(null)).toBe('');
    expect(buildBppraFullReportText('text')).toBe('');
    expect(buildBppraFullReportText([1, 2])).toBe('');
  });
});
