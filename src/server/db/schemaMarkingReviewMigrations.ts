import type { Migration } from './migrations.js';

/**
 * Schema migration for the marking-scheme review (S2). Additive only: no existing table or row changes.
 * `proposal_marking_reviews` keeps every review of a tender's draft proposal for a profile (the draft is that
 * profile's work), with the draft versions it scored and the criteria it used, so a re-run on the same input is free.
 */
export const MARKING_REVIEW_MIGRATIONS: readonly Migration[] = [
  {
    version: 35,
    name: 'proposal_marking_reviews',
    up: database => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS proposal_marking_reviews (
          id TEXT PRIMARY KEY,
          tender_id TEXT NOT NULL REFERENCES tenders(id) ON DELETE CASCADE,
          profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
          draft_signature TEXT NOT NULL DEFAULT '',
          draft_label TEXT NOT NULL DEFAULT '',
          criteria_fingerprint TEXT NOT NULL DEFAULT '',
          model TEXT NOT NULL DEFAULT '',
          total_score REAL NOT NULL DEFAULT 0,
          total_max REAL NOT NULL DEFAULT 0,
          truncated INTEGER NOT NULL DEFAULT 0,
          results_json TEXT NOT NULL DEFAULT '[]',
          created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE INDEX IF NOT EXISTS idx_proposal_marking_reviews_tender
          ON proposal_marking_reviews(tender_id, profile_id, created_at);
      `);
    }
  }
];
