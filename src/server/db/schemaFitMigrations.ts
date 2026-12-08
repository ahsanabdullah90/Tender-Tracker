import { addColumnIfMissing, type Migration } from './migrations.js';

/** Schema migrations v16 onwards: the AI tender fit check (docs/13 MATCH-10). */
export const FIT_MIGRATIONS: readonly Migration[] = [
  {
    version: 16,
    name: 'tender_fit_check',
    up: database => {
      for (const table of ['tenders', 'filtered_tenders']) {
        addColumnIfMissing(database, table, 'fit_score', 'INTEGER DEFAULT NULL');
        addColumnIfMissing(database, table, 'fit_reason', 'TEXT DEFAULT NULL');
        addColumnIfMissing(database, table, 'fit_sector', 'TEXT DEFAULT NULL');
        addColumnIfMissing(database, table, 'fit_work_type', 'TEXT DEFAULT NULL');
        addColumnIfMissing(database, table, 'fit_checked_at', 'TEXT DEFAULT NULL');
      }
      // fit_review: shown in the Inbox's Review list. fit_rescued: the check brought it back from
      // Filtered out, so the keyword rules do not remove it again.
      addColumnIfMissing(database, 'tenders', 'fit_review', 'INTEGER NOT NULL DEFAULT 0');
      addColumnIfMissing(database, 'tenders', 'fit_rescued', 'INTEGER NOT NULL DEFAULT 0');
    }
  }
];
