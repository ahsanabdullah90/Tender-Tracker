import { addColumnIfMissing, type Migration } from './migrations.js';

/**
 * Schema migration v37 (P-2c, fit check per profile): `filtered_listing_fit` holds each profile's AI fit verdict
 * for a listing on the shared Filtered out list, and `ai_usage_logs.profile_id` says which profile a fit-check
 * call was for. Scored listings and fit-check spend recorded so far belong to the default profile. The old
 * `filtered_tenders.fit_*` columns keep their values and are no longer written (PR-7).
 */
export const FIT_PROFILE_MIGRATIONS: readonly Migration[] = [
  {
    version: 37,
    name: 'fit_check_per_profile',
    up: database => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS filtered_listing_fit (
          listing_id TEXT NOT NULL,
          profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
          fit_score INTEGER DEFAULT NULL,
          fit_reason TEXT DEFAULT NULL,
          fit_sector TEXT DEFAULT NULL,
          fit_work_type TEXT DEFAULT NULL,
          fit_checked_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (listing_id, profile_id)
        );
        CREATE INDEX IF NOT EXISTS idx_filtered_listing_fit_profile ON filtered_listing_fit(profile_id);
      `);
      addColumnIfMissing(database, 'ai_usage_logs', 'profile_id', 'TEXT DEFAULT NULL');
      const first = database.prepare('SELECT id FROM profiles WHERE is_default = 1').get() as
        { id: string } | undefined;
      if (!first) return;
      database
        .prepare(
          `INSERT OR IGNORE INTO filtered_listing_fit
             (listing_id, profile_id, fit_score, fit_reason, fit_sector, fit_work_type, fit_checked_at)
           SELECT id, ?, fit_score, fit_reason, fit_sector, fit_work_type, fit_checked_at
           FROM filtered_tenders WHERE fit_checked_at IS NOT NULL`
        )
        .run(first.id);
      // The last fit-check summary is now kept per profile (`ai_fit_last_run:<profile id>`), like the fit text.
      database
        .prepare(
          `INSERT OR IGNORE INTO app_settings (key, value)
           SELECT 'ai_fit_last_run:' || ?, value FROM app_settings WHERE key = 'ai_fit_last_run'`
        )
        .run(first.id);
      database
        .prepare("UPDATE ai_usage_logs SET profile_id = ? WHERE tool_id = 'tender_fit' AND profile_id IS NULL")
        .run(first.id);
    }
  }
];
