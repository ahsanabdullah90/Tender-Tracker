import { db } from '../connection.js';
import { checkTenderExclusion, type TenderExclusionReason } from '../../domain/tenderExclusions.js';

/**
 * Tenders already in the app that fall under the operator's exclusions (M&R work, PKR 25M or less;
 * docs/13 MATCH-12), grouped by reason. Only untouched new opportunities are returned: a tender that
 * is tracked, bookmarked, noted, brought back by the operator, rescued by the AI fit check, added by
 * hand or with a proposal stays. Simply having opened a tender does not protect it. The value can
 * come from the listing or, later, from its documents, so the retention cycle runs this every time.
 */
export function getExcludedTenderIds(limit: number = 200): Record<TenderExclusionReason, string[]> {
  const rows = db
    .prepare(
      `SELECT id, title, estimated_value FROM tenders
       WHERE COALESCE(ingestion_status, 'ready') IN ('ready', 'awaiting_scope')
         AND portal_id != 'manual'
         AND restored_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM tender_profile_state ps
           WHERE ps.tender_id = tenders.id
             AND (ps.stage != 'New Opportunity' OR ps.is_starred = 1 OR TRIM(ps.notes) != '' OR ps.fit_rescued = 1)
         )
         AND NOT EXISTS (SELECT 1 FROM proposal_snapshots s WHERE s.tender_id = tenders.id)`
    )
    .all() as { id: string; title: string; estimated_value: string | null }[];

  const result: Record<TenderExclusionReason, string[]> = { repair_maintenance: [], under_value: [] };
  let found = 0;
  for (const row of rows) {
    const exclusion = checkTenderExclusion({ title: row.title, estimatedValue: row.estimated_value });
    if (!exclusion) continue;
    result[exclusion.reason].push(row.id);
    if (++found >= limit) break;
  }
  return result;
}
