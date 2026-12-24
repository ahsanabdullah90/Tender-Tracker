import type { Migration } from './migrations.js';

/**
 * Schema migration for bid outcomes (EX-1b). Additive only: no existing table or row changes. One row per tender and
 * profile holds the scores and winner recorded with a Won, Lost or Cancelled result; the stage itself stays in
 * `tender_profile_state`. `tender_id` has no foreign key on purpose: a result outlives a deleted tender, so the row
 * keeps its own copy of the title and client.
 */
export const BID_OUTCOME_MIGRATIONS: readonly Migration[] = [
  {
    version: 40,
    name: 'bid_outcomes',
    up: database => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS bid_outcomes (
          tender_id TEXT NOT NULL,
          profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
          outcome TEXT NOT NULL,              -- Won | Lost | Cancelled
          technical_score REAL DEFAULT NULL,
          technical_max REAL DEFAULT NULL,
          financial_score REAL DEFAULT NULL,
          financial_max REAL DEFAULT NULL,
          technical_weight_pct REAL DEFAULT NULL, -- the financial share is 100 minus it
          combined_score REAL DEFAULT NULL,
          combined_max REAL DEFAULT NULL,
          winner TEXT DEFAULT NULL,
          title TEXT DEFAULT NULL,
          organization TEXT DEFAULT NULL,
          recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (tender_id, profile_id)
        );
      `);
    }
  }
];
