import { db } from '../connection.js';
import type { DateCheckItem, DateReading, DateSourceKind } from '../../../shared/dateCheck.js';
import { findDateProblem } from '../../domain/dateReadings.js';
import { ACTIVE_UNEXPIRED_SQL, NOT_FIT_REVIEW_SQL, NOT_STAGING_SQL } from './tenderLifecycleRepo.js';

/** Stages where the closing date still matters. */
const OPEN_STAGES = `('New Opportunity', 'Watching', 'Under Review', 'Planned', 'Preparing Bid')`;

/**
 * Keeps the date one source gave. `changed_at` moves only when the source gives a different day
 * (or on every confirmation by the operator), which is what reopens a checked tender. A source seen
 * for the first time with a day earlier than the checked one is dated as old news, so it reopens
 * nothing. A document is keyed by its content (`key`), so two files with one label stay apart and a
 * renamed file stays one.
 */
export function recordDateReading(
  tenderId: string,
  source: DateSourceKind,
  origin: string | undefined,
  closingDate: string | null | undefined,
  { at = new Date().toISOString(), key }: { at?: string; key?: string } = {}
): void {
  if (!closingDate && source !== 'manual') return;
  if (closingDate && isNaN(new Date(closingDate).getTime())) return;
  db.prepare(
    `INSERT INTO tender_date_readings (tender_id, source, origin_key, origin, closing_date, seen_at, changed_at)
     SELECT t.id, @source, @key, @origin, @closing, @at, COALESCE(
       (SELECT m.changed_at FROM tender_date_readings m
         WHERE m.tender_id = t.id AND m.source = 'manual' AND @source <> 'manual'
           AND date(@closing, '+5 hours') < date(m.closing_date, '+5 hours')),
       @at)
     FROM tenders t WHERE t.id = @tenderId
     ON CONFLICT (tender_id, source, origin_key) DO UPDATE SET
       origin = excluded.origin,
       changed_at = CASE
         WHEN excluded.source = 'manual' OR date(closing_date, '+5 hours') IS NOT date(excluded.closing_date, '+5 hours')
         THEN excluded.seen_at ELSE changed_at END,
       seen_at = excluded.seen_at,
       closing_date = excluded.closing_date`
  ).run({ tenderId, source, key: key || origin || '', origin: origin || '', closing: closingDate || null, at });
}

/** The operator's "this is right" for the date the tender has now (or for having none). */
export function confirmTenderDate(tenderId: string, at?: string): boolean {
  const row = db.prepare('SELECT closing_date FROM tenders WHERE id = ?').get(tenderId) as
    { closing_date: string | null } | undefined;
  if (!row) return false;
  recordDateReading(tenderId, 'manual', '', row.closing_date, { at });
  return true;
}

export function getDateReadings(tenderId: string): DateReading[] {
  return db
    .prepare(
      `SELECT source, origin_key, origin, closing_date, seen_at, changed_at FROM tender_date_readings
       WHERE tender_id = ? ORDER BY changed_at, source, origin, origin_key`
    )
    .all(tenderId) as DateReading[];
}

interface CheckRow {
  id: string;
  title: string;
  organization: string | null;
  portal_name: string | null;
  pipeline_status: string;
  closing_date: string | null;
  deadline_source: string | null;
}

/**
 * The active profile's open tenders whose date needs a look: followed tenders first, then
 * disagreements, then the soonest deadline, then the newest undated ones.
 */
export function listDatesToCheck(): DateCheckItem[] {
  const rows = db
    .prepare(
      `SELECT id, title, organization, portal_name, pipeline_status, closing_date, deadline_source
       FROM tenders_ps AS tenders
       WHERE ${NOT_STAGING_SQL} AND ${NOT_FIT_REVIEW_SQL} AND pipeline_status IN ${OPEN_STAGES}
         AND (${ACTIVE_UNEXPIRED_SQL} OR EXISTS (
           SELECT 1 FROM tender_date_readings r
           WHERE r.tender_id = tenders.id AND julianday(r.closing_date) >= julianday('now')))
       ORDER BY created_at DESC`
    )
    .all() as CheckRow[];
  const items = rows.flatMap((row): DateCheckItem[] => {
    const readings = getDateReadings(row.id);
    const problem = findDateProblem(row.closing_date, readings, row.deadline_source);
    if (!problem) return [];
    return [
      {
        tenderId: row.id,
        title: row.title,
        organization: row.organization || '',
        portalName: row.portal_name || '',
        pipelineStatus: row.pipeline_status,
        closingDate: row.closing_date,
        problem,
        readings
      }
    ];
  });
  const followed = (i: DateCheckItem) => (i.pipelineStatus === 'New Opportunity' ? 1 : 0);
  const differs = (i: DateCheckItem) => (i.problem === 'sources_differ' ? 0 : 1);
  const closes = (i: DateCheckItem) => (i.closingDate ? new Date(i.closingDate).getTime() : Number.MAX_SAFE_INTEGER);
  return items.sort((a, b) => followed(a) - followed(b) || differs(a) - differs(b) || closes(a) - closes(b));
}
