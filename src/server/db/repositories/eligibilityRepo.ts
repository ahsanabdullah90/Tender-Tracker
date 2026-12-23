import { db } from '../connection.js';
import type { EligibilityReport } from '../../../shared/eligibility.js';
import { ELIGIBILITY_MIN_FIT_SCORE, ELIGIBILITY_MIN_TEXT_CHARS } from '../../../shared/eligibility.js';
import { ACTIVE_UNEXPIRED_SQL } from './tenderLifecycleRepo.js';

/** Saves the eligibility result: the full report, its verdict (for the Inbox badge) and when it was made. */
export function setTenderEligibility(id: string, report: EligibilityReport): void {
  db.prepare(
    `UPDATE tenders_ps SET eligibility_report = ?, eligibility_status = ?, eligibility_checked_at = ? WHERE id = ?`
  ).run(JSON.stringify(report), report.verdict, report.generated_at, id);
}

/** Forgets a tender's eligibility result, so it is checked again. */
export function clearTenderEligibility(id: string): void {
  db.prepare(
    `UPDATE tenders_ps SET eligibility_report = NULL, eligibility_status = NULL, eligibility_checked_at = NULL WHERE id = ?`
  ).run(id);
}

const CANDIDATE_WHERE = `
  eligibility_report IS NULL
  AND COALESCE(fit_score, 0) >= ${ELIGIBILITY_MIN_FIT_SCORE}
  AND COALESCE(ingestion_status, 'ready') = 'ready' AND slimmed_at IS NULL
  AND COALESCE(pipeline_status, 'New Opportunity') != 'Passed'
  AND COALESCE(length(extracted_text), 0) >= ${ELIGIBILITY_MIN_TEXT_CHARS}
  AND ${ACTIVE_UNEXPIRED_SQL}
`;

/**
 * Open, visible tenders the AI fit check rated at 60 or more, that have enough document text and no
 * eligibility result yet. Tracked tenders come first, then the soonest closing, then the newest.
 */
export function getTenderIdsNeedingEligibility(limit: number): string[] {
  const rows = db
    .prepare(
      `SELECT id FROM tenders_ps AS tenders WHERE ${CANDIDATE_WHERE}
       ORDER BY CASE WHEN COALESCE(pipeline_status, 'New Opportunity') != 'New Opportunity' THEN 0 ELSE 1 END,
                CASE WHEN closing_date IS NULL THEN 1 ELSE 0 END, closing_date ASC, created_at DESC, id ASC
       LIMIT ?`
    )
    .all(limit) as Array<{ id: string }>;
  return rows.map(r => r.id);
}

export interface EligibilityQueueCounts {
  /** Open high-fit tenders waiting for a check. */
  waiting: number;
  /** Tenders with a result, by verdict. */
  checked: number;
  eligible: number;
  knockout: number;
}

export function getEligibilityQueueCounts(): EligibilityQueueCounts {
  const waiting = db.prepare(`SELECT COUNT(*) AS n FROM tenders_ps AS tenders WHERE ${CANDIDATE_WHERE}`).get() as {
    n: number;
  };
  const checked = db
    .prepare(
      `SELECT COUNT(*) AS checked,
              SUM(CASE WHEN eligibility_status IN ('eligible_solo', 'eligible_jv') THEN 1 ELSE 0 END) AS eligible,
              SUM(CASE WHEN eligibility_status = 'knockout_gap' THEN 1 ELSE 0 END) AS knockout
       FROM tenders_ps AS tenders
       WHERE eligibility_report IS NOT NULL AND slimmed_at IS NULL AND ${ACTIVE_UNEXPIRED_SQL}`
    )
    .get() as { checked: number; eligible: number | null; knockout: number | null };
  return {
    waiting: waiting.n,
    checked: checked.checked,
    eligible: checked.eligible ?? 0,
    knockout: checked.knockout ?? 0
  };
}
