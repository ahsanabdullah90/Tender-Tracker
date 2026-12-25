import { describe, expect, it } from 'vitest';
import { passMarkOf } from '../../src/server/domain/qualifyPassMark.js';
import { isPriceLine, thresholdOf } from '../../src/server/domain/qualifyRules.js';
import { amountsOf } from '../../src/server/domain/qualifyText.js';

/** The wordings the EX-1b review found misread. When in doubt the app must read nothing. */

describe('thresholds are only read from plain wording', () => {
  it.each([
    'The bidder shall not have more than 2 ongoing contracts',
    'Not more than 3 projects under litigation',
    'The firm may have at most 2 projects in hand',
    'A maximum of 3 projects will be considered',
    'Up to 5 projects may be listed',
    'As per Clause 3.2 projects must be listed',
    'Phase 2 project experience is desirable',
    'The firm shall deploy at least 5 project staff',
    'Submit 3 copies of the project proposal',
    'Fewer than or less than 2 contracts terminated'
  ])('reads no count from "%s"', text => {
    expect(thresholdOf(text)).toBeNull();
  });

  it.each([
    ['At least 3 similar assignments', 3],
    ['The firm should have completed two (2) similar projects', 2],
    ['4 similar contracts successfully completed in the last 5 years', 4],
    ['Not less than 2 assignments of a similar nature', 2]
  ])('reads "%s"', (text, min) => {
    expect(thresholdOf(text)).toMatchObject({ source: 'projects', min });
  });

  it('keeps a turnover in the currency it is written in', () => {
    expect(thresholdOf('Turnover of at least USD 1 million')).toEqual({
      source: 'turnover',
      unit: 'USD',
      min: 1_000_000
    });
  });

  it('never takes a year for an amount', () => {
    expect(amountsOf('Turnover for the last 3 years 2022, 2023 and 2024').list).toEqual([]);
    expect(thresholdOf('Turnover for the last 3 years 2022, 2023 and 2024')).toBeNull();
  });

  it('reads both amounts of a line, each as a floor or a ceiling', () => {
    expect(amountsOf('each worth PKR 100 million or above, max PKR 500 million').list).toEqual([
      { value: 100_000_000, currency: 'PKR', role: 'min' },
      { value: 500_000_000, currency: 'PKR', role: 'max' }
    ]);
    expect(amountsOf('3 projects with a combined value of PKR 100 million').combined).toBe(true);
  });
});

describe('the pass mark', () => {
  const read = (text: string, total = 100) => passMarkOf([{ text }], total);

  it.each([
    ['Minimum technical score 70 out of 100 marks', 70],
    ['Passing marks: 60 out of 100 marks', 60],
    ['The technical proposal carries 80% weight; the minimum qualifying score is 70 marks', 70],
    ['80% weight; minimum 70 marks required to qualify', 70],
    ['Passing score 70', 70],
    ['Total marks 100, passing marks 60', 60],
    ['A minimum of 65 marks is required to qualify', 65]
  ])('reads "%s"', (text, marks) => {
    expect(read(text).pass?.marks).toBe(marks);
  });

  it.each([
    'Minimum qualifying score is 70 marks overall with 50 marks in each section',
    'Passing marks are 160',
    'Minimum technical score 70 out of 100 marks'
  ])('asks to check "%s" on a 120-mark sheet with another scale', text => {
    expect(read(text, 120)).toEqual({ pass: null, doubt: text });
  });

  it('asks to check two lines that disagree', () => {
    const lines = [{ text: 'Pass mark 70 marks' }, { text: 'Passing score 60 marks' }];
    expect(passMarkOf(lines, 100).pass).toBeNull();
    expect(passMarkOf(lines, 100).doubt).toBe(lines[1].text);
  });
});

describe('price lines', () => {
  it.each(['Price', 'Financial evaluation', 'Financial proposal'])('leaves "%s" out', text => {
    expect(isPriceLine({ text, category: 'technical' })).toBe(true);
  });
  it('keeps a financial-capacity line', () => {
    expect(isPriceLine({ text: 'Annual turnover of the firm', category: 'financial' })).toBe(false);
  });
});
