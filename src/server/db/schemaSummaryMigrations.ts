import { addColumnIfMissing, type Migration } from './migrations.js';

/** Schema migration v22: the structured tender Summary (docs/13 SUM-1). */
export const SUMMARY_MIGRATIONS: readonly Migration[] = [
  {
    version: 22,
    name: 'tender_structured_summary',
    up: database => {
      // The Summary as JSON (`TenderSummary`), and how much document/notice text it was built from,
      // so it is rebuilt when new documents or an amendment add text.
      addColumnIfMissing(database, 'tenders', 'structured_summary', 'TEXT DEFAULT NULL');
      addColumnIfMissing(database, 'tenders', 'summary_source_chars', 'INTEGER DEFAULT NULL');
    }
  }
];
