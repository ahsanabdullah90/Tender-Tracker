import { describe, expect, it } from 'vitest';
import {
  bandFaults,
  bandFor,
  bandStanding,
  cleanBands,
  factKey,
  factStatement,
  factValueText
} from '../../src/server/domain/factRegister.js';
import { formatBandLines, parseBandLines } from '../../src/shared/bandLines.js';
import { requirementsFromAiJson } from '../../src/server/domain/requirementParsing.js';

const BANDS = [
  { min: 5, max: 10, points: 3 },
  { min: 10, max: null, points: 5 },
  { min: null, max: 4, points: 1 }
];

describe('Fact register rules (EX-1a)', () => {
  it('names a figure one way and writes the fact itself, not a pointer to an annex', () => {
    expect(factKey(' Years in Business ')).toBe('years_in_business');
    expect(factValueText({ value_number: 12000000, value_text: null, unit: 'PKR' })).toBe('PKR 12,000,000');
    expect(factValueText({ value_number: 62.5, value_text: null, unit: 'percent' })).toBe('62.5%');
    expect(factValueText({ value_number: null, value_text: 'Private limited company', unit: 'none' })).toBe(
      'Private limited company'
    );
    expect(
      factStatement({
        value_number: 7,
        value_text: null,
        unit: 'contracts',
        period_start: '2020-07-01',
        period_end: '2023-06-30',
        completion: 'completed'
      })
    ).toBe('7 contracts (2020-07-01 to 2023-06-30, completed)');
  });

  it('reads the band reached, the next band and the gap to it', () => {
    expect(bandFor(3, BANDS)?.points).toBe(1);
    expect(bandFor(10, BANDS)?.points).toBe(5);
    expect(bandStanding(7, BANDS)).toMatchObject({ points: 3, gap: 3 });
    expect(bandStanding(14, BANDS)).toMatchObject({ points: 5, next: null, gap: null });
    expect(bandStanding(4.5, BANDS)).toMatchObject({ band: null, points: 0, gap: 0.5 });
  });

  it('flags bands that leave a gap or overlap', () => {
    expect(
      bandFaults([
        { min: 1, max: 5, points: 1 },
        { min: 6, max: 10, points: 2 }
      ])
    ).toEqual([]);
    expect(
      bandFaults([
        { min: 1, max: 5, points: 1 },
        { min: 8, max: 10, points: 2 }
      ])
    ).toEqual(['No band covers values between 5 and 8.']);
    expect(
      bandFaults([
        { min: 1, max: 8, points: 1 },
        { min: 5, max: 10, points: 2 }
      ])
    ).toEqual(['Two bands overlap between 5 and 8.']);
  });

  it('reads typed band lines, keeps them unchanged on the way back, and reports lines it cannot read', () => {
    const { bands, errors } = parseBandLines('5-10 = 3\n10+ = 5 marks\nunder 4 = 1\nfull marks for more');
    expect(errors).toEqual(['full marks for more']);
    expect(parseBandLines(formatBandLines(bands)).bands).toEqual(bands);
  });

  it('keeps only usable bands from the AI reading', () => {
    expect(
      cleanBands([
        { from: '1,000', to: 5000, points: 2 },
        { from: null, to: null, points: 3 },
        { from: 9, to: 2, points: 1 },
        { from: 1, to: 2 },
        'text'
      ])
    ).toEqual([{ min: 1000, max: 5000, points: 2 }]);
  });

  it('takes the scoring kind and bands from the RFP reading', () => {
    const [line] = requirementsFromAiJson({
      requirements: [
        {
          text: 'Experience of similar assignments completed in the last seven years',
          kind: 'criterion',
          points: 20,
          scoring: 'counted',
          bands: [{ from: 1, to: 3, points: 10 }],
          citation: '[RFP.pdf p.9]'
        }
      ]
    });
    expect(line).toMatchObject({ scoring: 'counted', bands: [{ min: 1, max: 3, points: 10 }] });
  });
});
