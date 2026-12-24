import { db } from '../connection.js';
import type { PortalScanRun } from '../../../shared/portalHealth.js';

/** Scan history: one row per portal scan (`portal_scan_runs`), kept 90 days. */

type ScanRunRow = Omit<PortalScanRun, 'used_ai_fallback'> & { used_ai_fallback: number; rn?: number };

function mapRun({ rn: _rn, ...r }: ScanRunRow): PortalScanRun {
  return { ...r, used_ai_fallback: Boolean(r.used_ai_fallback) };
}

export function recordPortalScanRun(run: PortalScanRun): void {
  db.prepare(
    `INSERT INTO portal_scan_runs (portal_id, started_at, finished_at, outcome, error_code, listed_count, new_count,
       relevant_count, filtered_count, pages_read, pages_available, duration_ms, used_ai_fallback,
       with_date_count, with_ref_count, with_doc_count)
     VALUES (@portal_id, @started_at, @finished_at, @outcome, @error_code, @listed_count, @new_count,
       @relevant_count, @filtered_count, @pages_read, @pages_available, @duration_ms, @used_ai_fallback,
       @with_date_count, @with_ref_count, @with_doc_count)`
  ).run({
    ...run,
    used_ai_fallback: run.used_ai_fallback ? 1 : 0,
    with_date_count: run.with_date_count ?? null,
    with_ref_count: run.with_ref_count ?? null,
    with_doc_count: run.with_doc_count ?? null
  });
}

/** Scans since `sinceIso`, oldest first, optionally for one portal. */
export function listPortalScanRuns(sinceIso: string, portalId?: string): PortalScanRun[] {
  const rows = (
    portalId
      ? db
          .prepare(
            'SELECT * FROM portal_scan_runs WHERE started_at >= ? AND portal_id = ? ORDER BY started_at ASC, id ASC'
          )
          .all(sinceIso, portalId)
      : db.prepare('SELECT * FROM portal_scan_runs WHERE started_at >= ? ORDER BY started_at ASC, id ASC').all(sinceIso)
  ) as ScanRunRow[];
  return rows.map(mapRun);
}

/** The latest scan of each portal, and the finish time of its latest successful one. */
export function getLatestPortalScanRuns(): Map<string, { latest: PortalScanRun; lastGoodAt: string | null }> {
  const latest = db
    .prepare(
      `SELECT * FROM (
         SELECT *, ROW_NUMBER() OVER (PARTITION BY portal_id ORDER BY started_at DESC, id DESC) AS rn
         FROM portal_scan_runs
       ) WHERE rn = 1`
    )
    .all() as ScanRunRow[];
  const good = db
    .prepare(
      `SELECT portal_id, MAX(finished_at) AS at FROM portal_scan_runs WHERE outcome IN ('ok', 'empty') GROUP BY portal_id`
    )
    .all() as { portal_id: string; at: string | null }[];
  const goodBy = new Map(good.map(g => [g.portal_id, g.at]));
  return new Map(latest.map(r => [r.portal_id, { latest: mapRun(r), lastGoodAt: goodBy.get(r.portal_id) ?? null }]));
}

export function pruneOldPortalScanRuns(retentionDays: number = 90): number {
  const cutoff = new Date(Date.now() - Math.max(1, retentionDays) * 86_400_000).toISOString();
  return db.prepare('DELETE FROM portal_scan_runs WHERE started_at < ?').run(cutoff).changes;
}
