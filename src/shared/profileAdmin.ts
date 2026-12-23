/**
 * Adding and switching profiles (P-3). The `Profile` row type itself is in `profiles.ts`; this file holds what the
 * switcher, the "+ Add profile" dialog and the back-fill question send and receive, and the keys of each profile's
 * own exclusion rules (Worker 2's P-4a reads the same keys).
 */
import type { Profile } from './profiles.js';

/** Profile-setting keys (stored as `<key>:<profile id>`) of a profile's own exclusion rules. */
export const PROFILE_RULE_KEYS = {
  excludeRepairMaintenance: 'exclude_repair_maintenance',
  minTenderValuePkr: 'min_tender_value_pkr'
} as const;

/** A profile's own M&R and minimum-value rules (no inheritance between profiles, R-0 section 9). */
export interface ProfileRules {
  /** Leave out repair and maintenance (M&R) work. */
  excludeRepairMaintenance: boolean;
  /** Leave out tenders at or below this estimated value in PKR; 0 means the value rule is off. */
  minTenderValuePkr: number;
}

/** Today's behaviour, which Profile 1 keeps: M&R work out, PKR 25 million floor. */
export const DEFAULT_PROFILE_RULES: ProfileRules = { excludeRepairMaintenance: true, minTenderValuePkr: 25_000_000 };

/** A profile as the switcher lists it. */
export interface ProfileSummary extends Pick<Profile, 'id' | 'name' | 'is_default' | 'created_at'> {
  /** Tenders the profile holds (it has a state row for them). */
  tender_count: number;
  /** True while the profile has not yet answered the back-fill question (PR-8). */
  backfill_pending: boolean;
}

export interface ProfileList {
  profiles: ProfileSummary[];
  /** Id of the profile a request names when it names none (only used while one profile exists). */
  default_id: string;
}

/** What the "+ Add profile" dialog sends. */
export interface NewProfileInput {
  name: string;
  /** Plain-words description of the work the profile wants; the AI fit check judges tenders against it. */
  fit_description?: string;
  /** Where the profile's opportunity folders go (an independent path); empty means not set yet. */
  opportunities_folder?: string;
  /** Starts from Profile 1's current rules in the dialog and is editable there. */
  rules?: ProfileRules;
  /** Id of the profile whose keyword groups to copy; empty or missing starts with no groups. */
  copy_keywords_from?: string | null;
}

/** What the "+ Add profile" dialog needs to fill itself in. */
export interface NewProfileDefaults {
  /** Profile 1's current rules, the starting values for the new profile. */
  rules: ProfileRules;
  /** Profiles whose keyword groups can be copied, with how many groups each has. */
  keyword_sources: { id: string; name: string; group_count: number }[];
}

/** The count and rough cost the operator sees before an old-tender back-fill (PR-8). */
export interface BackfillPreview {
  profile_id: string;
  /** Active keyword groups of the profile; with none, nothing can match. */
  group_count: number;
  /** Stored listings still open in some profile that the profile does not hold yet. */
  open_listings: number;
  /** Of those, the ones its keyword groups match: what the back-fill would add. */
  matching_listings: number;
  /** Fit checks the back-fill would queue (one per matching listing). */
  fit_checks: number;
  /** Rough cost of those fit checks in USD with the small model; an estimate, not a quote. */
  estimated_cost_usd: number;
}

export interface BackfillResult {
  profile_id: string;
  added: number;
}

/** A tender another profile also holds: shown as the "Also in <profile>" tag. Tender id to profile names. */
export type AlsoInMap = Record<string, string[]>;
