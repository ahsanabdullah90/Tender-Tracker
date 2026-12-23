import type { Migration } from './migrations.js';

/**
 * Schema migration for the compliance matrix (S1). Additive only: no existing table or row changes.
 * - `tender_requirements`: the lines read from each RFP (or typed by hand), shared by every profile.
 * - `tender_requirement_marks`: the operator's own status and note for a line, one row per profile (R-0).
 * - `tender_requirement_runs`: the last reading of the RFP per tender, with how much of it was read.
 */
export const REQUIREMENTS_MIGRATIONS: readonly Migration[] = [
  {
    version: 34,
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
          from_earlier INTEGER NOT NULL DEFAULT 0,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE INDEX IF NOT EXISTS idx_tender_requirements_tender ON tender_requirements(tender_id, sort_order);

        CREATE TABLE IF NOT EXISTS tender_requirement_marks (
          requirement_id TEXT NOT NULL REFERENCES tender_requirements(id) ON DELETE CASCADE,
          profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
          status_override TEXT DEFAULT NULL CHECK(status_override IN ('covered', 'partial', 'missing')),
          note TEXT NOT NULL DEFAULT '',
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (requirement_id, profile_id)
        );

        CREATE TABLE IF NOT EXISTS tender_requirement_runs (
          tender_id TEXT PRIMARY KEY REFERENCES tenders(id) ON DELETE CASCADE,
          fingerprint TEXT NOT NULL DEFAULT '',
          model TEXT NOT NULL DEFAULT '',
          extracted_at TEXT DEFAULT CURRENT_TIMESTAMP,
          complete INTEGER NOT NULL DEFAULT 1,
          parts_read INTEGER NOT NULL DEFAULT 0,
          parts_total INTEGER NOT NULL DEFAULT 0,
          pages_read INTEGER NOT NULL DEFAULT 0,
          pages_total INTEGER NOT NULL DEFAULT 0
        );
      `);
    }
  }
];
