import { describe, expect, it } from 'vitest';
import { extractCorrigendumFields } from '../../src/server/services/corrigendumFieldExtractor.js';
import { buildCorrigendumChanges } from '../../src/server/services/corrigendumAlerts.js';
import { formatClosingDate } from '../../src/server/domain/dateParser.js';

const NOTICE = `
CORRIGENDUM No. 1
Tender No. WD/2026/114 for Construction of Boundary Wall
The following changes have been made in the bidding documents:
1. The last date for submission of bids has been extended to 30-12-2026 at 11:00 AM.
2. The bid opening date is revised to 30-12-2026 at 11:30 AM instead of 18-12-2026.
3. The pre-bid meeting scheduled on 10-12-2026 has been rescheduled to 15-12-2026 at 10:00 AM.
4. Bid security of Rs. 500,000/- has been revised to Rs. 350,000/-.
5. Clause 14.2 of the Instructions to Bidders has been replaced with the attached text.
All other terms and conditions remain the same.
`;

describe('Corrigendum field extraction (Alerts step 2)', () => {
  it('reads the new bid opening, pre-bid meeting and bid security with their old values', () => {
    const f = extractCorrigendumFields(NOTICE);
    expect(f.bidOpening).toEqual({ newIso: '2026-12-30T06:30:00.000Z', oldIso: expect.stringContaining('2026-12-18') });
    expect(f.preBidMeeting).toEqual({
      newIso: '2026-12-15T05:00:00.000Z',
      oldIso: expect.stringContaining('2026-12-10')
    });
    expect(f.bidSecurity).toEqual({ oldValue: 'PKR 500,000', newValue: 'PKR 350,000' });
    expect(f.otherChanges).toEqual([
      'Clause 14.2 of the Instructions to Bidders has been replaced with the attached text.'
    ]);
  });

  it('reads a percentage bid security and a single new date', () => {
    const f = extractCorrigendumFields(
      'ADDENDUM. Pre-bid meeting will now be held on 22 Jan 2027 at 2:00 PM. Bid security shall be 2% of the bid price.'
    );
    expect(f.preBidMeeting).toEqual({ newIso: '2027-01-22T09:00:00.000Z', oldIso: null });
    expect(f.bidSecurity).toEqual({ oldValue: null, newValue: '2%' });
    expect(f.bidOpening).toBeNull();
  });

  it('works on whitespace-collapsed text, as stored from PDFs', () => {
    const f = extractCorrigendumFields(NOTICE.replace(/\s+/g, ' '));
    expect(f.bidSecurity?.newValue).toBe('PKR 350,000');
    expect(f.preBidMeeting?.newIso).toBe('2026-12-15T05:00:00.000Z');
  });

  it('fails soft: empty or unrelated text gives no fields', () => {
    for (const text of ['', null, undefined, 'Pay order No. 4471 in favour of the Director for Rs. 2,000.']) {
      const f = extractCorrigendumFields(text);
      expect(f.bidOpening).toBeNull();
      expect(f.preBidMeeting).toBeNull();
      expect(f.otherChanges).toEqual([]);
    }
  });

  it('builds one alert line per changed field, the deadline first', () => {
    const tender = { closing_date: '2026-12-18T06:00:00.000Z', closing_date_formatted: '' };
    const changes = buildCorrigendumChanges(tender, {
      closingDateISO: '2026-12-30T06:00:00.000Z',
      extractedText: NOTICE
    });
    expect(changes.map(c => c.field)).toEqual([
      'closing_date',
      'bid_opening',
      'pre_bid_meeting',
      'bid_security',
      'other_changes'
    ]);
    expect(changes[0]).toEqual(
      expect.objectContaining({
        old_value: formatClosingDate('2026-12-18T06:00:00.000Z'),
        new_iso: '2026-12-30T06:00:00.000Z'
      })
    );
  });

  it('leaves the deadline out when it falls on the stored day', () => {
    const tender = { closing_date: '2026-12-30T09:00:00.000Z', closing_date_formatted: '' };
    const changes = buildCorrigendumChanges(tender, { closingDateISO: '2026-12-30T06:00:00.000Z', extractedText: '' });
    expect(changes).toEqual([]);
  });
});
