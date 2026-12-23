import fs from 'fs';
import path from 'path';
import { LOGS_DIR } from './paths.js';
import { LONG_PAST_DEADLINE_DAYS } from './dateParser.js';
import { reportIgnoredError } from '../../shared/errors.js';

/**
 * Rules for removing tenders automatically (docs/13 MATCH-6).
 *
 * A tender the operator has engaged with: opened (viewed; opening it is also how documents are
 * downloaded), bookmarked, annotated, moved into the Pipeline, added by hand, or brought back
 * from the Filtered out list. The automatic relevance cleanup ('no-track-match') never removes
 * or hides one.
 */
export const OPERATOR_ENGAGED_SQL =
  "(COALESCE(viewed, 0) = 1 OR COALESCE(is_bookmarked, 0) = 1 OR COALESCE(pipeline_status, 'New Opportunity') != 'New Opportunity' OR TRIM(COALESCE(status_notes, '')) != '' OR portal_id = 'manual' OR restored_at IS NOT NULL)";

/**
 * What the relevance cleanup keeps: engaged tenders, and tenders the AI fit check brought back from
 * the Filtered out list (MATCH-10), which have no keyword match by definition.
 */
export const KEEP_VISIBLE_SQL = `(${OPERATOR_ENGAGED_SQL} OR COALESCE(fit_rescued, 0) = 1)`;
/**
 * The same tests on a `tenders` row across every profile (R-0 section 4, PR-2): a tender is kept when ANY profile
 * engaged with it or had the AI rescue it. Retention applies this to each state row, never to one profile alone.
 */
export const KEEP_VISIBLE_IN_ANY_PROFILE_SQL = `(portal_id = 'manual' OR restored_at IS NOT NULL OR EXISTS (
  SELECT 1 FROM tender_profile_state ps WHERE ps.tender_id = tenders.id AND (
    COALESCE(ps.viewed, 0) = 1 OR COALESCE(ps.is_starred, 0) = 1 OR ps.stage != 'New Opportunity'
    OR TRIM(COALESCE(ps.notes, '')) != '' OR COALESCE(ps.fit_rescued, 0) = 1)))`;

/**
 * P1B-1: another profile still wants the tender (past New Opportunity, starred, or in its Review list), so an
 * automatic expiry for the active profile must not delete the shared row. Applied to `tenders`.
 */
export const WANTED_BY_OTHER_PROFILE_SQL = `EXISTS (
  SELECT 1 FROM tender_profile_state ps WHERE ps.tender_id = tenders.id AND ps.profile_id != active_profile() AND (
    ps.stage != 'New Opportunity' OR COALESCE(ps.is_starred, 0) = 1 OR COALESCE(ps.fit_review, 0) = 1))`;

/**
 * DL-12: an "uncertain past deadline" review flag that retention clears by expiring the tender,
 * because its deadline and its stated publish date are both long past and so agree it is closed.
 */
export const LONG_PAST_REVIEW_FLAG_SQL = `(review_reason LIKE 'uncertain_past_deadline%'
  AND julianday(closing_date) <= julianday('now', '-${LONG_PAST_DEADLINE_DAYS} days')
  AND publish_date IS NOT NULL AND julianday(publish_date) <= julianday('now', '-${LONG_PAST_DEADLINE_DAYS} days'))`;

export function isOperatorEngaged(t: {
  viewed?: number | boolean | null;
  is_bookmarked?: number | boolean | null;
  pipeline_status?: string | null;
  status_notes?: string | null;
  portal_id?: string | null;
  restored_at?: string | null;
}): boolean {
  return (
    Boolean(t.viewed) ||
    Boolean(t.is_bookmarked) ||
    (t.pipeline_status ?? 'New Opportunity') !== 'New Opportunity' ||
    (t.status_notes ?? '').trim() !== '' ||
    t.portal_id === 'manual' ||
    Boolean(t.restored_at)
  );
}

/**
 * Plain-text audit trail of every tender the app removes (`data/logs/removed-tenders.log`), one
 * tab-separated line per tender: time, reason, portal, closing date, title, organization, id. It is
 * separate from the session logs, which keep only the last few runs.
 */
export const REMOVAL_LOG_FILE = 'removed-tenders.log';
/** When the log passes this size it is moved to `removed-tenders.old.log` (one generation kept). */
export const REMOVAL_LOG_MAX_BYTES = 5 * 1024 * 1024;

/** The tender columns the removal log records. */
export interface RemovedTenderRow {
  id: string;
  title: string | null;
  organization: string | null;
  portal_name: string | null;
  closing_date: string | null;
  reference_no?: string | null;
  pipeline_status?: string | null;
  doc_count?: number;
  direct_url?: string | null;
  delete_reason?: string | null;
}

const clean = (v: string | null | undefined) => (v || '').replace(/[\t\r\n]+/g, ' ').trim();

export function formatRemovalLine(row: RemovedTenderRow, reason: string, at: Date = new Date()): string {
  const cols = [
    at.toISOString(),
    reason,
    clean(row.portal_name) || '-',
    row.closing_date ? clean(row.closing_date).slice(0, 10) : 'no deadline',
    clean(row.title) || '(untitled)',
    clean(row.organization) || '-',
    row.id
  ];
  if (
    row.reference_no !== undefined ||
    row.pipeline_status !== undefined ||
    row.doc_count !== undefined ||
    row.direct_url !== undefined ||
    row.delete_reason !== undefined
  ) {
    cols.push(
      clean(row.reference_no) || '-',
      clean(row.pipeline_status) || '-',
      typeof row.doc_count === 'number' ? String(row.doc_count) : '0',
      clean(row.direct_url) || '-'
    );
    const cleanedReason = clean(row.delete_reason);
    if (row.delete_reason !== undefined && cleanedReason) {
      cols.push(cleanedReason);
    }
  }
  return cols.join('\t');
}

/** Appends removals to the log. A write failure is reported, never thrown: removal must not fail on it. */
export function appendRemovalLog(rows: RemovedTenderRow[], reason: string, dir: string = LOGS_DIR): void {
  if (rows.length === 0) return;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, REMOVAL_LOG_FILE);
    if (fs.existsSync(file) && fs.statSync(file).size > REMOVAL_LOG_MAX_BYTES) {
      fs.renameSync(file, path.join(dir, 'removed-tenders.old.log'));
    }
    const at = new Date();
    fs.appendFileSync(file, rows.map(r => `${formatRemovalLine(r, reason, at)}\r\n`).join(''), 'utf8');
  } catch (err) {
    reportIgnoredError('removal-log-write', err);
  }
}
