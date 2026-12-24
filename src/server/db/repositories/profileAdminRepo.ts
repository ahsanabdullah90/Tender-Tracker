import { db, generateRecordId } from '../connection.js';
import { runWithProfile } from '../profileContext.js';
import { getRulesForProfile, setRulesForProfile } from './profileRulesRepo.js';
import {
  type AlsoInMap,
  type NewProfileInput,
  type ProfileRules,
  type ProfileSummary
} from '../../../shared/profileAdmin.js';
import { DEFAULT_PROFILE_ID } from '../../../shared/profiles.js';
import { isProfileBackfillPending, setProfileBackfillState, setProfileSetting } from './appSettingsRepo.js';
import { getDefaultProfileId, getProfileById } from './profilesRepo.js';
import { activeInAnyProfileSql } from './profileStateRepo.js';
import { setFitProfile } from './tenderFitRepo.js';
import { copyDomainTracksToProfile } from './tracksRepo.js';

/**
 * Adding and renaming profiles (P-3) and the facts that go with a new one: its own rules, its opportunities folder,
 * copied keyword groups, and the flag that says whether it has answered the back-fill question (PR-8).
 */

const NAME_MAX = 60;

export class ProfileAdminError extends Error {
  constructor(
    readonly code: 'INVALID' | 'DUPLICATE' | 'NOT_FOUND',
    message: string
  ) {
    super(message);
  }
}

/** A profile's own exclusion rules; a profile that has none stored uses today's rules (M&R out, PKR 25 million). */
export function getProfileRules(profileId: string): ProfileRules {
  return getRulesForProfile(profileId);
}

export function setProfileRules(profileId: string, rules: ProfileRules): void {
  setRulesForProfile(profileId, rules);
}

/** The profiles with how many tenders each holds, default first. */
export function listProfileSummaries(): ProfileSummary[] {
  const rows = db
    .prepare(
      `SELECT p.id, p.name, p.is_default, p.created_at,
              (SELECT COUNT(*) FROM tender_profile_state s WHERE s.profile_id = p.id) AS tender_count
       FROM profiles p ORDER BY p.is_default DESC, p.created_at, p.id`
    )
    .all() as Omit<ProfileSummary, 'backfill_pending'>[];
  return rows.map(r => ({ ...r, backfill_pending: isProfileBackfillPending(r.id) }));
}

function cleanName(name: unknown): string {
  const clean = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim() : '';
  if (!clean) throw new ProfileAdminError('INVALID', 'Give the profile a name.');
  if (clean.length > NAME_MAX)
    throw new ProfileAdminError('INVALID', `The name can be at most ${NAME_MAX} characters.`);
  return clean;
}

function assertNameFree(name: string, exceptId?: string): void {
  const taken = db
    .prepare('SELECT id FROM profiles WHERE LOWER(name) = LOWER(?) AND id != ?')
    .get(name, exceptId ?? '') as { id: string } | undefined;
  if (taken) throw new ProfileAdminError('DUPLICATE', `A profile named "${name}" already exists.`);
}

export function renameProfile(id: string, name: unknown): void {
  if (!getProfileById(id)) throw new ProfileAdminError('NOT_FOUND', 'Profile not found.');
  const clean = cleanName(name);
  assertNameFree(clean, id);
  db.prepare('UPDATE profiles SET name = ? WHERE id = ?').run(clean, id);
}

/** Copies another profile's keyword groups to the new one, with the same names (group names are unique per profile, P-4m). */
function copyKeywordGroups(fromId: string, toId: string): number {
  const sourceId = getProfileById(fromId)?.id;
  if (!sourceId) throw new ProfileAdminError('INVALID', 'The profile to copy keyword groups from does not exist.');
  return copyDomainTracksToProfile(sourceId, toId);
}
/** Profile 1's keyword groups and others', for the dialog's copy option. */
export function countKeywordGroups(profileId: string): number {
  const defaultId = getDefaultProfileId();
  return (db.prepare('SELECT profile_id FROM domain_tracks').all() as { profile_id: string | null }[]).filter(
    r => (r.profile_id || defaultId) === profileId
  ).length;
}

/**
 * Creates a profile with its own fit description, rules and opportunities folder, and optionally a copy of another
 * profile's keyword groups. It holds no tenders yet: old ones come only if the operator says yes to the back-fill, so
 * the profile starts as "pending" (PR-8).
 */
export function createProfile(input: NewProfileInput): string {
  const name = cleanName(input.name);
  assertNameFree(name);
  const id = generateRecordId('profile');
  db.transaction(() => {
    db.prepare('INSERT INTO profiles (id, name, fit_description, is_default) VALUES (?, ?, ?, 0)').run(
      id,
      name,
      input.fit_description?.trim() || null
    );
    runWithProfile(id, () => {
      if (input.fit_description?.trim()) setFitProfile(input.fit_description);
      const folder = input.opportunities_folder?.trim();
      if (folder) setProfileSetting('bid_folders_root', folder);
    });
    setProfileRules(id, input.rules ?? getProfileRules(DEFAULT_PROFILE_ID));
    if (input.copy_keywords_from) copyKeywordGroups(input.copy_keywords_from, id);
    setProfileBackfillState(id, 'pending');
  })();
  return id;
}

/** Tenders the active profile holds that another profile also still works on (not Passed there): the "Also in" tag. */
export function listAlsoInOtherProfiles(profileId: string): AlsoInMap {
  const rows = db
    .prepare(
      `SELECT o.tender_id AS tender_id, p.name AS name
       FROM tender_profile_state o
       JOIN profiles p ON p.id = o.profile_id
       WHERE o.profile_id != ? AND o.stage != 'Passed'
         AND o.tender_id IN (SELECT tender_id FROM tender_profile_state WHERE profile_id = ?)
       ORDER BY p.is_default DESC, p.created_at, p.id`
    )
    .all(profileId, profileId) as { tender_id: string; name: string }[];
  const map: AlsoInMap = {};
  for (const r of rows) (map[r.tender_id] ??= []).push(r.name);
  return map;
}

/** Open, stored listings some profile still works on that the given profile does not hold yet (back-fill candidates). */
export function listBackfillCandidateIds(profileId: string): string[] {
  const today = new Date().toISOString().slice(0, 10);
  return (
    db
      .prepare(
        `SELECT t.id FROM tenders t
         WHERE COALESCE(t.ingestion_status, 'ready') = 'ready'
           AND ${activeInAnyProfileSql('t')}
           AND (t.closing_date IS NULL OR julianday(t.closing_date) IS NULL OR date(t.closing_date) >= ?)
           AND NOT EXISTS (SELECT 1 FROM tender_profile_state s WHERE s.tender_id = t.id AND s.profile_id = ?)
         ORDER BY t.rowid`
      )
      .all(today, profileId) as { id: string }[]
  ).map(r => r.id);
}

/** The columns the keyword matcher reads for the given listings. */
export interface BackfillTenderRow {
  id: string;
  title: string;
  organization: string | null;
  description: string | null;
  reference_no: string | null;
  extracted_text: string | null;
  embedding: Buffer | null;
}

export function getBackfillTenderRows(ids: string[]): BackfillTenderRow[] {
  if (ids.length === 0) return [];
  return db
    .prepare(
      `SELECT id, title, organization, description, reference_no, extracted_text, embedding FROM tenders
       WHERE id IN (${ids.map(() => '?').join(', ')})`
    )
    .all(...ids) as BackfillTenderRow[];
}
