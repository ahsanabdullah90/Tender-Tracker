import { addColumnIfMissing, type Migration } from './migrations.js';

/**
 * Schema migration v29 (T-1): store the operator's optional pass reason on `triage_decisions` so
 * operational passes (tight deadline, no JV partner, duplicate/closed) do not downgrade scope/sector
 * in the Priority Learner, AI Fit Check, or weekly Profile Tune-up.
 */
export const PASS_REASON_MIGRATIONS: readonly Migration[] = [
  {
    version: 29,
    name: 'triage_decision_pass_reason',
    up: database => {
      addColumnIfMissing(database, 'triage_decisions', 'pass_reason', 'TEXT DEFAULT NULL');
    }
  }
];
