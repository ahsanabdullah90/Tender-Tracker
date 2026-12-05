/** Storage for the daily "worth a look" check over the Filtered out list (docs/13 MATCH-10). */
import { db } from '../connection.js';

export interface WorthCandidate {
  id: string;
  title: string;
  organization: string | null;
}

export interface WorthResult {
  id: string;
  similarity: number;
  worth: boolean;
}

/** Open rows on the Filtered out list not checked yet, newest first. Each title is checked once. */
export function getUncheckedFilteredTitles(limit: number): WorthCandidate[] {
  return db
    .prepare(
      `SELECT f.id, f.title, f.organization FROM filtered_tenders f
       WHERE f.worth_checked_at IS NULL
         AND (f.closing_date IS NULL OR datetime(f.closing_date) >= datetime('now'))
         AND NOT EXISTS (
           SELECT 1 FROM tenders t WHERE t.id = f.id AND COALESCE(t.ingestion_status, 'ready') = 'ready'
         )
       ORDER BY f.filtered_at DESC, f.id ASC LIMIT ?`
    )
    .all(Math.max(1, Math.floor(limit))) as WorthCandidate[];
}

/** Stores the check's verdicts; a checked row is never sent again. */
export function saveWorthALookResults(results: WorthResult[]): void {
  const update = db.prepare(
    'UPDATE filtered_tenders SET similarity = ?, worth_a_look = ?, worth_checked_at = ? WHERE id = ?'
  );
  const now = new Date().toISOString();
  db.transaction(() => {
    for (const r of results) update.run(Math.round(r.similarity * 1000) / 1000, r.worth ? 1 : 0, now, r.id);
  })();
}
