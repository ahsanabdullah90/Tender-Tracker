import { db } from '../connection.js';
import { currentProfileId } from '../profileContext.js';

/**
 * Which companies a profile can see (P-4b, R-0 section 3). An own firm belongs to one profile through
 * `companies.profile_id` (no profile means the default profile). A JV partner is shared: its `profile_id` stays NULL
 * and a `company_profiles` row links it to each profile that uses it. Vault documents and cards follow their company.
 */
const DEFAULT_PROFILE_SQL = '(SELECT id FROM profiles WHERE is_default = 1)';
const IS_PARTNER_SQL = "COALESCE(firm_role, 'own_primary') = 'jv_partner'";

/** A sub-select of the ids of the companies the active profile can see; use it as `company_id IN (${...})`. */
export const VISIBLE_COMPANY_IDS_SQL = `SELECT id FROM companies
  WHERE (NOT (${IS_PARTNER_SQL}) AND COALESCE(profile_id, ${DEFAULT_PROFILE_SQL}) = active_profile())
     OR (${IS_PARTNER_SQL} AND id IN (SELECT company_id FROM company_profiles WHERE profile_id = active_profile()))`;

/** True when the active profile can see this company (its own firm, or a JV partner linked to it). */
export function isCompanyVisible(companyId: string): boolean {
  return Boolean(db.prepare(`SELECT 1 FROM (${VISIBLE_COMPANY_IDS_SQL}) WHERE id = ?`).get(companyId));
}

/** True when the company exists at all, whichever profile it belongs to. */
export function companyExists(companyId: string): boolean {
  return Boolean(db.prepare('SELECT 1 FROM companies WHERE id = ?').get(companyId));
}

export function linkCompanyToProfile(companyId: string, profileId: string = currentProfileId()): void {
  db.prepare('INSERT OR IGNORE INTO company_profiles (company_id, profile_id) VALUES (?, ?)').run(companyId, profileId);
}

/**
 * "Also use in <profile>": shares a JV partner the active profile can see with another profile. Only a JV partner can
 * be shared; an own firm stays with one profile. Returns false when the company is not a visible JV partner or the
 * profile does not exist.
 */
export function shareJvPartnerWithProfile(companyId: string, profileId: string): boolean {
  if (!isCompanyVisible(companyId)) return false;
  const partner = db
    .prepare("SELECT 1 FROM companies WHERE id = ? AND COALESCE(firm_role, 'own_primary') = 'jv_partner'")
    .get(companyId);
  if (!partner || !db.prepare('SELECT 1 FROM profiles WHERE id = ?').get(profileId)) return false;
  linkCompanyToProfile(companyId, profileId);
  return true;
}

/** Removes the active profile's link to a JV partner and returns how many profiles still use it. */
export function unlinkCompanyFromProfile(companyId: string, profileId: string = currentProfileId()): number {
  db.prepare('DELETE FROM company_profiles WHERE company_id = ? AND profile_id = ?').run(companyId, profileId);
  return (db.prepare('SELECT COUNT(*) AS n FROM company_profiles WHERE company_id = ?').get(companyId) as { n: number })
    .n;
}

/**
 * A JV partner another profile also uses cannot be turned into an own firm: it would leave that profile with a firm
 * it did not choose (P4B-3). Throws a 409 naming the profile(s); nothing else changes.
 */
export function refuseOwnFirmWhileShared(companyId: string, newRole: string): void {
  if (newRole === 'jv_partner') return;
  const stored = db.prepare('SELECT firm_role FROM companies WHERE id = ?').get(companyId) as
    { firm_role: string | null } | undefined;
  if (!stored || (stored.firm_role ?? 'own_primary') !== 'jv_partner') return;
  const others = db
    .prepare(
      `SELECT p.name FROM company_profiles cp JOIN profiles p ON p.id = cp.profile_id
       WHERE cp.company_id = ? AND cp.profile_id != ? ORDER BY p.name`
    )
    .all(companyId, currentProfileId()) as Array<{ name: string }>;
  if (others.length === 0) return;
  throw Object.assign(
    new Error(
      `This JV partner is also used in ${others.map(o => `"${o.name}"`).join(', ')}. Remove it there first, then make it your own firm.`
    ),
    { statusCode: 409 }
  );
}

/** Drops every link of a company (it became an own firm, or it is being deleted). */
export function clearCompanyLinks(companyId: string): void {
  db.prepare('DELETE FROM company_profiles WHERE company_id = ?').run(companyId);
}
