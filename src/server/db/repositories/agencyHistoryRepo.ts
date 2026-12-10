import { db } from '../connection.js';
import { Tender, TENDER_STATUSES, type AgencyHistorySummary, type OpportunityStatus } from '../../../shared/types.js';
import { NOT_STAGING_SQL } from './tenderLifecycleRepo.js';

/** Agency bid history: normalised procuring-agency names and the per-agency outcome summary (Upgrade 5.2). */

/**
 * Agency name key for history grouping (Upgrade 5.2): case, punctuation, `&`/`and`, a leading
 * "The" and parenthesised acronyms are ignored, so "The Higher Education Commission (HEC)" and
 * "Higher Education Commission" group together.
 */
export function normalizeAgencyName(name: string | null | undefined): string {
  return (name || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^the /, '');
}

/**
 * Adds the normalised key for any organization string not yet in `agency_names` (DA-9), so the
 * history lookup is an indexed equality instead of normalising every tender per detail view.
 * Usually a no-op: only names first seen since the last call are normalised.
 */
export function syncAgencyNames(): number {
  const missing = db
    .prepare(
      `SELECT DISTINCT organization FROM tenders
       WHERE organization IS NOT NULL AND organization != ''
         AND organization NOT IN (SELECT organization FROM agency_names)`
    )
    .all() as { organization: string }[];
  if (missing.length === 0) return 0;
  const insert = db.prepare('INSERT OR IGNORE INTO agency_names (organization, norm) VALUES (?, ?)');
  db.transaction(() => {
    for (const { organization } of missing) insert.run(organization, normalizeAgencyName(organization));
  })();
  return missing.length;
}

/** Removes normalized agency rows whose organization no longer exists on any stored tender. */
export function pruneOrphanAgencyNames(): number {
  return db
    .prepare(
      `DELETE FROM agency_names
       WHERE organization NOT IN (
         SELECT DISTINCT organization FROM tenders WHERE organization IS NOT NULL AND organization != ''
       )`
    )
    .run().changes;
}

export type AgencyHistoryRow = Pick<
  Tender,
  | 'id'
  | 'title'
  | 'organization'
  | 'reference_no'
  | 'pipeline_status'
  | 'closing_date'
  | 'publish_date'
  | 'publish_date_source'
  | 'has_corrigendum'
  | 'created_at'
>;

export const AGENCY_HISTORY_RECENT_LIMIT = 10;

/** Past tenders, corrigendum rate, average lead time and our pipeline outcomes for one agency. */
export function getAgencyHistorySummary(organization: string, excludeTenderId: string): AgencyHistorySummary {
  const key = normalizeAgencyName(organization);
  const outcomes = Object.fromEntries(TENDER_STATUSES.map(s => [s, 0])) as Record<OpportunityStatus, number>;
  const empty: AgencyHistorySummary = {
    organization,
    normalizedName: key,
    totalTenders: 0,
    corrigendumCount: 0,
    corrigendumRate: 0,
    avgLeadTimeDays: null,
    outcomes,
    recent: []
  };
  if (!key) return empty;

  syncAgencyNames();
  const rows = db
    .prepare(
      `SELECT id, title, organization, reference_no, pipeline_status, closing_date, publish_date,
              publish_date_source, has_corrigendum, created_at
       FROM tenders
       WHERE organization IN (SELECT organization FROM agency_names WHERE norm = ?)
         AND id != ? AND ${NOT_STAGING_SQL}`
    )
    .all(key, excludeTenderId) as AgencyHistoryRow[];
  if (rows.length === 0) return empty;

  let corrigendumCount = 0;
  let leadTotal = 0;
  let leadCount = 0;
  for (const row of rows) {
    if (row.has_corrigendum === 1) corrigendumCount++;
    if (row.pipeline_status in outcomes) outcomes[row.pipeline_status]++;
    // An upload-folder publish date is only an upper bound (docs/13), so fall back to first-seen.
    const start = Date.parse((row.publish_date_source !== 'upload_folder' && row.publish_date) || row.created_at || '');
    const end = Date.parse(row.closing_date || '');
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
      leadTotal += (end - start) / 86_400_000;
      leadCount++;
    }
  }

  const sortKey = (r: AgencyHistoryRow) => Date.parse(r.closing_date || r.created_at || '') || 0;
  const recent = [...rows]
    .sort((a, b) => sortKey(b) - sortKey(a))
    .slice(0, AGENCY_HISTORY_RECENT_LIMIT)
    .map(r => ({
      id: r.id,
      title: r.title,
      reference_no: r.reference_no,
      pipeline_status: r.pipeline_status,
      closing_date: r.closing_date,
      has_corrigendum: r.has_corrigendum
    }));

  return {
    organization,
    normalizedName: key,
    totalTenders: rows.length,
    corrigendumCount,
    corrigendumRate: corrigendumCount / rows.length,
    avgLeadTimeDays: leadCount > 0 ? Math.round((leadTotal / leadCount) * 10) / 10 : null,
    outcomes,
    recent
  };
}
