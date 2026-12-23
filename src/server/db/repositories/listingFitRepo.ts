/**
 * Fit verdicts for listings on the shared Filtered out list, kept per profile (P-2c). A listing stays one shared
 * row; each profile's AI fit check (its own line-of-work text) scores it into `filtered_listing_fit`, and a listing
 * is brought back for a profile as soon as that profile's own verdict says it fits (P-2d), and leaves the list once every profile has scored it or taken it.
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
 * Brings a filtered-out listing back for one profile whose own verdict says it fits (P-2d: each profile settles on
 * its own, so one that never scores blocks no other). The first rescue creates the tender; a later one finds it
 * and only gives its profile a state row with the verdict, Review flag and `fit_rescued`, so the keyword rules do
 * not remove it again. The listing stays on the Filtered out list for profiles that have not scored it yet.
 * Returns false when the listing is no longer on the list.
 */
export function rescueListingForProfile(id: string, pick: ListingRescuePick): boolean {
  return db.transaction(() => {
    const tender = db.prepare('SELECT ingestion_status FROM tenders WHERE id = ?').get(id) as
      { ingestion_status: string | null } | undefined;
    const listed = db.prepare('SELECT 1 FROM filtered_tenders WHERE id = ?').get(id) !== undefined;
    if (!listed && !tender) return false;
    if (listed && (!tender || tender.ingestion_status === 'awaiting_scope')) {
      if (!runWithProfile(pick.profileId, () => restoreFilteredTender(id, { byOperator: false, keepListing: true }))) {
        return false;
      }
    }
    db.prepare(
      `INSERT INTO tender_profile_state
         (tender_id, profile_id, fit_score, fit_reason, fit_sector, fit_work_type, fit_checked_at, fit_review, fit_rescued)
       VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ?, 1)
       ON CONFLICT (tender_id, profile_id) DO UPDATE SET fit_score = excluded.fit_score, fit_reason = excluded.fit_reason,
         fit_sector = excluded.fit_sector, fit_work_type = excluded.fit_work_type, fit_checked_at = excluded.fit_checked_at,
         fit_review = excluded.fit_review, fit_rescued = 1, updated_at = CURRENT_TIMESTAMP`
    ).run(
      id,
      pick.profileId,
      pick.verdict.score,
      pick.verdict.reason,
      pick.verdict.sector,
      pick.verdict.workType,
      pick.review ? 1 : 0
    );
    return true;
  })();
}

/**
 * Takes a listing off the Filtered out list, with its verdicts, once it is a tender and every profile has either
 * scored it or taken it. Until then the profiles that have not are still asked. Returns true when it was closed.
 */
export function closeSettledListing(id: string): boolean {
  const waiting = db
    .prepare(
      `SELECT 1 FROM profiles p
       WHERE NOT EXISTS (SELECT 1 FROM filtered_listing_fit x WHERE x.listing_id = ? AND x.profile_id = p.id)
         AND NOT EXISTS (SELECT 1 FROM tender_profile_state s WHERE s.tender_id = ? AND s.profile_id = p.id)`
    )
    .get(id, id);
  const isTender = db
    .prepare("SELECT 1 FROM tenders WHERE id = ? AND COALESCE(ingestion_status, 'ready') = 'ready'")
    .get(id);
  if (waiting || !isTender) return false;
  db.transaction(() => {
    db.prepare('DELETE FROM filtered_tenders WHERE id = ?').run(id);
    db.prepare('DELETE FROM filtered_listing_fit WHERE listing_id = ?').run(id);
  })();
  return true;
}

/** The single-profile form: brings a listing back for the active profile and closes it when nobody else waits. */
export function rescueFilteredListing(id: string, verdict: FitVerdict, review: boolean): boolean {
  if (!rescueListingForProfile(id, { profileId: currentProfileId(), verdict, review })) return false;
  closeSettledListing(id);
  return true;
}
