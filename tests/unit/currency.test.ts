import { describe, expect, it } from 'vitest';
import {
  DEFAULT_USD_TO_PKR_RATE,
  formatPkrCompact,
  parseEstimatedValue,
  parseEstimatedValueToPkr
} from '../../src/shared/currency.js';

describe('Upgrade 4.2: parseEstimatedValueToPkr', () => {
  it.each([
    ['PKR 25,000,000', 25_000_000],
    ['Rs. 2.5 Million', 2_500_000],
    ['Rs 3 Crore', 30_000_000],
    ['Rs.3 crores', 30_000_000],
    ['15 Lac', 1_500_000],
    ['2 Lakhs', 200_000],
    ['PKR 1.2 Billion', 1_200_000_000],
    ['PKR 4.5M', 4_500_000],
    ['1,20,00,000', 12_000_000],
    ['Estimated cost: PKR 750,000/-', 750_000],
    ['Rupees 500 thousand', 500_000]
  ])('parses %s', (raw, expected) => {
    expect(parseEstimatedValueToPkr(raw)).toBe(expected);
  });

  it('converts USD at the given rate and marks it approximate', () => {
    expect(parseEstimatedValue('USD 100,000', 280)).toEqual({ pkr: 28_000_000, currency: 'USD', approx: true });
    expect(parseEstimatedValueToPkr('$1.5M', 280)).toBe(420_000_000);
    expect(parseEstimatedValueToPkr('US$ 2,000')).toBe(2000 * DEFAULT_USD_TO_PKR_RATE);
    expect(parseEstimatedValue('PKR 10,000,000')?.approx).toBe(false);
    // Invalid rates fall back to the default.
    expect(parseEstimatedValueToPkr('USD 10', Number.NaN)).toBe(10 * DEFAULT_USD_TO_PKR_RATE);
  });

  it.each([
    [null],
    [undefined],
    [''],
    ['   '],
    ['As per bidding documents'],
    ['N/A'],
    ['PKR 10 - 20 Million'],
    ['Rs. 5,000,000 to 8,000,000'],
    ['between 2 and 3 crore'],
    ['2% of bid price'],
    ['USD 10,000 or PKR 2,800,000'],
    ['Lot 3'],
    ['0'],
    ['2026']
  ])('rejects unparseable or ambiguous %s as null', raw => {
    expect(parseEstimatedValueToPkr(raw as string | null | undefined)).toBeNull();
  });

  it('formats compact PKR totals', () => {
    expect(formatPkrCompact(60_500_000)).toBe('PKR 60.5M');
    expect(formatPkrCompact(28_000_000)).toBe('PKR 28M');
    expect(formatPkrCompact(1_250_000_000)).toBe('PKR 1.25B');
    expect(formatPkrCompact(950_000)).toBe('PKR 950K');
    expect(formatPkrCompact(0)).toBe('PKR 0');
    expect(formatPkrCompact(5_000_000, { approx: true })).toBe('approx. PKR 5M');
  });
});
