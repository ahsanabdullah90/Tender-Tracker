import { db } from '../connection.js';

/**
 * Suppression-list lifecycle (deleted_tenders). A record suppresses re-import while ANY of:
 *   - it has no closing date (undated deletions are remembered indefinitely), or
 *   - its closing date + SUPPRESSION_CLOSING_GRACE_DAYS has not passed, or
 *   - it was deleted (or last re-sighted) less than SUPPRESSION_MIN_RETENTION_DAYS ago.
 * The ingest check and the retention cleanup share these constants so they can never disagree.
 */
export const SUPPRESSION_CLOSING_GRACE_DAYS = 7;
export const SUPPRESSION_MIN_RETENTION_DAYS = 90;
/**
 * An undated suppression lapses this many days after the portal last listed the tender. Each
 * sighting refreshes it, so a stale notice the portal keeps listing stays suppressed, but no
 * record is permanent (docs/16 A2, B8).
 */
export const SUPPRESSION_UNDATED_RETENTION_DAYS = 120;

export type SuppressionReason = 'user' | 'auto-expired' | 'stale' | 'no-track-match' | 'legacy';

export function recordTenderSuppression(
  id: string,
  canonicalId: string,
  closingDate: string | null,
  reason: SuppressionReason = 'auto-expired'
): void {
  db.prepare(
    `
    INSERT INTO deleted_tenders (id, canonical_id, closing_date, reason)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      deleted_at = CURRENT_TIMESTAMP,
      closing_date = COALESCE(excluded.closing_date, deleted_tenders.closing_date),
      -- An operator deletion is never downgraded to an automatic one.
      reason = CASE WHEN deleted_tenders.reason = 'user' THEN 'user' ELSE excluded.reason END
  `
  ).run(id, canonicalId, closingDate, reason);
}

const SUPPRESSION_ACTIVE_SQL = `
  (CASE
     WHEN closing_date IS NULL THEN julianday('now') <= julianday(deleted_at, '+${SUPPRESSION_UNDATED_RETENTION_DAYS} days')
     ELSE (julianday('now') <= julianday(closing_date, '+${SUPPRESSION_CLOSING_GRACE_DAYS} days')
           OR julianday('now') <= julianday(deleted_at, '+${SUPPRESSION_MIN_RETENTION_DAYS} days'))
   END)
`;

/**
 * Returns true if a tender (by id or canonical id) is on the active suppression list. A hit
 * refreshes deleted_at, so a record stays alive for as long as the portal keeps listing the
 * tender, rather than lapsing and forcing a fresh download + OCR that may fail and let it back in.
 *
 * An automatic suppression (auto-expired, stale, no track match) is lifted when the tender
 * reappears with a deadline that is in the future and later than the one it was suppressed with:
 * the deadline was extended after it expired (docs/15 F4). When `options.liftNoTrackMatch` is
 * true (e.g. a listing now matches updated domain tracks), prior `no-track-match` suppressions
 * are also lifted. Operator deletions (`reason = 'user'`) are never lifted.
 */
export function isTenderSuppressed(
  id: string,
  canonicalId: string,
  scannedClosingDate?: string | null,
  options?: { liftNoTrackMatch?: boolean }
): boolean {
  const hits = db
    .prepare(
      `
    SELECT id, closing_date, COALESCE(reason, 'legacy') AS reason FROM deleted_tenders
    WHERE (id = ? OR canonical_id = ?) AND ${SUPPRESSION_ACTIVE_SQL}
  `
    )
    .all(id, canonicalId) as { id: string; closing_date: string | null; reason: SuppressionReason }[];
  if (hits.length === 0) return false;

  const scannedMs = scannedClosingDate ? new Date(scannedClosingDate).getTime() : NaN;
  const hasFutureDeadline = !isNaN(scannedMs) && scannedMs > Date.now();
  const liftable = hits.filter(h => {
    if (h.reason === 'user') return false;
    if (options?.liftNoTrackMatch && h.reason === 'no-track-match') return true;
    return hasFutureDeadline && (!h.closing_date || scannedMs > new Date(h.closing_date).getTime());
  });
  if (liftable.length === hits.length) {
    const del = db.prepare('DELETE FROM deleted_tenders WHERE id = ?');
    for (const h of liftable) del.run(h.id);
    return false;
  }

  const touch = db.prepare('UPDATE deleted_tenders SET deleted_at = CURRENT_TIMESTAMP WHERE id = ?');
  for (const h of hits) touch.run(h.id);
  return true;
}

/** True when the tender is on the active suppression list only because it matched no track. */
export function isSuppressedForNoTrackMatchOnly(id: string, canonicalId: string): boolean {
  const reasons = (
    db
      .prepare(
        `SELECT COALESCE(reason, 'legacy') AS reason FROM deleted_tenders
         WHERE (id = ? OR canonical_id = ?) AND ${SUPPRESSION_ACTIVE_SQL}`
      )
      .all(id, canonicalId) as { reason: SuppressionReason }[]
  ).map(r => r.reason);
  return reasons.length > 0 && reasons.every(r => r === 'no-track-match');
}

/** Removes suppression records that are no longer active (see isTenderSuppressed). */
export function cleanExpiredDeletedTenderRecords(
  closingGraceDays: number = SUPPRESSION_CLOSING_GRACE_DAYS,
  minRetentionDays: number = SUPPRESSION_MIN_RETENTION_DAYS,
  undatedRetentionDays: number = SUPPRESSION_UNDATED_RETENTION_DAYS
): number {
  const info = db
    .prepare(
      `
    DELETE FROM deleted_tenders
    WHERE (closing_date IS NOT NULL
        AND julianday('now') > julianday(closing_date, '+' || ? || ' days')
        AND julianday('now') > julianday(deleted_at, '+' || ? || ' days'))
       OR (closing_date IS NULL
        AND julianday('now') > julianday(deleted_at, '+' || ? || ' days'))
  `
    )
    .run(closingGraceDays, minRetentionDays, undatedRetentionDays);
  return info.changes;
}
