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

/** Absolute path of a stored snapshot, or null when it is not a file inside the snapshot folder. */
export function layoutSnapshotPath(stored: string | null | undefined): string | null {
  if (!stored) return null;
  const dir = path.resolve(DATA_DIR, SNAPSHOT_DIR_NAME);
  const full = path.resolve(DATA_DIR, stored);
  return path.dirname(full) === dir && full.endsWith('.html') ? full : null;
}

function deleteSnapshot(stored: string | null): void {
  const full = layoutSnapshotPath(stored);
  if (!full) return;
  try {
    fs.rmSync(full, { force: true });
  } catch (err) {
    reportIgnoredError('layoutDrift.deleteSnapshot', err);
  }
}

/**
 * The operator checked the page and accepts it: lowers the flag, deletes its saved page and starts the
 * baseline afresh. Returns false (and changes nothing) when no flag is up.
 */
export function acceptNewLayout(portalId: string): boolean {
  const state = getPortalLayoutState(portalId);
  if (!state.changedAt) return false;
  clearPortalLayoutChanged(portalId, { acceptNewLayout: true });
  deleteSnapshot(state.snapshot);
  return true;
}

/**
 * Judges one scan against the baseline of the scans before it (call before the scan itself is stored).
 * While a flag is up the baseline stays frozen at the scans from before it was raised; the flag drops by
 * itself when a later scan is back within the normal range. `nowIso` is the scan's start time: it becomes the
 * flag time, so the scan that raised the alarm and every later one stay out of the baseline.
 * The saved page is only ever offered as a plain-text download, never rendered in the app (it is a portal's own HTML).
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
    deleteSnapshot(state.snapshot);
  }
}
