import { describe, expect, it } from 'vitest';
import { findDateProblem } from '../../src/server/domain/dateReadings.js';
import { dateSourceName, type DateReading } from '../../src/shared/dateCheck.js';

// All dates here are compared with each other only, never with the clock.
const STORED = '2030-03-10T09:00:00.000Z'; // explicit-now
const LATER = '2030-03-15T09:00:00.000Z'; // explicit-now
const reading = (source: DateReading['source'], closing: string | null, changed: string): DateReading => ({
  source,
  origin_key: '',
  origin: '',
  closing_date: closing,
  seen_at: changed,
  changed_at: changed
});

describe('closing date problems (UP-6)', () => {
  it('flags a tender with no date until the operator has said so', () => {
    expect(findDateProblem(null, [])).toBe('no_date');
    expect(findDateProblem(null, [reading('manual', null, '1')])).toBeNull();
  });

  it('compares Pakistan calendar days, not clock times', () => {
    // 09:00 UTC and 18:00 UTC are both 10 March in Pakistan; 20:00 UTC is already 11 March.
    expect(findDateProblem(STORED, [reading('html_row', '2030-03-10T18:00:00.000Z', '1')])).toBeNull(); // explicit-now
    expect(findDateProblem(STORED, [reading('html_row', '2030-03-10T20:00:00.000Z', '1')])).toBe('sources_differ'); // explicit-now
  });

  it('stays quiet about what was already checked and speaks up again for a new day', () => {
    const old = reading('primary_doc', LATER, '1');
    const checked = reading('manual', STORED, '2');
    expect(findDateProblem(STORED, [old, checked])).toBeNull();
    expect(findDateProblem(STORED, [old, checked, reading('corrigendum_doc', LATER, '3')])).toBe('sources_differ');
  });

  it('treats a date typed before readings were kept as settled against earlier days only', () => {
    const earlier = reading('html_row', '2030-03-05T09:00:00.000Z', '1'); // explicit-now
    expect(findDateProblem(STORED, [earlier], 'manual')).toBeNull();
    expect(findDateProblem(STORED, [reading('html_row', LATER, '1')], 'manual')).toBe('sources_differ');
    expect(findDateProblem(STORED, [earlier], 'html_row')).toBe('sources_differ');
  });

  it('names the source with its origin', () => {
    expect(dateSourceName({ source: 'html_row', origin: 'PPRA' })).toBe('Portal listing (PPRA)');
    expect(dateSourceName({ source: 'primary_doc', origin: '' })).toBe('Tender document');
  });
});
