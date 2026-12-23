import { db } from '../connection.js';
import { NOT_FIT_REVIEW_SQL, NOT_STAGING_SQL } from './tenderLifecycleRepo.js';
import { DigestAlertItem, DigestSummary } from '../../../shared/types.js';
import type { CountRow } from '../rowTypes.js';
import type { Tender } from '../../../shared/types.js';

/** Alerts digest: closing-soon summary for the desktop tray toast alerts. */

/**
 * Proactive closing alerts & daily digest summary (Plan B).
 * Queries active non-Passed/non-result (Won, Lost, Cancelled) tenders closing within `withinHours` (default 48h),
 * unacknowledged corrigenda, and new matches discovered in the last 24h.
 */
type ClosingDigestRow = Pick<
  Tender,
  | 'id'
  | 'reference_no'
  | 'title'
  | 'organization'
  | 'portal_id'
  | 'portal_name'
  | 'pipeline_status'
  | 'closing_date_formatted'
  | 'direct_url'
  | 'is_bookmarked'
> & { closing_date: string };

/** The tenders the active profile got in the last 24 hours (not in Review); the tray unions these across profiles. */
export function getNewMatchIdsLast24h(): string[] {
  return (
    db
      .prepare(
        `SELECT id FROM tenders_ps AS tenders
         WHERE ${NOT_STAGING_SQL}
           AND julianday(created_at) >= julianday('now', '-24 hours')
           AND ${NOT_FIT_REVIEW_SQL}`
      )
      .all() as { id: string }[]
  ).map(r => r.id);
}

export function getAlertsDigest(withinHours: number = 48): DigestSummary {
  const safeHours = Math.max(1, Math.min(336, Math.floor(withinHours) || 48));
  const nowMs = Date.now();

  const closingRows = db
    .prepare(
      `
    SELECT id, reference_no, title, organization, portal_id, portal_name,
           pipeline_status, closing_date, closing_date_formatted, direct_url, is_bookmarked
    FROM tenders_ps AS tenders
    WHERE ${NOT_STAGING_SQL}
      AND closing_date IS NOT NULL
      AND julianday(closing_date) > julianday('now')
      AND julianday(closing_date) <= julianday('now', ?)
      AND pipeline_status NOT IN ('Won', 'Lost', 'Cancelled', 'Passed')
      AND ${NOT_FIT_REVIEW_SQL}
    ORDER BY julianday(closing_date) ASC
    LIMIT 50
  `
    )
    .all(`+${safeHours} hours`) as ClosingDigestRow[];

  const closingSoon: DigestAlertItem[] = closingRows.map(r => {
    const closeMs = new Date(r.closing_date).getTime();
    const hoursRemaining = Math.max(0, Math.round(((closeMs - nowMs) / 3600000) * 10) / 10);
    return {
      id: r.id,
      reference_no: r.reference_no ?? null,
      title: r.title,
      organization: r.organization,
      portal_id: r.portal_id,
      portal_name: r.portal_name,
      pipeline_status: r.pipeline_status,
      closing_date: r.closing_date,
      closing_date_formatted: r.closing_date_formatted || 'Not Available',
      hours_remaining: hoursRemaining,
      direct_url: r.direct_url,
      is_bookmarked: Number(r.is_bookmarked || 0)
    };
  });

  const unackCorrigendaCount =
    (
      db
        .prepare(
          `
    SELECT COUNT(*) as c FROM corrigendum_logs WHERE is_acknowledged = 0
  `
        )
        .get() as CountRow
    ).c || 0;

  const newMatchesLast24hCount = getNewMatchIdsLast24h().length;

  return {
    generatedAt: new Date(nowMs).toISOString(),
    withinHours: safeHours,
    closingSoonCount: closingSoon.length,
    closingSoon,
    unacknowledgedCorrigendaCount: unackCorrigendaCount,
    newMatchesLast24hCount
  };
}
