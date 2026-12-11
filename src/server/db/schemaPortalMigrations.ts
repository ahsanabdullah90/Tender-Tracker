import { addColumnIfMissing, type Migration } from './migrations.js';

/** Schema migrations v19 onwards: portal scan coverage and scan history. */
export const PORTAL_MIGRATIONS: readonly Migration[] = [
  {
    version: 19,
    name: 'portal_pages_available',
    up: database => {
      // Listing pages that hold open tenders, when the portal shows it (NULL = unknown). A scan with
      // pages_scanned < pages_available did not read every open tender ("Incomplete scan").
      addColumnIfMissing(database, 'portal_health', 'pages_available', 'INTEGER DEFAULT NULL');
    }
  },
  {
    version: 21,
    name: 'portal_scan_runs',
    up: database => {
      // One row per portal scan, kept 90 days (runRetentionCycle), for the portal health view.
      database.exec(`
        CREATE TABLE IF NOT EXISTS portal_scan_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          portal_id TEXT NOT NULL,
          started_at TEXT NOT NULL,
          finished_at TEXT NOT NULL,
          outcome TEXT NOT NULL,
          error_code TEXT,
          listed_count INTEGER DEFAULT 0,
          new_count INTEGER DEFAULT 0,
          relevant_count INTEGER DEFAULT 0,
          filtered_count INTEGER DEFAULT 0,
          pages_read INTEGER DEFAULT 0,
          pages_available INTEGER DEFAULT NULL,
          duration_ms INTEGER DEFAULT 0,
          used_ai_fallback INTEGER DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_portal_scan_runs_portal ON portal_scan_runs(portal_id, started_at);
      `);
      // Operator override for the Quiet warning: days without a new listing (NULL = learned from history).
      addColumnIfMissing(database, 'portal_health', 'quiet_after_days', 'INTEGER DEFAULT NULL');
    }
  }
];
