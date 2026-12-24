import { describe, expect, it } from 'vitest';
import {
  bandFaults,
  bandFor,
  cleanScoring,
  factStatement,
  factValueText,
  isCalendarDate,
  pointsElsewhere,
  standing
} from '../../src/server/domain/factRegister.js';
import { formatBandLines, parseAmount, parseBandLines } from '../../src/shared/bandLines.js';
import { requirementsFromAiJson } from '../../src/server/domain/requirementParsing.js';

const BANDS = [
  { min: 5, max: 10, points: 3 },
  { min: 10, max: null, points: 5 },
  { min: null, max: 4, points: 1 }
];
const RULES = { bands: BANDS, score_unit: 'years' as const, per_item_marks: null, per_item_cap: null };

describe('Fact register rules (EX-1a)', () => {
  it('writes the fact itself, and refuses pointers and impossible dates', () => {
    expect(factValueText({ value_number: 12000000, value_text: null, unit: 'PKR' })).toBe('PKR 12,000,000');
    expect(factValueText({ value_number: null, value_text: 'Private limited company', unit: 'none' })).toBe(
      'Private limited company'
    );
    expect(
      factStatement({
        value_number: 7,
        value_text: null,
        unit: 'staff',
        period_year: 2023,
        period_start: '2022-07-01',
        completion: 'completed'
      })
    ).toBe('7 staff (2022-07-01 to 2023, completed)');
    expect(pointsElsewhere('See annex B')).toBe(true);
    expect(pointsElsewhere('Private limited company')).toBe(false);
    expect(isCalendarDate('2024-13-45')).toBe(false);
    expect(isCalendarDate('2024-02-29')).toBe(true);
  });

  it('reads full amounts, whatever way they are written', () => {
    expect(parseAmount('60 million')).toBe(60_000_000);
    expect(parseAmount('PKR 5 crore')).toBe(50_000_000);
    expect(parseAmount('Rs. 2 lakh')).toBe(200_000);
    expect(parseAmount('1,500M')).toBe(1_500_000_000);
    expect(parseAmount('about a million')).toBeNull();
  });

  it('finds the mark, and takes the lower one where bands touch when strict', () => {
    expect(bandFor(3, BANDS)?.points).toBe(1);
    expect(bandFor(10, BANDS)?.points).toBe(5);
    expect(bandFor(10, BANDS, 'strict')?.points).toBe(3);
    expect(standing(7, 'years', RULES)).toMatchObject({ comparable: true, points: 3, next: 10, gap: 3 });
    expect(standing(14, 'years', RULES)).toMatchObject({ points: 5, next: null, gap: null });
  });

  it('never compares across units, so a turnover cannot win full marks by its size alone', () => {
    const money = {
      ...parseBandLines('PKR 50 to 100 million = 3\nPKR 100 million or more = 5'),
      per_item_marks: null,
      per_item_cap: null
    };
    const rules = { bands: money.bands, score_unit: money.unit, per_item_marks: null, per_item_cap: null };
    expect(rules.score_unit).toBe('PKR');
    expect(standing(60_000_000, 'PKR', rules)).toMatchObject({ points: 3 });
    expect(standing(60_000_000, 'USD', rules).comparable).toBe(false);
    expect(standing(60_000_000, 'PKR', { ...rules, score_unit: null }).comparable).toBe(false);
  });

  it('counts marks per item up to the cap', () => {
    const parsed = parseBandLines('2 per contract, up to 10');
    expect(parsed).toMatchObject({ perItem: 2, cap: 10, unit: 'contracts', errors: [] });
    const rules = { bands: [], score_unit: 'contracts' as const, per_item_marks: 2, per_item_cap: 10 };
    expect(standing(3, 'contracts', rules)).toMatchObject({ points: 6, next: 4, gap: 1 });
    expect(standing(8, 'contracts', rules)).toMatchObject({ points: 10, next: null });
  });

  it('flags bands that touch, overlap or leave a gap, by one step only for whole counts', () => {
    const two = (a: [number, number], b: [number, number]) => [
      { min: a[0], max: a[1], points: 1 },
      { min: b[0], max: b[1], points: 2 }
    ];
    expect(bandFaults(two([1, 5], [6, 10]), 'years')).toEqual([]);
    expect(bandFaults(two([1, 5], [6, 10]), 'PKR')).toEqual(['No band covers values between 5 and 6.']);
    expect(bandFaults(two([1, 5], [8, 10]), 'years')).toEqual(['No band covers values between 5 and 8.']);
    expect(bandFaults(two([1, 8], [5, 10]), 'years')).toEqual(['Two bands overlap between 5 and 8.']);
    expect(bandFaults(two([5, 10], [10, 15]), 'years')[0]).toMatch(/both include 10/);
  });

  it('reads typed lines, keeps them unchanged on the way back, and reports lines it cannot read', () => {
    const parsed = parseBandLines('5-10 = 3\n10+ = 5 marks\nunder 4 = 1\nfull marks for more');
    expect(parsed.errors).toEqual(['full marks for more']);
    const again = parseBandLines(formatBandLines({ bands: parsed.bands }));
    expect(again.bands).toEqual(parsed.bands);
    expect(parseBandLines('5 million - 2 = 1').errors).toHaveLength(1);
    expect(parseBandLines('1-2 years = 1\n3 contracts = 2').errors).toHaveLength(1);
  });

  it('reads years and persons, which contain "rs" (F-1)', () => {
    const parsed = parseBandLines('5-10 years = 3\n10 years or more = 5\nless than 5 years = 1');
    expect(parsed).toMatchObject({ unit: 'years', errors: [] });
    expect(parseAmount('12 years')).toBe(12);
    expect(parseBandLines('20 persons or more = 4')).toMatchObject({ unit: 'staff', errors: [] });
    expect(parseAmount('Rs.5,000')).toBe(5000);
  });

  it('leaves the number out for "less than" and "over" (G-3)', () => {
    const { bands, errors } = parseBandLines('less than 5 = 1\n5-10 = 3\nover 10 = 5');
    expect(errors).toEqual([]);
    expect(bandFaults(bands, 'years')).toEqual([]);
    expect(bandFor(5, bands, 'strict')?.points).toBe(3);
    expect(bandFor(10, bands, 'best')?.points).toBe(3);
    expect(standing(10, 'years', { ...RULES, bands })).toMatchObject({ points: 3, next: 11, gap: 1 });
    expect(parseBandLines(formatBandLines({ bands })).bands).toEqual(bands);
    expect(parseBandLines(formatBandLines({ bands: BANDS })).bands).toEqual(BANDS);
    expect(cleanScoring({ bands: [{ from: null, to: 5, to_excluded: true, points: 1 }] }).bands).toEqual([
      { min: null, max: 5, points: 1, max_excluded: true }
    ]);
  });

  it('reports a thirteenth band instead of dropping it (G-2)', () => {
    const text = Array.from({ length: 13 }, (_, i) => `${i} = 1`).join('\n');
    const parsed = parseBandLines(text);
    expect(parsed.bands).toHaveLength(12);
    expect(parsed.errors).toEqual(['12 = 1 (more than 12 bands)']);
  });

  it('keeps the bands it cannot read, so they are shown and not dropped', () => {
    const cleaned = cleanScoring({
      unit: 'PKR',
      bands: [
        { from: '50 million', to: '100 million', points: 2 },
        { from: 'a lot', to: null, points: 3 },
        { from: 9, to: 2, points: 1 }
      ]
    });
    expect(cleaned.bands).toEqual([{ min: 50_000_000, max: 100_000_000, points: 2 }]);
    expect(cleaned.unread).toHaveLength(2);
  });

  it('takes the scoring, unit, bands and per-item rule from the RFP reading', () => {
    const [line] = requirementsFromAiJson({
      requirements: [
        {
          text: 'Experience of similar assignments completed in the last seven years',
          kind: 'criterion',
          points: 20,
          scoring: 'counted',
          bands: [{ from: 1, to: 3, points: 10 }],
          bands_unit: 'contracts',
          per_item_marks: 2,
          per_item_cap: 20,
          citation: '[RFP.pdf p.9]'
        }
      ]
    });
    expect(line).toMatchObject({
      scoring: 'counted',
      score_unit: 'contracts',
      bands: [{ min: 1, max: 3, points: 10 }],
      per_item_marks: 2,
      per_item_cap: 20,
      bands_unread: []
    });
  });
});
