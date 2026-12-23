/**
 * Profiles (P-1a, R-0 `docs/plans/2026-12-17-profile-data-model-R0.md`): one profile is one line of work with its own
 * wanted work, decisions and companies. Types shared by the server and, later, the client.
 */
import type { OpportunityStatus } from './tenderStatus.js';

/** Id of Profile 1, the profile today's data moves into (P-1b). */
export const DEFAULT_PROFILE_ID = 'profile-1';
/** Name of the profile the migration creates; renamed in the app once profiles can be added (P-3). */
export const DEFAULT_PROFILE_NAME = 'Profile 1';

/**
 * The per-profile facts about a tender (R-0 section 2): `[tenders column, tender_profile_state column]`. Since P-1b the
 * state row is their only home; the old `tenders` columns are frozen (read only by the seed and the fallback in the
 * `tenders_ps` view, written by nothing else).
 */
export const PROFILE_STATE_COLUMN_MAP: readonly (readonly [string, string])[] = [
  ['pipeline_status', 'stage'],
  ['status_notes', 'notes'],
  ['is_bookmarked', 'is_starred'],
  ['viewed', 'viewed'],
  ['passed_at', 'passed_at'],
  ['domain_tracks', 'domain_tracks'],
  ['matched_keywords', 'matched_keywords'],
  ['match_score', 'match_score'],
  ['fit_score', 'fit_score'],
  ['fit_reason', 'fit_reason'],
  ['fit_sector', 'fit_sector'],
  ['fit_work_type', 'fit_work_type'],
  ['fit_checked_at', 'fit_checked_at'],
  ['fit_review', 'fit_review'],
  ['fit_rescued', 'fit_rescued'],
  ['needs_review', 'needs_review'],
  ['review_reason', 'review_reason'],
  ['eligibility_report', 'eligibility_report'],
  ['eligibility_status', 'eligibility_status'],
  ['eligibility_checked_at', 'eligibility_checked_at'],
  ['gap_report', 'gap_report']
];

/** Name of the read-only view that shows each tender with the active profile's state laid over the shared row. */
export const TENDERS_VIEW = 'tenders_ps';

export interface Profile {
  id: string;
  name: string;
  /** Folder name used for this profile's bid folders (R-1); null until set. */
  folder_name: string | null;
  /** The profile's own fit description (the per-profile `ai_fit_profile`); null until copied or written. */
  fit_description: string | null;
  /** 1 for the profile used when a request names none (allowed only while one profile exists). */
  is_default: number;
  created_at: string;
}

/** One tender's state in one profile (`tender_profile_state`); a row exists only for profiles that matched the tender. */
export interface ProfileTenderState {
  tender_id: string;
  profile_id: string;
  stage: OpportunityStatus;
  notes: string;
  is_starred: number;
  viewed: number;
  passed_at: string | null;
  domain_tracks: string;
  matched_keywords: string;
  match_score: number;
  fit_score: number | null;
  fit_reason: string | null;
  fit_sector: string | null;
  fit_work_type: string | null;
  fit_checked_at: string | null;
  fit_review: number;
  fit_rescued: number;
  needs_review: number;
  review_reason: string | null;
  eligibility_report: string | null;
  eligibility_status: string | null;
  eligibility_checked_at: string | null;
  gap_report: string | null;
  updated_at: string;
}
