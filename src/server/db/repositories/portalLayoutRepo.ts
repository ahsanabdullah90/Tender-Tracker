import { db } from '../connection.js';
import type { CoverageRun } from '../../domain/layoutDrift.js';

/** Portal drift alarm (UP-3) storage: the "Layout changed?" flag on `portal_health` and the coverage of past scans. */

export interface PortalLayoutState {
  changedAt: string | null;
  note: string | null;
  snapshot: string | null;
  baselineFrom: string | null;
}

interface LayoutRow {
  portal_id: string;
  layout_changed_at: string | null;
  layout_note: string | null;
  layout_snapshot: string | null;
  layout_baseline_from: string | null;
}

function toState(r: LayoutRow | undefined): PortalLayoutState {
  return {
    changedAt: r?.layout_changed_at ?? null,
    note: r?.layout_note ?? null,
    snapshot: r?.layout_snapshot ?? null,
    baselineFrom: r?.layout_baseline_from ?? null
  };
}

export function getPortalLayoutState(portalId: string): PortalLayoutState {
  return toState(
    db
      .prepare(
        'SELECT portal_id, layout_changed_at, layout_note, layout_snapshot, layout_baseline_from FROM portal_health WHERE portal_id = ?'
      )
      .get(portalId) as LayoutRow | undefined
  );
}

/** Every portal that is currently flagged, for the portal health view. */
export function getPortalLayoutFlags(): Map<string, PortalLayoutState> {
  const rows = db
    .prepare(
      `SELECT portal_id, layout_changed_at, layout_note, layout_snapshot, layout_baseline_from
       FROM portal_health WHERE layout_changed_at IS NOT NULL`
    )
    .all() as LayoutRow[];
  return new Map(rows.map(r => [r.portal_id, toState(r)]));
}

/**
 * Past scans that measured coverage, newest first. `from` drops older scans (the operator accepted a new
 * layout); `before` keeps the baseline from the scans before a flag was raised, so a changed layout never
 * becomes the new normal by itself.
 */
export function getCoverageRuns(
  portalId: string,
  opts: { from?: string | null; before?: string | null; limit?: number } = {}
): CoverageRun[] {
  const rows = db
    .prepare(
      `SELECT outcome, used_ai_fallback, listed_count, with_date_count, with_ref_count, with_doc_count
       FROM portal_scan_runs
       WHERE portal_id = @portalId AND with_date_count IS NOT NULL
         AND (@from IS NULL OR started_at >= @from) AND (@before IS NULL OR started_at < @before)
       ORDER BY started_at DESC, id DESC LIMIT @limit`
    )
    .all({ portalId, from: opts.from ?? null, before: opts.before ?? null, limit: opts.limit ?? 10 }) as {
    outcome: string;
    used_ai_fallback: number;
    listed_count: number;
    with_date_count: number;
    with_ref_count: number | null;
    with_doc_count: number | null;
  }[];
  return rows.map(r => ({
    outcome: r.outcome,
    usedAiFallback: Boolean(r.used_ai_fallback),
    listed: r.listed_count,
    withDate: r.with_date_count,
    withRef: r.with_ref_count ?? 0,
    withDoc: r.with_doc_count ?? 0
  }));
}

/** Raises the flag, or refreshes the note while it is already up (the first time and the snapshot are kept). */
export function setPortalLayoutChanged(portalId: string, note: string, snapshot: string | null, atIso: string): void {
  db.prepare(
    `UPDATE portal_health SET layout_changed_at = COALESCE(layout_changed_at, @at), layout_note = @note,
       layout_snapshot = COALESCE(layout_snapshot, @snapshot) WHERE portal_id = @portalId`
  ).run({ portalId, note, snapshot, at: atIso });
}

/**
 * Lowers the flag. `acceptNewLayout` also starts the baseline afresh from now, for a portal whose new
 * layout is here to stay; without it the old baseline stays (the layout came back by itself).
 */
export function clearPortalLayoutChanged(
  portalId: string,
  opts: { acceptNewLayout?: boolean; atIso?: string } = {}
): void {
  db.prepare(
    `UPDATE portal_health SET layout_changed_at = NULL, layout_note = NULL, layout_snapshot = NULL,
       layout_baseline_from = CASE WHEN @accept = 1 THEN @at ELSE layout_baseline_from END WHERE portal_id = @portalId`
  ).run({ portalId, accept: opts.acceptNewLayout ? 1 : 0, at: opts.atIso ?? new Date().toISOString() });
}
