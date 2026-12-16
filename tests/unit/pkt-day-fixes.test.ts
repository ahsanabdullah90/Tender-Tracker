import { describe, expect, it } from 'vitest';
import { parseValidUntilDate } from '../../src/server/services/vaultCardParsers.js';

// D1-5: the Pakistan calendar day starts at 19:00 UTC the day before, so a UTC slice gives the wrong day.
describe('Vault valid-until uses the Pakistan day (D1-5)', () => {
  it('keeps a bare date as written', () => {
    expect(parseValidUntilDate('2026-12-20')).toBe('2026-12-20');
  });

  it('moves a late-evening UTC instant to the next Pakistan day', () => {
    // 20:00 UTC on 20 Dec is 01:00 PKT on 21 Dec
    expect(parseValidUntilDate('2026-12-20T20:00:00Z')).toBe('2026-12-21');
  });
});
