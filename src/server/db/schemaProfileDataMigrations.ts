import { type Migration } from './migrations.js';
import { DEFAULT_PROFILE_ID } from '../../shared/profiles.js';
import { compareProfileCopy } from './profileMigrationCheck.js';
import { ensureTenderProfileView, seedProfileStateSql } from './profileView.js';
import { registerProfileFunctions } from './profileContext.js';

/** Tables whose rows all belong to Profile 1 today (R-0 section 3). Own companies are assigned too; JV partners stay NULL. */
export const PROFILE_OWNED_TABLES = [
  'domain_tracks',
  'keyword_changes',
  'triage_decisions',
  'tender_bid_teams',
  'tender_checklist_items',
  'tender_milestones',
  'proposal_drafts',
  'proposal_snapshots',
  'rfp_forms',
  'tender_chat_messages'
] as const;

/** Settings that become per-profile keys (`<key>:<profile id>`, R-0 section 3). The old key is left as it is. */
export const PER_PROFILE_SETTING_KEYS = [
  'ai_fit_profile',
  'ai_fit_profile_suggestion',
  'priority_ml_enabled',
  'priority_ml_reset_at'
] as const;

/**
 * Schema migration v31 (P-1b, the one live Profiles migration): copies today's per-tender state into Profile 1's
 * `tender_profile_state` rows, gives every profile-owned row (own companies, keyword groups and history, triage log,\n * bid team, checklist, milestones, proposals, RFP forms, chat) its `profile_id` and links the JV partners to Profile 1\n * (P1B-3), copies the per-profile settings to
 * their `:<profile id>` keys, then proves the copy with `compareProfileCopy` and throws on any mismatch (the
 * migration is one transaction, so a failure leaves the database as it was). The old `tenders` columns are left
 * untouched and are not written again. Take a safety copy first (`npm run backup:safety -- before-profiles`).
 */
export const PROFILE_DATA_MIGRATIONS: readonly Migration[] = [
  {
    version: 31,
    name: 'profiles_copy_state_and_settings',
    up: database => {
      const pid = DEFAULT_PROFILE_ID;
      database.prepare(seedProfileStateSql('?')).run(pid);
      for (const table of PROFILE_OWNED_TABLES) {
        database.prepare(`UPDATE ${table} SET profile_id = ? WHERE profile_id IS NULL`).run(pid);
      }
      database
        .prepare(
          "UPDATE companies SET profile_id = ? WHERE profile_id IS NULL AND COALESCE(firm_role, 'own_primary') != 'jv_partner'"
        )
        .run(pid);
      database
        .prepare(
          "INSERT OR IGNORE INTO company_profiles (company_id, profile_id) SELECT id, ? FROM companies WHERE firm_role = 'jv_partner'"
        )
        .run(pid);
      const getSetting = database.prepare('SELECT value FROM app_settings WHERE key = ?');
      const putSetting = database.prepare('INSERT OR IGNORE INTO app_settings (key, value) VALUES (?, ?)');
      for (const key of PER_PROFILE_SETTING_KEYS) {
        const row = getSetting.get(key) as { value: string } | undefined;
        if (row) putSetting.run(`${key}:${pid}`, row.value);
      }
      const fit = getSetting.get('ai_fit_profile') as { value: string } | undefined;
      if (fit)
        database
          .prepare('UPDATE profiles SET fit_description = ? WHERE id = ? AND fit_description IS NULL')
          .run(fit.value, pid);

      registerProfileFunctions(database);
      ensureTenderProfileView(database);
      const problems = compareProfileCopy(database, pid);
      if (problems.length > 0) {
        throw new Error(`Profiles migration check failed, nothing was changed: ${problems.join('; ')}`);
      }
    }
  }
];
