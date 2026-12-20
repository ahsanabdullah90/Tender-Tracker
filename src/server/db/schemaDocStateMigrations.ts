import { addColumnIfMissing, type Migration } from './migrations.js';
import { backfillMissingDocStates } from './repositories/docStateRepo.js';

/**
 * Schema migration v28 (DR-1): one stored document state per tender. The four columns are additive and nullable;
 * the migration fills every existing tender from its saved files, download jobs and last job error.
 */
export const DOC_STATE_MIGRATIONS: readonly Migration[] = [
  {
    version: 28,
    name: 'tender_document_state',
    up: database => {
      addColumnIfMissing(database, 'tenders', 'doc_state', 'TEXT DEFAULT NULL');
      addColumnIfMissing(database, 'tenders', 'doc_state_detail', 'TEXT DEFAULT NULL');
      addColumnIfMissing(database, 'tenders', 'doc_state_at', 'TEXT DEFAULT NULL');
      addColumnIfMissing(database, 'tenders', 'doc_next_try_at', 'TEXT DEFAULT NULL');
      backfillMissingDocStates(database);
    }
  }
];
