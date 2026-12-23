import type Database from 'better-sqlite3';
import { db } from '../connection.js';
import type { ProfileTenderState } from '../../../shared/profiles.js';
import type { ProfileMatch } from '../../domain/profileMatching.js';
import { getDefaultProfileId } from './profilesRepo.js';

/**
 * Per-profile tender state (P-1a). `tender_profile_state` holds one row per tender per profile that matched it.
 * It is empty until P-1b copies today's data, so every helper here falls back to the shared `tenders` row when a
 * tender has no state row. With no state rows they all answer exactly as `tenders.pipeline_status` does today.
 *
 * This file is the one place that decides what a tender's stage is for a profile and whether a tender is still open
 * or may be retired. Every stage read goes through it from P-1b on; nothing calls it yet.
 */

/** Columns a state row can be created or changed with. */
const STATE_COLUMNS = [
  'stage',
  'notes',
  'is_starred',
  'viewed',
  'passed_at',
  'domain_tracks',
  'matched_keywords',
  'match_score',
  'fit_score',
  'fit_reason',
  'fit_sector',
  'fit_work_type',
  'fit_checked_at',
  'fit_review',
  'fit_rescued',
  'needs_review',
  'review_reason',
  'eligibility_report',
  'eligibility_status',
  'eligibility_checked_at',
  'gap_report'
] as const;

export type ProfileStatePatch = Partial<Pick<ProfileTenderState, (typeof STATE_COLUMNS)[number]>>;

export function getProfileState(
  tenderId: string,
  profileId: string,
  database: Database.Database = db
): ProfileTenderState | null {
  return (
    (database
      .prepare('SELECT * FROM tender_profile_state WHERE tender_id = ? AND profile_id = ?')
      .get(tenderId, profileId) as ProfileTenderState | undefined) ?? null
  );
}

export function listProfileStates(tenderId: string, database: Database.Database = db): ProfileTenderState[] {
  return database
    .prepare('SELECT * FROM tender_profile_state WHERE tender_id = ? ORDER BY profile_id')
    .all(tenderId) as ProfileTenderState[];
}

/** Creates the state row, or changes only the given columns of an existing one. */
export function upsertProfileState(
  tenderId: string,
  profileId: string,
  patch: ProfileStatePatch,
  database: Database.Database = db
): void {
  const keys = (Object.keys(patch) as (keyof ProfileStatePatch)[]).filter(k =>
    (STATE_COLUMNS as readonly string[]).includes(k)
  );
  const cols = ['tender_id', 'profile_id', ...keys];
  const values = [tenderId, profileId, ...keys.map(k => patch[k] ?? null)];
  const updates = [...keys.map(k => `${k} = excluded.${k}`), 'updated_at = CURRENT_TIMESTAMP'].join(', ');
  database
    .prepare(
      `INSERT INTO tender_profile_state (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})
       ON CONFLICT(tender_id, profile_id) DO UPDATE SET ${updates}`
    )
    .run(...values);
}

/**
 * A tender's stage for a profile: its state row's stage, else the shared `tenders.pipeline_status`. Null when the
 * tender does not exist. A tender the profile did not match has no state row and reads as the shared stage until
 * P-1b decides what a non-matching profile sees.
 */
export function activeProfileStage(
  tenderId: string,
  profileId?: string,
  database: Database.Database = db
): string | null {
  const wanted = profileId ?? getDefaultProfileId(database);
  const row = database
    .prepare(
      `SELECT COALESCE(
                (SELECT s.stage FROM tender_profile_state s WHERE s.tender_id = t.id AND s.profile_id = ?),
                t.pipeline_status
              ) AS stage
       FROM tenders t WHERE t.id = ?`
    )
    .get(wanted, tenderId) as { stage: string | null } | undefined;
  return row ? (row.stage ?? null) : null;
}

/**
 * SQL for "the tender is still wanted in at least one profile" on a `tenders` alias: some state row is not Passed,
 * or there are no state rows and the shared stage is not Passed. This is the "open" test for the document queue,
 * dedup, portal stats and similar shared work. With no state rows it equals `pipeline_status != 'Passed'`
 * (a missing stage counts as open).
 */
export function activeInAnyProfileSql(alias = 'tenders'): string {
  return `(EXISTS (SELECT 1 FROM tender_profile_state s WHERE s.tender_id = ${alias}.id AND s.stage != 'Passed')
    OR (NOT EXISTS (SELECT 1 FROM tender_profile_state s WHERE s.tender_id = ${alias}.id)
        AND COALESCE(${alias}.pipeline_status, '') != 'Passed'))`;
}

/** The opposite of `activeInAnyProfileSql`: Passed in every profile that has the tender (R-0 section 4, retention). */
export function passedInEveryProfileSql(alias = 'tenders'): string {
  return `(NOT EXISTS (SELECT 1 FROM tender_profile_state s WHERE s.tender_id = ${alias}.id AND s.stage != 'Passed')
    AND (EXISTS (SELECT 1 FROM tender_profile_state s WHERE s.tender_id = ${alias}.id)
         OR COALESCE(${alias}.pipeline_status, '') = 'Passed'))`;
}

/** SQL for the latest time any profile passed the tender (retention waits for the last one), else the shared `passed_at`. */
export function lastPassedAtSql(alias = 'tenders'): string {
  return `COALESCE((SELECT MAX(s.passed_at) FROM tender_profile_state s WHERE s.tender_id = ${alias}.id), ${alias}.passed_at)`;
}

