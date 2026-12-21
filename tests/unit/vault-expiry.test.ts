import { describe, expect, it } from 'vitest';
import type { CompanyProfile, CompanyRegistration } from '../../src/shared/types.js';
import { collectRegistrationExpiryWarnings, formatExpiryCountdown } from '../../src/shared/vaultExpiry.js';

function company(
  id: string,
  shortName: string,
  registrations: CompanyRegistration[],
  overrides: Partial<CompanyProfile> = {}
): CompanyProfile {
  return {
    id,
    legal_name: `${shortName} Pvt Ltd`,
    short_name: shortName,
    firm_role: 'own_primary',
    registrations,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides
  };
}

function reg(
  id: string,
  authorityLabel: string,
  validUntil: string | null | undefined,
  regNo = 'REG-1'
): CompanyRegistration {
  return {
    id,
    authorityKey: authorityLabel.toLowerCase().replace(/\W+/g, '_'),
    authorityLabel,
    regNo,
    validUntil
  };
}

// Fixed reference clock passed explicitly to the pure helper (UTC midnight = 05:00 PKT same calendar day).
const EXPLICIT_NOW = Date.parse('2026-12-21T05:00:00.000Z'); // explicit-now

describe('vaultExpiry (collectRegistrationExpiryWarnings)', () => {
  it('classifies expired, expiring-soon, boundary days (0, 60, 61), and ignores missing/invalid dates', () => {
    const result = collectRegistrationExpiryWarnings(
      [
        company('c1', 'Alpha', [
          reg('r-exp-old', 'PEC', '2026-12-11', 'PEC-10'), // -10 days (expired)
          reg('r-exp-1', 'PRA', '2026-12-20', 'PRA-1'), // -1 day (expired)
          reg('r-today', 'SECP', '2026-12-21', 'SECP-0'), // 0 days (expiring_soon)
          reg('r-60', 'SRB', '2027-02-19', 'SRB-60'), // +60 days (expiring_soon, boundary included) explicit-now
          reg('r-61', 'KPRA', '2027-02-20', 'KPRA-61'), // +61 days (excluded) explicit-now
          reg('r-none', 'NTN', null),
          reg('r-empty', 'FBR', '   '),
          reg('r-bad', 'BRA', 'not-a-date'),
          reg('r-rollover', 'ISO', '2027-02-31') // invalid calendar day rejected explicit-now
        ])
      ],
      { now: EXPLICIT_NOW } // explicit-now
    );

    expect(result.expiredCount).toBe(2);
    expect(result.expiringSoonCount).toBe(2);
    expect(result.warnings.map(w => ({ id: w.registrationId, daysLeft: w.daysLeft, severity: w.severity }))).toEqual([
      { id: 'r-exp-old', daysLeft: -10, severity: 'expired' },
      { id: 'r-exp-1', daysLeft: -1, severity: 'expired' },
      { id: 'r-today', daysLeft: 0, severity: 'expiring_soon' },
      { id: 'r-60', daysLeft: 60, severity: 'expiring_soon' }
    ]);
  });

  it('sorts by severity, then daysLeft ascending, then company short name, then authority label', () => {
    const result = collectRegistrationExpiryWarnings(
      [
        company(
          'c-z',
          'Zeta',
          [
            reg('z-exp', 'SRB', '2026-12-19'), // -2
            reg('z-soon', 'PRA', '2027-01-05') // +15 explicit-now
          ],
          { firm_role: 'jv_partner' }
        ),
        company('c-a', 'Alpha', [
          reg('a-exp', 'SECP', '2026-12-19'), // -2
          reg('a-exp-pec', 'PEC', '2026-12-19'), // -2
          reg('a-soon', 'KPRA', '2027-01-05') // +15 explicit-now
        ])
      ],
      { now: EXPLICIT_NOW } // explicit-now
    );

    expect(result.warnings.map(w => `${w.companyShortName}:${w.authorityLabel}`)).toEqual([
      'Alpha:PEC',
      'Alpha:SECP',
      'Zeta:SRB',
      'Alpha:KPRA',
      'Zeta:PRA'
    ]);
    expect(result.warnings.find(w => w.companyShortName === 'Zeta')?.companyRole).toBe('jv_partner');
  });

  it('respects PKT day boundary when comparing UTC timestamps', () => {
    // 2026-12-20T20:00:00Z is 2026-12-21 01:00 PKT -> calendar day 2026-12-21 in PKT
    const lateUtc = '2026-12-20T20:00:00.000Z'; // explicit-now
    const result = collectRegistrationExpiryWarnings(
      [company('c1', 'Alpha', [reg('r1', 'PEC', '2026-12-21')])],
      { now: lateUtc } // explicit-now
    );
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0].daysLeft).toBe(0);
    expect(result.warnings[0].severity).toBe('expiring_soon');
  });

  it('supports custom withinDays window and formats countdown labels clearly', () => {
    const result = collectRegistrationExpiryWarnings(
      [company('c1', 'Alpha', [reg('r-10', 'PEC', '2026-12-31'), reg('r-20', 'PRA', '2027-01-10')])], // explicit-now
      { now: EXPLICIT_NOW, withinDays: 14 } // explicit-now
    );
    expect(result.warnings.map(w => w.registrationId)).toEqual(['r-10']);

    expect(formatExpiryCountdown(-5)).toBe('Expired 5 days ago');
    expect(formatExpiryCountdown(-1)).toBe('Expired yesterday');
    expect(formatExpiryCountdown(0)).toBe('Expires today');
    expect(formatExpiryCountdown(1)).toBe('Expires tomorrow');
    expect(formatExpiryCountdown(12)).toBe('Expires in 12 days');
  });
});
