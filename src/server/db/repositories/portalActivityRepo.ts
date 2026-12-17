import { db } from '../connection.js';

/**
 * Per-portal listing activity for the portal health view, in a few grouped queries. "First seen" is
 * when a listing entered the app: `tenders.created_at` or `filtered_tenders.filtered_at`.
 */
export interface PortalListingStats {
  relevantOpen: number;
  relevantWithDocuments: number;
  recentRelevantOpen: number;
  recentMissingDocuments: number;
  newThisWeek: number;
  lastNewListingAt: string | null;
  activeDays: string[];
}

const EMPTY: PortalListingStats = {
  relevantOpen: 0,
  relevantWithDocuments: 0,
  recentRelevantOpen: 0,
  recentMissingDocuments: 0,
  newThisWeek: 0,
  lastNewListingAt: null,
  activeDays: []
};

interface TenderStatsRow {
  portal_id: string;
  relevant_open: number | null;
  with_docs: number | null;
  recent_open: number | null;
  recent_missing: number | null;
}

export function getPortalListingStats(nowIso: string = new Date().toISOString()): Map<string, PortalListingStats> {
  const out = new Map<string, PortalListingStats>();
  const get = (id: string) => {
    let s = out.get(id);
    if (!s) out.set(id, (s = { ...EMPTY, activeDays: [] }));
    return s;
  };

  // Relevant = New Opportunity, shown in the Inbox (not held for scope) and not closed. A file counts
  // when a cached dossier has a size; tenders whose documents are still queued are not "missing",
  // while failed or partial fetches still count as missing even if a portal notice was cached.
  const tenderRows = db
    .prepare(
      `SELECT portal_id,
         SUM(is_open) AS relevant_open,
         SUM(is_open * has_file) AS with_docs,
         SUM(is_open * is_recent) AS recent_open,
         SUM(is_open * is_recent * (CASE WHEN has_file = 0 OR doc_fetch_status IN ('failed', 'partial') THEN 1 ELSE 0 END) * is_settled) AS recent_missing
       FROM (
         SELECT portal_id,
           COALESCE(doc_fetch_status, 'none') AS doc_fetch_status,
           (pipeline_status = 'New Opportunity' AND COALESCE(ingestion_status, 'ready') != 'awaiting_scope'
             AND (closing_date IS NULL OR julianday(closing_date) >= julianday(@now))) AS is_open,
           (julianday(created_at) >= julianday(@now) - 14) AS is_recent,
           (COALESCE(doc_fetch_status, 'none') NOT IN ('pending')) AS is_settled,
           EXISTS (
             SELECT 1 FROM json_each(CASE WHEN json_valid(cached_dossiers) THEN cached_dossiers ELSE '[]' END) j
             WHERE COALESCE(json_extract(j.value, '$.sizeBytes'), 0) > 0
           ) AS has_file
         FROM tenders
       )
       GROUP BY portal_id`
    )
    .all({ now: nowIso }) as TenderStatsRow[];
  for (const r of tenderRows) {
    const s = get(r.portal_id);
    s.relevantOpen = r.relevant_open ?? 0;
    s.relevantWithDocuments = r.with_docs ?? 0;
    s.recentRelevantOpen = r.recent_open ?? 0;
    s.recentMissingDocuments = r.recent_missing ?? 0;
  }

  const firstSeen = `SELECT portal_id, created_at AS seen_at FROM tenders
                     UNION ALL SELECT portal_id, filtered_at AS seen_at FROM filtered_tenders`;
  const summary = db
    .prepare(
      `SELECT portal_id, MAX(seen_at) AS last_seen,
         SUM(CASE WHEN julianday(seen_at) >= julianday(@now) - 7 THEN 1 ELSE 0 END) AS week
       FROM (${firstSeen}) GROUP BY portal_id`
    )
    .all({ now: nowIso }) as { portal_id: string; last_seen: string | null; week: number | null }[];
  for (const r of summary) {
    const s = get(r.portal_id);
    s.lastNewListingAt = r.last_seen;
    s.newThisWeek = r.week ?? 0;
  }

  // Active days in Pakistan time over the last 60 days.
  const days = db
    .prepare(
      `SELECT DISTINCT portal_id, date(seen_at, '+5 hours') AS day FROM (${firstSeen})
       WHERE julianday(seen_at) >= julianday(@now) - 60 ORDER BY day`
    )
    .all({ now: nowIso }) as { portal_id: string; day: string | null }[];
  for (const r of days) if (r.day) get(r.portal_id).activeDays.push(r.day);

  return out;
}

export function emptyPortalListingStats(): PortalListingStats {
  return { ...EMPTY, activeDays: [] };
}
