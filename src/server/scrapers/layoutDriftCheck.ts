import fs from 'fs';
import path from 'path';
import {
  clearPortalLayoutChanged,
  getCoverageRuns,
  getPortalLayoutState,
  setPortalLayoutChanged
} from '../db/index.js';
import { DATA_DIR } from '../domain/paths.js';
import { describeLayoutDrops, judgeLayout, type ListingCoverage } from '../domain/layoutDrift.js';
import { reportIgnoredError } from '../../shared/errors.js';

/**
 * Portal drift alarm (UP-3), run after each clean scan: compares the share of listings with a closing
 * date, a reference and a document link with the portal's own recent norm, raises "Layout changed?"
 * on a big drop and saves that page's HTML for a look. It only flags and saves; it never changes a URL,
 * a selector or a scan, and never starts the healer (the 7 scraper rules still decide that).
 */

const SNAPSHOT_DIR_NAME = 'layout-snapshots';
const MAX_SNAPSHOT_CHARS = 2_000_000;
const SAFE_PORTAL_ID = /^[A-Za-z0-9_-]+$/;

/** One snapshot per portal (the latest alarm overwrites the last); returns its path under the data folder. */
function saveSnapshot(portalId: string, html: string | undefined): string | null {
  if (!html || !SAFE_PORTAL_ID.test(portalId)) return null;
  try {
    const dir = path.resolve(DATA_DIR, SNAPSHOT_DIR_NAME);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${portalId}.html`), html.slice(0, MAX_SNAPSHOT_CHARS), 'utf8');
    return `${SNAPSHOT_DIR_NAME}/${portalId}.html`;
  } catch (err) {
    reportIgnoredError('layoutDrift.snapshot', err);
    return null;
  }
}

/**
 * Judges one scan against the baseline of the scans before it (call before the scan itself is stored).
 * While a flag is up the baseline stays frozen at the scans from before it was raised; the flag drops by
 * itself when a later scan is back within the normal range.
 */
export function checkLayoutDrift(
  portalId: string,
  coverage: ListingCoverage,
  pageHtml?: string,
  nowIso?: string
): void {
  const state = getPortalLayoutState(portalId);
  const previous = getCoverageRuns(portalId, { from: state.baselineFrom, before: state.changedAt });
  const verdict = judgeLayout(coverage, previous);
  if (verdict.drifted) {
    const snapshot = state.changedAt ? null : saveSnapshot(portalId, pageHtml);
    setPortalLayoutChanged(portalId, describeLayoutDrops(verdict.drops), snapshot, nowIso ?? new Date().toISOString());
  } else if (state.changedAt && verdict.skipped === null) {
    clearPortalLayoutChanged(portalId);
  }
}
