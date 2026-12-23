import type { Migration } from './migrations.js';

/** Schema migration for the compliance matrix (S1): requirements read from each RFP. Additive only. */
export const REQUIREMENTS_MIGRATIONS: readonly Migration[] = [
  {
    version: 33,
    name: 'tender_requirements',
    up: database => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS tender_requirements (
          id TEXT PRIMARY KEY,
          tender_id TEXT NOT NULL REFERENCES tenders(id) ON DELETE CASCADE,
          kind TEXT NOT NULL DEFAULT 'requirement' CHECK(kind IN ('requirement', 'criterion')),
          category TEXT NOT NULL DEFAULT 'other',
          text TEXT NOT NULL,
          mandatory INTEGER NOT NULL DEFAULT 1,
          points REAL DEFAULT NULL,
          source TEXT NOT NULL DEFAULT '',
          sort_order INTEGER NOT NULL DEFAULT 0,
          status_override TEXT DEFAULT NULL CHECK(status_override IN ('covered', 'partial', 'missing')),
          note TEXT NOT NULL DEFAULT '',
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE INDEX IF NOT EXISTS idx_tender_requirements_tender ON tender_requirements(tender_id, sort_order);

        CREATE TABLE IF NOT EXISTS tender_requirement_runs (
          tender_id TEXT PRIMARY KEY REFERENCES tenders(id) ON DELETE CASCADE,
          fingerprint TEXT NOT NULL DEFAULT '',
          model TEXT NOT NULL DEFAULT '',
          extracted_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
      `);
    }
  }
];
