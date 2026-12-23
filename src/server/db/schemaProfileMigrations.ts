import { addColumnIfMissing, type Migration } from './migrations.js';
import { DEFAULT_PROFILE_ID, DEFAULT_PROFILE_NAME } from '../../shared/profiles.js';

/** Tables that get a `profile_id` column (R-0 section 3). NULL means "not assigned yet" (P-1b fills it), and for `companies` a shared JV partner. */
const PROFILE_ID_TABLES = [
  'domain_tracks',
  'keyword_changes',
  'triage_decisions',
  'companies',
  'tender_bid_teams',
  'tender_checklist_items',
  'tender_milestones',
  'proposal_drafts',
  'proposal_snapshots',
  'rfp_forms',
  'tender_chat_messages'
] as const;

/**
 * Schema migration v30 (P-1a, Profiles): the `profiles`, `tender_profile_state` and `company_profiles` tables,
 * a nullable `profile_id` on the tables in R-0 section 3, and the single Profile 1 row. No data is copied: the
 * old `tenders` columns stay the only home of every fact until P-1b moves the reads and writes and copies the
 * state in one step. The new tables stay empty and nothing reads them yet.
 */
export const PROFILE_MIGRATIONS: readonly Migration[] = [
  {
    version: 30,
    name: 'profiles_tables_and_profile_id_columns',
    up: database => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS profiles (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          folder_name TEXT DEFAULT NULL,
          fit_description TEXT DEFAULT NULL,
          is_default INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        -- At most one default profile.
        CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_one_default ON profiles(is_default) WHERE is_default = 1;

        CREATE TABLE IF NOT EXISTS tender_profile_state (
          tender_id TEXT NOT NULL REFERENCES tenders(id) ON DELETE CASCADE,
          profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
          stage TEXT NOT NULL DEFAULT 'New Opportunity',
          notes TEXT NOT NULL DEFAULT '',
          is_starred INTEGER NOT NULL DEFAULT 0,
          viewed INTEGER NOT NULL DEFAULT 0,
          passed_at TEXT DEFAULT NULL,
          domain_tracks TEXT NOT NULL DEFAULT '[]',
          matched_keywords TEXT NOT NULL DEFAULT '[]',
          match_score INTEGER NOT NULL DEFAULT 0,
          fit_score INTEGER DEFAULT NULL,
          fit_reason TEXT DEFAULT NULL,
          fit_sector TEXT DEFAULT NULL,
          fit_work_type TEXT DEFAULT NULL,
          fit_checked_at TEXT DEFAULT NULL,
          fit_review INTEGER NOT NULL DEFAULT 0,
          fit_rescued INTEGER NOT NULL DEFAULT 0,
          needs_review INTEGER NOT NULL DEFAULT 0,
          review_reason TEXT DEFAULT NULL,
          eligibility_report TEXT DEFAULT NULL,
          eligibility_status TEXT DEFAULT NULL,
          eligibility_checked_at TEXT DEFAULT NULL,
          gap_report TEXT DEFAULT NULL,
          updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (tender_id, profile_id)
        );
        CREATE INDEX IF NOT EXISTS idx_tender_profile_state_profile_stage ON tender_profile_state(profile_id, stage);

        -- JV partners are a shared pool; this links the ones a profile uses.
        CREATE TABLE IF NOT EXISTS company_profiles (
          company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
          profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
          PRIMARY KEY (company_id, profile_id)
        );
      `);
      for (const table of PROFILE_ID_TABLES) {
        addColumnIfMissing(database, table, 'profile_id', 'TEXT DEFAULT NULL');
      }
      const hasProfile = database.prepare('SELECT 1 FROM profiles LIMIT 1').get();
      if (!hasProfile) {
        database
          .prepare('INSERT INTO profiles (id, name, is_default) VALUES (?, ?, 1)')
          .run(DEFAULT_PROFILE_ID, DEFAULT_PROFILE_NAME);
      }
    }
  }
];
