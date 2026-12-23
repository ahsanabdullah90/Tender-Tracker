import { db } from '../connection.js';

// Rules for the once-a-day document retries that follow the quick 2, 10 and 30 minute ones (DR-3).

/** After those quick retries an open tender's file is tried once a day, for up to this many days (DR-3). */
const DAILY_RETRY_DAYS = 5;
const DAILY_RETRY_MINUTES = 24 * 60;
/** Jobs created with a smaller attempt cap are one-shot on purpose and never get the daily retries. */
const DEFAULT_MAX_ATTEMPTS = 3;
/** SQL condition on document_ingest_jobs j: the tender is open and the job is young enough for a daily retry. */
export const DAILY_ELIGIBLE_SQL = `j.max_attempts >= ${DEFAULT_MAX_ATTEMPTS}
  AND julianday(j.created_at) >= julianday('now', '-${DAILY_RETRY_DAYS} days')
  AND EXISTS (
    SELECT 1 FROM tenders_ps t
    WHERE t.id = j.tender_id AND t.pipeline_status != 'Passed'
      AND (t.closing_date IS NULL OR julianday(t.closing_date) >= julianday('now'))
  )`;

/**
 * True when a job that used its quick retries may still try again tomorrow: the tender is open (no
 * deadline yet, or not passed; not Passed), the job is under `DAILY_RETRY_DAYS` old, and it was not
 * created as a one-shot job (DR-3).
 */
function canRetryDaily(jobId: string, maxAttempts: number): boolean {
  if (maxAttempts < DEFAULT_MAX_ATTEMPTS) return false;
  const row = db.prepare(`SELECT 1 FROM document_ingest_jobs j WHERE j.id = ? AND ${DAILY_ELIGIBLE_SQL}`).get(jobId);
  return Boolean(row);
}

/**
 * Puts a job that used its quick retries back in the queue for tomorrow, when it may (see canRetryDaily).
 * Raises its attempt cap by one so the displayed count stays sensible. Returns false when it may not.
 */
export function scheduleDailyRetry(jobId: string, maxAttempts: number, message: string): boolean {
  if (!canRetryDaily(jobId, maxAttempts)) return false;
  db.prepare(
    `UPDATE document_ingest_jobs
     SET status = 'pending', lease_until = NULL, last_error = ?, max_attempts = attempts + 1,
         next_retry_at = datetime('now', '+' || ? || ' minutes')
     WHERE id = ?`
  ).run(message, DAILY_RETRY_MINUTES, jobId);
  return true;
}
