import type { Migration } from './migrations.js';

/** Schema migration for UP-6: the closing date each source gave for a tender. */
export const DATE_MIGRATIONS: readonly Migration[] = [
  {
    version: 43,
    name: 'tender_date_readings',
    up: database => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS tender_date_readings (
          tender_id TEXT NOT NULL,
          source TEXT NOT NULL,
          origin_key TEXT NOT NULL DEFAULT '',
          origin TEXT NOT NULL DEFAULT '',
          closing_date TEXT,
          seen_at TEXT NOT NULL,
          changed_at TEXT NOT NULL,
          PRIMARY KEY (tender_id, source, origin_key),
          FOREIGN KEY (tender_id) REFERENCES tenders(id) ON DELETE CASCADE
        );
      `);
    }
  }
];
