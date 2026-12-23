/**
 * Per-profile exclusion rules (P-3 owns this file; P-4a reads it). Each profile keeps its own copy as the profile
 * settings `<key>:<profile id>`; an unset key means the default, so Profile 1 behaves exactly as before.
 */

/** Setting keys (stored as `<key>:<profile id>`). */
export const PROFILE_RULE_KEYS = {
  excludeRepairMaintenance: 'exclude_repair_maintenance',
  minTenderValuePkr: 'min_tender_value_pkr'
} as const;

export interface ProfileRules {
  /** Keep repair and maintenance (M&R) works out of this profile. */
  excludeRepairMaintenance: boolean;
  /** Tenders at or below this estimated value (PKR) are kept out of this profile; 0 turns the value rule off. */
  minTenderValuePkr: number;
}

export const DEFAULT_PROFILE_RULES: ProfileRules = {
  excludeRepairMaintenance: true,
  minTenderValuePkr: 25_000_000
};
