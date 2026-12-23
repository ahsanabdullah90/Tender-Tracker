import { db } from '../connection.js';
import { FIT_SCORECARD_DAILY_DAYS, FIT_SCORECARD_DAYS, type FitScorecard } from '../../../shared/fitScorecard.js';

/** Read-only numbers for the Today "Finding good fits" card. */

/** Stages that mean a tender was taken on, however it got there (a lost bid was still our kind of work). */
const TAKEN_ON_SQL = `('Under Review', 'Planned', 'Preparing Bid', 'Submitted', 'Won', 'Lost', 'Cancelled')`;

/** Tracked = a Track or "Move to Inbox" decision in the window, or a newer tender now in the Pipeline. */
const TRACKED_SQL = `
  WITH picked AS (
    SELECT tender_id AS id FROM triage_decisions
     WHERE decision IN ('track', 'keep') AND undone_at IS NULL AND COALESCE(profile_id, (SELECT id FROM profiles WHERE is_default = 1)) = active_profile() AND julianday(decided_at) >= julianday(@now) - @days
    UNION
    SELECT id FROM tenders_ps AS tenders
     WHERE pipeline_status IN ${TAKEN_ON_SQL} AND julianday(created_at) >= julianday(@now) - @days
  )
  SELECT
    COALESCE(SUM(t.portal_id != 'manual' AND COALESCE(t.fit_rescued, 0) = 0), 0) AS keywords,
    COALESCE(SUM(t.portal_id != 'manual' AND COALESCE(t.fit_rescued, 0) = 1), 0) AS aiOnly,
    COALESCE(SUM(t.portal_id = 'manual'), 0) AS manual
  FROM picked p JOIN tenders_ps t ON t.id = p.id`;

const DECISIONS_SQL = `
  SELECT
    COALESCE(SUM(decision = 'pass'), 0) AS passed,
    COALESCE(SUM(decision IN ('track', 'keep')), 0) AS tracked
  FROM triage_decisions
  WHERE source != 'bulk' AND undone_at IS NULL AND COALESCE(profile_id, (SELECT id FROM profiles WHERE is_default = 1)) = active_profile() AND julianday(decided_at) >= julianday(@now) - @days`;

/**
 * New in the Inbox: found by the app (not added by hand), visible and not in Review. A listing brought
 * back from Filtered out gets a new `created_at` at that moment, so it counts from the day it arrived;
 * `fit_checked_at` is not used because every re-check moves it.
 */
const NEW_IN_INBOX_SQL = `
  SELECT COUNT(*) AS c FROM tenders_ps AS tenders
  WHERE portal_id != 'manual' AND COALESCE(fit_review, 0) = 0
    AND COALESCE(ingestion_status, 'ready') = 'ready' AND julianday(created_at) >= julianday(@now) - @days`;

export function getFitScorecard(nowIso: string = new Date().toISOString()): FitScorecard {
  const window = { now: nowIso, days: FIT_SCORECARD_DAYS };
  const fresh = db.prepare(NEW_IN_INBOX_SQL).get({ now: nowIso, days: FIT_SCORECARD_DAILY_DAYS }) as { c: number };
  return {
    tracked: db.prepare(TRACKED_SQL).get(window) as FitScorecard['tracked'],
    inbox: db.prepare(DECISIONS_SQL).get(window) as FitScorecard['inbox'],
    newPerDay: Math.round((fresh.c / FIT_SCORECARD_DAILY_DAYS) * 10) / 10
  };
}
