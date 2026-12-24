import type { Migration } from './migrations.js';

/**
 * Schema migration for bid outcomes (EX-1b). Additive only: no existing table or row changes. One row per tender and
 * profile holds the score and winner recorded with a Won, Lost or Cancelled result; the stage itself stays in
 * `tender_profile_state`.
 */
export const BID_OUTCOME_MIGRATIONS: readonly Migration[] = [
  {
    version: 39,
    name: 'bid_outcomes',
    up: database => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS bid_outcomes (
          tender_id TEXT NOT NULL REFERENCES tenders(id) ON DELETE CASCADE,
          profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
          outcome TEXT NOT NULL,              -- Won | Lost | Cancelled
          score REAL DEFAULT NULL,
          winner TEXT DEFAULT NULL,
          recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (tender_id, profile_id)
        );
      `);
    }
  }
];