/** True when the tender exists and is not Passed in every profile that has it. */
export function isActiveInAnyProfile(tenderId: string, database: Database.Database = db): boolean {
  const row = database
    .prepare(`SELECT ${activeInAnyProfileSql('t')} AS active FROM tenders t WHERE t.id = ?`)
    .get(tenderId) as { active: number } | undefined;
  return Boolean(row?.active);
}

/** True when the tender exists and is Passed in every profile that has it (so it may be slimmed, subject to the other protections). */
export function isPassedInEveryProfile(tenderId: string, database: Database.Database = db): boolean {
  const row = database
    .prepare(`SELECT ${passedInEveryProfileSql('t')} AS passed FROM tenders t WHERE t.id = ?`)
    .get(tenderId) as { passed: number } | undefined;
  return Boolean(row?.passed);
}

/**
 * Gives a listing to the profiles whose keyword groups matched it and takes it from the ones that did not (P-2b,
 * R-0 section 4): every matched profile gets a state row (created, or its tracks, words and score refreshed); a
 * profile with an UNTOUCHED row (still New Opportunity, not starred, not viewed, no notes, not passed, no fit check)
 * that no longer matches loses it, since that row only came from the shared insert. Nothing is touched when no
 * profile matched (a listing held for its documents). Never reads other profiles' work: touched rows stay.
 */
export function assignTenderToProfiles(
  tenderId: string,
  matches: ProfileMatch[],
  review: { needsReview: boolean; reviewReason: string | null } = { needsReview: false, reviewReason: null },
  database: Database.Database = db
): void {
  if (matches.length === 0) return;
  const upsert = database.prepare(
    `INSERT INTO tender_profile_state (tender_id, profile_id, domain_tracks, matched_keywords, match_score, needs_review, review_reason)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (tender_id, profile_id) DO UPDATE SET domain_tracks = excluded.domain_tracks,
       matched_keywords = excluded.matched_keywords, match_score = excluded.match_score,
       needs_review = excluded.needs_review, review_reason = excluded.review_reason, updated_at = CURRENT_TIMESTAMP`
  );
  for (const m of matches) {
    upsert.run(
      tenderId,
      m.profileId,
      JSON.stringify(m.matchedTracks),
      JSON.stringify(Array.from(new Set(m.matchedKeywords))),
      m.matchScore,
      review.needsReview ? 1 : 0,
      review.reviewReason
    );
  }
  const keep = matches.map(() => '?').join(', ');
  database
    .prepare(
      `DELETE FROM tender_profile_state WHERE tender_id = ? AND profile_id NOT IN (${keep}) AND ${UNTOUCHED_STATE_SQL}`
    )
    .run(tenderId, ...matches.map(m => m.profileId));
}

/**
 * A state row nobody has worked on (P-2e): still New Opportunity, not starred, not viewed, no notes, not passed, no
 * fit check. Such a row only came from the shared insert or a migration, so letting go of it loses nothing.
 */
export const untouchedStateSql = (alias = ''): string => {
  const c = (name: string) => (alias ? `${alias}.${name}` : name);
  return `${c('stage')} = 'New Opportunity' AND ${c('is_starred')} = 0 AND ${c('viewed')} = 0 AND COALESCE(${c('notes')}, '') = ''
  AND ${c('passed_at')} IS NULL AND ${c('fit_checked_at')} IS NULL AND ${c('fit_review')} = 0 AND ${c('fit_rescued')} = 0`;
};
export const UNTOUCHED_STATE_SQL = untouchedStateSql();

/**
 * Drops the profile's own state row when it is untouched (P-2e: a tender that stops matching a profile leaves that
 * profile instead of hiding for everyone). Returns true when a row was removed; a touched row stays.
 */
export function dropUntouchedProfileRow(
  tenderId: string,
  profileId: string,
  database: Database.Database = db
): boolean {
  return (
    database
      .prepare(`DELETE FROM tender_profile_state WHERE tender_id = ? AND profile_id = ? AND ${UNTOUCHED_STATE_SQL}`)
      .run(tenderId, profileId).changes > 0
  );
}

/** True when some profile other than `profileId` has a touched row for the tender (an untouched row does not hold it). */
export function hasTouchedOtherHolder(tenderId: string, profileId: string, database: Database.Database = db): boolean {
  return (
    database
      .prepare(
        `SELECT 1 FROM tender_profile_state WHERE tender_id = ? AND profile_id != ? AND NOT (${UNTOUCHED_STATE_SQL}) LIMIT 1`
      )
      .get(tenderId, profileId) !== undefined
  );
}

/** Drops every other profile's untouched row for the tender (P-2e: a hidden tender one profile now takes up). */
export function dropUntouchedOtherRows(tenderId: string, profileId: string, database: Database.Database = db): number {
  return database
    .prepare(`DELETE FROM tender_profile_state WHERE tender_id = ? AND profile_id != ? AND ${UNTOUCHED_STATE_SQL}`)
    .run(tenderId, profileId).changes;
}

/** The profiles that have a state row for the tender, in the order the profiles were created. */
export function getProfileIdsForTender(tenderId: string, database: Database.Database = db): string[] {
  return (
    database
      .prepare(
        `SELECT s.profile_id FROM tender_profile_state s JOIN profiles p ON p.id = s.profile_id
         WHERE s.tender_id = ? ORDER BY p.is_default DESC, p.created_at, p.id`
      )
      .all(tenderId) as { profile_id: string }[]
  ).map(r => r.profile_id);
}
