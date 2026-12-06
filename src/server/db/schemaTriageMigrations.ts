import type { Migration } from './migrations.js';

/** Schema migrations v14 onwards: the Inbox Track/Pass decision log (learning data for the priority score). */
export const TRIAGE_MIGRATIONS: readonly Migration[] = [
  {
    version: 14,
    name: 'triage_decision_log',
    up: database => {
      // One row per Inbox Track / Pass / Watch / restore, with a snapshot of what the tender looked like
      // then. No foreign key: decisions are kept after retention deletes the tender itself.
      database.exec(`
        CREATE TABLE IF NOT EXISTS triage_decisions (
          id TEXT PRIMARY KEY,
          tender_id TEXT NOT NULL,
          decision TEXT NOT NULL,              -- track | pass | watch | restore
          previous_status TEXT,
          new_status TEXT NOT NULL,
          decided_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          source TEXT NOT NULL DEFAULT 'inbox', -- inbox | dashboard | top_picks | bulk
          title TEXT,
          match_score REAL,
          priority_score REAL,
          domain_tracks TEXT NOT NULL DEFAULT '[]',
          matched_keywords TEXT NOT NULL DEFAULT '[]',
          portal_id TEXT,
          organization TEXT,
          days_to_deadline REAL,
          estimated_value TEXT,
          was_top_pick INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_triage_decisions_time ON triage_decisions(decided_at);
        CREATE INDEX IF NOT EXISTS idx_triage_decisions_tender ON triage_decisions(tender_id);
      `);
    }
  }
];
