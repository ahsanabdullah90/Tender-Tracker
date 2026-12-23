import { getAppSetting, setAppSetting } from './appSettingsRepo.js';
import { listProfiles } from './profilesRepo.js';
import { currentProfileId } from '../profileContext.js';
import { DEFAULT_PROFILE_RULES, PROFILE_RULE_KEYS, type ProfileRules } from '../../../shared/profileAdmin.js';

/**
 * Each profile's own exclusion rules (R-0 section 2, P-4a): the profile settings `exclude_repair_maintenance:<id>`
 * and `min_tender_value_pkr:<id>`. An unset key means the default, so Profile 1 behaves as it always did and a new
 * profile gets whatever P-3's "+ Add profile" dialog wrote (a copy of Profile 1's values unless changed).
 */

export function getRulesForProfile(profileId: string): ProfileRules {
  const repair = getAppSetting(`${PROFILE_RULE_KEYS.excludeRepairMaintenance}:${profileId}`);
  const floor = getAppSetting(`${PROFILE_RULE_KEYS.minTenderValuePkr}:${profileId}`);
  const parsedFloor = floor !== null && /^\d+$/.test(floor.trim()) ? Number(floor.trim()) : null;
  return {
    excludeRepairMaintenance: repair === null ? DEFAULT_PROFILE_RULES.excludeRepairMaintenance : repair !== 'false',
    minTenderValuePkr: parsedFloor ?? DEFAULT_PROFILE_RULES.minTenderValuePkr
  };
}

/** The active profile's rules. */
export function getActiveProfileRules(): ProfileRules {
  return getRulesForProfile(currentProfileId());
}

/** Saves a profile's rules; only the fields given change. */
export function setRulesForProfile(profileId: string, rules: Partial<ProfileRules>): ProfileRules {
  if (rules.excludeRepairMaintenance !== undefined) {
    setAppSetting(
      `${PROFILE_RULE_KEYS.excludeRepairMaintenance}:${profileId}`,
      rules.excludeRepairMaintenance ? 'true' : 'false'
    );
  }
  if (rules.minTenderValuePkr !== undefined) {
    setAppSetting(
      `${PROFILE_RULE_KEYS.minTenderValuePkr}:${profileId}`,
      String(Math.max(0, Math.floor(rules.minTenderValuePkr)))
    );
  }
  return getRulesForProfile(profileId);
}

/** Every profile's rules, keyed by profile id (the scan, the sweep and the value restore read all of them). */
export function getRulesForEveryProfile(): Map<string, ProfileRules> {
  const rules = new Map<string, ProfileRules>();
  for (const profile of listProfiles()) rules.set(profile.id, getRulesForProfile(profile.id));
  return rules;
}
