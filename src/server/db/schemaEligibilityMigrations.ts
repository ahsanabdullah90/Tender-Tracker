import { addColumnIfMissing, type Migration } from './migrations.js';

/** Schema migration v25: the automated RFP eligibility and JV gate (Phase 1B) stores its result on the tender. */
export const ELIGIBILITY_MIGRATIONS: readonly Migration[] = [
  {
    version: 25,
    name: 'tender_eligibility_report',
    up: database => {
      // Additive and nullable: existing tenders simply have no eligibility result yet.
      addColumnIfMissing(database, 'tenders', 'eligibility_report', 'TEXT DEFAULT NULL');
      addColumnIfMissing(database, 'tenders', 'eligibility_status', 'TEXT DEFAULT NULL');
      addColumnIfMissing(database, 'tenders', 'eligibility_checked_at', 'TEXT DEFAULT NULL');
    }
  }
];
