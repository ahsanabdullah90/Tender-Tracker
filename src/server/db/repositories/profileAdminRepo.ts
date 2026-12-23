import { db, generateRecordId } from '../connection.js';
import { runWithProfile } from '../profileContext.js';
import {
  DEFAULT_PROFILE_RULES,
  PROFILE_RULE_KEYS,
  type AlsoInMap,
  type NewProfileInput,
  type ProfileRules,
  type ProfileSummary
} from '../../../shared/profileAdmin.js';
import { DEFAULT_PROFILE_ID } from '../../../shared/profiles.js';
import { getAppSetting, getProfileSetting, setAppSetting, setProfileSetting } from './appSettingsRepo.js';
import { getDefaultProfileId, getProfileById } from './profilesRepo.js';
import { setFitProfile } from './tenderFitRepo.js';

/**
 * Adding and renaming profiles (P-3) and the facts that go with a new one: its own rules, its opportunities folder,
 * copied keyword groups, and the flag that says whether it has answered the back-fill question (PR-8).
 */

const BACKFILL_KEY = 'profile_backfill';
const NAME_MAX = 60;

export class ProfileAdminError extends Error {
  constructor(
    readonly code: 'INVALID' | 'DUPLICATE' | 'NOT_FOUND',
    message: string
  ) {
    super(message);
  }
}

/**
 * True while old tenders must stay out of the profile: it was added and has not yet said yes to taking them up
 * (`pending`), or said not now (`skipped`), and a later keyword save must not take them up on its own. A profile with
 * no flag (Profile 1) or one that said yes (`done`) is not held back.
 */
export function isProfileBackfillPending(profileId: string): boolean {
  const state = getAppSetting(`${BACKFILL_KEY}:${profileId}`);
  return state === 'pending' || state === 'skipped';
}

export function setProfileBackfillState(profileId: string, state: 'pending' | 'skipped' | 'done'): void {
  setAppSetting(`${BACKFILL_KEY}:${profileId}`, state);
}

/** A profile's own exclusion rules; a profile that has none stored uses today's rules (M&R out, PKR 25 million). */
export function getProfileRules(profileId: string): ProfileRules {
  return runWithProfile(profileId, () => {
    const mr = getProfileSetting(PROFILE_RULE_KEYS.excludeRepairMaintenance);
    const floor = Number(getProfileSetting(PROFILE_RULE_KEYS.minTenderValuePkr));
    return {
      excludeRepairMaintenance: mr === null ? DEFAULT_PROFILE_RULES.excludeRepairMaintenance : mr !== 'false',
      minTenderValuePkr:
        getProfileSetting(PROFILE_RULE_KEYS.minTenderValuePkr) !== null && Number.isFinite(floor) && floor >= 0
          ? Math.round(floor)
          : DEFAULT_PROFILE_RULES.minTenderValuePkr
    };
  });
}

export function setProfileRules(profileId: string, rules: ProfileRules): void {
  runWithProfile(profileId, () => {
    setProfileSetting(PROFILE_RULE_KEYS.excludeRepairMaintenance, rules.excludeRepairMaintenance ? 'true' : 'false');
    setProfileSetting(PROFILE_RULE_KEYS.minTenderValuePkr, String(Math.max(0, Math.round(rules.minTenderValuePkr))));
  });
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

/** Copies another profile's keyword groups to the new one. Names are unique across the table, so a copy is named "<name> (<profile>)". */
function copyKeywordGroups(fromId: string, toId: string, toName: string): number {
  const sourceId = getProfileById(fromId)?.id;
  if (!sourceId) throw new ProfileAdminError('INVALID', 'The profile to copy keyword groups from does not exist.');
  const defaultId = getDefaultProfileId();
  const rows = (db.prepare('SELECT * FROM domain_tracks ORDER BY name').all() as Record<string, unknown>[]).filter(
    r => ((r.profile_id as string | null) || defaultId) === sourceId
  );
  const insert = db.prepare(
    `INSERT INTO domain_tracks (id, name, positive_keywords, negative_keywords, buyer_keywords, required_keywords,
       always_keep_keywords, use_common_ignore, is_active, embedding, profile_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const r of rows) {
    insert.run(
      generateRecordId('track'),
      `${String(r.name)} (${toName})`.slice(0, 120),
      r.positive_keywords,
      r.negative_keywords,
      r.buyer_keywords ?? '[]',
      r.required_keywords ?? '[]',
      r.always_keep_keywords ?? '[]',
      r.use_common_ignore ?? 0,
      r.is_active ?? 1,
      r.embedding ?? null,
      toId
    );
  }
  return rows.length;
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
    if (input.copy_keywords_from) copyKeywordGroups(input.copy_keywords_from, id, name);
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
