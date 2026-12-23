/**
 * Fit verdicts for listings on the shared Filtered out list, kept per profile (P-2c). A listing stays one shared
 * row; each profile's AI fit check (its own line-of-work text) scores it into `filtered_listing_fit`, and a listing
 * is brought back only once every profile has a verdict, into each profile whose verdict says it fits.
 */
import { db } from '../connection.js';
import { currentProfileId, runWithProfile } from '../profileContext.js';
import type { FitVerdict } from '../../domain/tenderFit.js';
import { restoreFilteredTender } from './filteredRestoreRepo.js';

export interface ListingVerdictRow {
  profile_id: string;
  fit_score: number | null;
  fit_reason: string | null;
  fit_sector: string | null;
  fit_work_type: string | null;
}

export interface ListingRescuePick {
  profileId: string;
  verdict: FitVerdict;
  /** True when the tender goes to that profile's Review list instead of its Inbox. */
  review: boolean;
}

/** Saves the active profile's verdict for a listing; scoring it again replaces the earlier one. */
export function saveListingFit(id: string, verdict: FitVerdict): void {
  db.prepare(
    `INSERT INTO filtered_listing_fit (listing_id, profile_id, fit_score, fit_reason, fit_sector, fit_work_type, fit_checked_at)
     VALUES (?, active_profile(), ?, ?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT (listing_id, profile_id) DO UPDATE SET fit_score = excluded.fit_score, fit_reason = excluded.fit_reason,
       fit_sector = excluded.fit_sector, fit_work_type = excluded.fit_work_type, fit_checked_at = excluded.fit_checked_at`
  ).run(id, verdict.score, verdict.reason, verdict.sector, verdict.workType);
}

/** Every profile's verdict for a listing. */
export function getListingVerdicts(id: string): ListingVerdictRow[] {
  return db
    .prepare(
      `SELECT profile_id, fit_score, fit_reason, fit_sector, fit_work_type FROM filtered_listing_fit
       WHERE listing_id = ? ORDER BY profile_id`
    )
    .all(id) as ListingVerdictRow[];
}

/** The profiles a listing still waits for: those with no verdict for it yet. */
export function getProfilesWithoutVerdict(id: string): string[] {
  return (
    db
      .prepare(
        `SELECT p.id FROM profiles p
         WHERE NOT EXISTS (SELECT 1 FROM filtered_listing_fit x WHERE x.listing_id = ? AND x.profile_id = p.id)`
      )
      .all(id) as { id: string }[]
  ).map(r => r.id);
}

/** Forgets the verdicts of listings that are no longer on the Filtered out list. Returns how many were removed. */
export function pruneListingVerdicts(): number {
  return db.prepare('DELETE FROM filtered_listing_fit WHERE listing_id NOT IN (SELECT id FROM filtered_tenders)').run()
    .changes;
}

/**
 * Brings a filtered-out listing back for the profiles in `picks` (at least one): the first creates the tender, and
 * each pick gets its own state row with its own verdict, Review flag and `fit_rescued`, so the keyword rules do not
 * remove it again. Returns false when the listing is no longer on the list.
 */
export function rescueListingForProfiles(id: string, picks: ListingRescuePick[]): boolean {
  if (picks.length === 0) return false;
  return db.transaction(() => {
    if (!runWithProfile(picks[0].profileId, () => restoreFilteredTender(id, { byOperator: false }))) return false;
    const upsert = db.prepare(
      `INSERT INTO tender_profile_state
         (tender_id, profile_id, fit_score, fit_reason, fit_sector, fit_work_type, fit_checked_at, fit_review, fit_rescued)
       VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ?, 1)
       ON CONFLICT (tender_id, profile_id) DO UPDATE SET fit_score = excluded.fit_score, fit_reason = excluded.fit_reason,
         fit_sector = excluded.fit_sector, fit_work_type = excluded.fit_work_type, fit_checked_at = excluded.fit_checked_at,
         fit_review = excluded.fit_review, fit_rescued = 1, updated_at = CURRENT_TIMESTAMP`
    );
    for (const p of picks) {
      upsert.run(
        id,
        p.profileId,
        p.verdict.score,
        p.verdict.reason,
        p.verdict.sector,
        p.verdict.workType,
        p.review ? 1 : 0
      );
    }
    db.prepare('DELETE FROM filtered_listing_fit WHERE listing_id = ?').run(id);
    return true;
  })();
}

/** The single-profile form: brings a listing back for the active profile. */
export function rescueFilteredListing(id: string, verdict: FitVerdict, review: boolean): boolean {
  return rescueListingForProfiles(id, [{ profileId: currentProfileId(), verdict, review }]);
}
