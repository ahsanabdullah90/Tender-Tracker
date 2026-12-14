import {
  getAppSetting,
  setAppSetting,
  listSamePortalReferenceRows,
  mergeRepublishedDuplicates,
  type SameReferenceRow
} from '../db/index.js';
import { isSamePortalRepublish } from './deduplicator.js';

export const REPUBLISHED_DUPLICATES_SWEEP_KEY = 'migration_republished_duplicates_v1_2026_12';

const PIPELINE_STAGES = new Set(['Under Review', 'Planned', 'Preparing Bid', 'Submitted', 'Won', 'Lost', 'Cancelled']);

/** A copy the operator engaged with short of the Pipeline: Watching, starred or with notes. */
function isEngaged(row: SameReferenceRow): boolean {
  const status = row.pipeline_status || 'New Opportunity';
  if (PIPELINE_STAGES.has(status) || status === 'Passed') return false;
  return status === 'Watching' || Number(row.is_bookmarked) === 1 || Boolean(row.status_notes?.trim());
}

/**
 * Which copy to keep: one in the Pipeline, then one the operator Passed, else the newest publication. A Passed
 * copy gives way when a sibling is engaged (Watching, starred, notes), so the tender is not hidden from the Inbox;
 * the keeper inherits the star, Watching and notes from the merged copies.
 */
function keeperRank(row: SameReferenceRow, engagedSibling: boolean): number {
  const status = row.pipeline_status || 'New Opportunity';
  if (PIPELINE_STAGES.has(status)) return 3;
  if (status === 'Passed') return engagedSibling ? -1 : 2;
  return 0;
}
function time(value: string | null): number {
  const ms = value ? new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`).getTime() : NaN;
  return isNaN(ms) ? 0 : ms;
}

export function pickKeeper(rows: SameReferenceRow[]): SameReferenceRow {
  const engaged = rows.some(isEngaged);
  return [...rows].sort(
    (a, b) =>
      keeperRank(b, engaged) - keeperRank(a, engaged) ||
      time(b.closing_date) - time(a.closing_date) ||
      time(b.created_at) - time(a.created_at) ||
      a.id.localeCompare(b.id)
  )[0];
}

/**
 * Merges tenders a portal re-published under the same reference (EPADS gives each publication a new
 * listing id) that were stored twice before the dedup fix (DED-8). Runs once per install.
 * Returns how many duplicate rows were removed.
 */
export function sweepRepublishedDuplicates(options: { force?: boolean } = {}): number {
  if (!options.force && getAppSetting(REPUBLISHED_DUPLICATES_SWEEP_KEY) === 'done') return 0;
  const groups = new Map<string, SameReferenceRow[]>();
  for (const row of listSamePortalReferenceRows()) {
    const key = `${row.portal_id}\u0000${row.reference_norm}`;
    const list = groups.get(key);
    if (list) list.push(row);
    else groups.set(key, [row]);
  }
  let removed = 0;
  for (const rows of groups.values()) {
    const keeper = pickKeeper(rows);
    const copies = rows.filter(
      r =>
        r.id !== keeper.id &&
        isSamePortalRepublish({ ...r, portalId: r.portal_id }, keeper, keeper.reference_norm) &&
        keeperRank(r, false) < 3
    );
    removed += mergeRepublishedDuplicates(keeper, copies);
  }
  setAppSetting(REPUBLISHED_DUPLICATES_SWEEP_KEY, 'done');
  return removed;
}
