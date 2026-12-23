import { db } from '../connection.js';
import type { SupportProblemState } from '../../../shared/supportDesk.js';

export interface SupportProblemRow {
  id: string;
  reference_no: string | null;
  title: string;
  portal_id: string;
  portal_name: string;
  doc_state: SupportProblemState;
  doc_state_detail: string | null;
  doc_state_at: string | null;
}

/**
 * Open tenders whose documents the app cannot fix itself (DR-6): retries used up (`failed`), refused by the portal
 * (`portal_blocked`) or behind a sign-in the app does not have (`needs_sign_in`). Passed, held and closed tenders
 * are left out. Oldest problem first within each portal.
 */
export function listSupportProblemRows(limit = 2000): SupportProblemRow[] {
  return db
    .prepare(
      `SELECT id, reference_no, title, portal_id, portal_name, doc_state, doc_state_detail, doc_state_at
       FROM tenders_ps AS tenders
       WHERE doc_state IN ('failed', 'portal_blocked', 'needs_sign_in')
         AND COALESCE(pipeline_status, '') != 'Passed'
         AND COALESCE(ingestion_status, 'ready') = 'ready'
         AND (closing_date IS NULL OR julianday(closing_date) >= julianday('now') - 1)
       ORDER BY portal_name, doc_state_at IS NULL, doc_state_at
       LIMIT ?`
    )
    .all(limit) as SupportProblemRow[];
}
