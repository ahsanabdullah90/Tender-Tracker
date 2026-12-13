import { addColumnIfMissing, type Migration } from './migrations.js';

/** Schema migration v23: the AI fit as it was when a decision was made, and Undo within a few seconds. */
export const FIT_SNAPSHOT_MIGRATIONS: readonly Migration[] = [
  {
    version: 23,
    name: 'triage_fit_snapshot_and_undo',
    up: database => {
      // Old rows stay NULL on purpose: filling them with today's fit would rewrite history.
      addColumnIfMissing(database, 'triage_decisions', 'fit_score', 'INTEGER DEFAULT NULL');
      addColumnIfMissing(database, 'triage_decisions', 'fit_reason', 'TEXT DEFAULT NULL');
      addColumnIfMissing(database, 'triage_decisions', 'fit_checked_at', 'TEXT DEFAULT NULL');
      // Set when the decision was reversed by Undo within seconds: it then counts for nothing.
      addColumnIfMissing(database, 'triage_decisions', 'undone_at', 'TEXT DEFAULT NULL');
    }
  }
];
