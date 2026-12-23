import { db } from '../connection.js';
import { mergeDuplicateTenders } from './tenderDedupRepo.js';

/** A stored tender that shares its portal and reference number with another stored tender. */
export interface SameReferenceRow {
  id: string;
  portal_id: string;
  reference_norm: string;
  title: string;
  organization: string;
  closing_date: string | null;
  created_at: string | null;
  pipeline_status: string | null;
  is_bookmarked: number | null;
  status_notes: string | null;
  attachment_urls: string | null;
}

/**
 * Visible tenders grouped by (portal, normalised reference) where the group has two or more rows:
 * the candidates for a portal's re-published listing stored twice (DED-8).
 */
export function listSamePortalReferenceRows(): SameReferenceRow[] {
  return db
    .prepare(
      `
    WITH visible AS (
      SELECT * FROM tenders_ps AS tenders
      WHERE reference_norm IS NOT NULL AND reference_norm != ''
        AND COALESCE(ingestion_status, 'ready') NOT IN ('staging', 'awaiting_scope')
    )
    SELECT id, portal_id, reference_norm, title, organization, closing_date, created_at, pipeline_status,
           is_bookmarked, status_notes, attachment_urls
    FROM visible v
    WHERE (SELECT COUNT(*) FROM visible o WHERE o.portal_id = v.portal_id AND o.reference_norm = v.reference_norm) > 1
    ORDER BY portal_id, reference_norm, id
  `
    )
    .all() as SameReferenceRow[];
}

/**
 * Folds re-published copies into the kept tender in one transaction: the star, Watching and operator notes carry
 * over, and each copy goes through `mergeDuplicateTenders` (moves its downloaded files, document links, queued
 * downloads and "Also listed on" sources, then removes it and suppresses its id). Notes already on the kept tender
 * are not added again, so a re-run changes nothing. Returns how many copies were removed.
 */
export function mergeRepublishedDuplicates(keeper: SameReferenceRow, copies: SameReferenceRow[]): number {
  if (copies.length === 0) return 0;
  const run = db.transaction((): number => {
    const existingNotes = keeper.status_notes?.trim() ?? '';
    const notes = existingNotes ? [existingNotes] : [];
    let bookmarked = Number(keeper.is_bookmarked) === 1;
    let watching = keeper.pipeline_status === 'Watching';
    for (const copy of copies) {
      const note = copy.status_notes?.trim();
      if (note && !notes.some(n => n.includes(note))) notes.push(note);
      bookmarked ||= Number(copy.is_bookmarked) === 1;
      watching ||= copy.pipeline_status === 'Watching';
    }
    let removed = 0;
    for (const copy of copies) if (mergeDuplicateTenders(keeper.id, copy.id)) removed++;
    db.prepare(
      'UPDATE tenders_ps SET status_notes = ?, is_bookmarked = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?'
    ).run(notes.join('\n\n'), bookmarked ? 1 : 0, keeper.id);
    if (watching && (keeper.pipeline_status || 'New Opportunity') === 'New Opportunity') {
      db.prepare("UPDATE tenders_ps SET pipeline_status = 'Watching' WHERE id = ?").run(keeper.id);
    }
    return removed;
  });
  return run();
}
