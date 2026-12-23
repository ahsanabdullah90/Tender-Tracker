import { describe, expect, it } from 'vitest';
import { checkExclusionForAllProfiles, checkTenderExclusion } from '../../src/server/domain/tenderExclusions.js';
import { decideValueRestore } from '../../src/server/domain/valueRestoreDecision.js';
import { DEFAULT_PROFILE_RULES, type ProfileRules } from '../../src/shared/profileAdmin.js';

const repair = { title: 'Repair of district road', estimatedValue: 'PKR 80 million' };
const small = { title: 'Supply of solar lights', estimatedValue: 'PKR 10 million' };
const open: ProfileRules = { excludeRepairMaintenance: false, minTenderValuePkr: 0 };

describe("exclusions read each profile's own rules (P-4a)", () => {
  it("the defaults are today's behaviour: M&R out, PKR 25M or less out", () => {
    expect(checkTenderExclusion(repair)?.reason).toBe('repair_maintenance');
    expect(checkTenderExclusion(small)?.detail).toBe('Estimated PKR 10M, at or below PKR 25M');
  });

  it('a profile can switch M&R off or move the value floor', () => {
    expect(checkTenderExclusion(repair, { ...DEFAULT_PROFILE_RULES, excludeRepairMaintenance: false })).toBeNull();
    expect(checkTenderExclusion(small, { ...DEFAULT_PROFILE_RULES, minTenderValuePkr: 5_000_000 })).toBeNull();
    expect(
      checkTenderExclusion(
        { ...small, estimatedValue: 'PKR 60 million' },
        { ...DEFAULT_PROFILE_RULES, minTenderValuePkr: 100_000_000 }
      )?.detail
    ).toBe('Estimated PKR 60M, at or below PKR 100M');
    expect(checkTenderExclusion(small, open)).toBeNull();
  });

  it('a shared listing is excluded only when every profile excludes it', () => {
    expect(checkExclusionForAllProfiles(repair, [DEFAULT_PROFILE_RULES, DEFAULT_PROFILE_RULES])?.reason).toBe(
      'repair_maintenance'
    );
    expect(checkExclusionForAllProfiles(repair, [DEFAULT_PROFILE_RULES, open])).toBeNull();
    expect(checkExclusionForAllProfiles(small, [])?.reason).toBe('under_value');
  });

  it('the value restore applies the rules of the profile it runs for', () => {
    const base = {
      title: 'Repair of school building',
      closingDate: null,
      matchedTracks: ['Education'],
      storedValueLabel: null,
      documentValueLabel: null
    };
    expect(decideValueRestore(base, Date.now())).toMatchObject({ action: 'keep', reason: 'repair_maintenance' });
    expect(decideValueRestore({ ...base, rules: open }, Date.now()).action).toBe('restore');
    expect(
      decideValueRestore(
        {
          ...base,
          title: 'Supply of pumps',
          documentValueLabel: 'PKR 30 million',
          rules: { ...open, minTenderValuePkr: 50_000_000 }
        },
        Date.now()
      )
    ).toMatchObject({ action: 'keep', reason: 'at_or_under_25m' });
  });
});
