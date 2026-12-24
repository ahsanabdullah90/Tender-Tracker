import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { db, initDatabase, recordPortalScanRun, getPortalLayoutState } from '../../src/server/db/index.js';
import { checkLayoutDrift } from '../../src/server/scrapers/layoutDriftCheck.js';
import { ScanRunLog } from '../../src/server/scrapers/scanRunLog.js';
import {
  buildPortalActivity,
  getPortalWatchEvents,
  recordPortalWatchChanges
} from '../../src/server/services/portalWatch.js';
import { DATA_DIR } from '../../src/server/domain/paths.js';
import type { PortalScanRun } from '../../src/shared/portalHealth.js';
import { daysFromNow } from '../setup/dates.js';

const PORTAL = 'mofept';

function stored(i: number, over: Partial<PortalScanRun> = {}): PortalScanRun {
  const start = daysFromNow(-10 + i, 5);
  return {
    portal_id: PORTAL,
    started_at: start,
    finished_at: new Date(Date.parse(start) + 5000).toISOString(),
    outcome: 'ok',
    error_code: null,
    listed_count: 20,
    new_count: 1,
    relevant_count: 1,
    filtered_count: 19,
    pages_read: 1,
    pages_available: 1,
    duration_ms: 5000,
    used_ai_fallback: false,
    with_date_count: 19,
    with_ref_count: 18,
    with_doc_count: 20,
    ...over
  };
}

const normal = { listed: 20, withDate: 19, withRef: 18, withDoc: 20 };
const broken = { listed: 20, withDate: 1, withRef: 18, withDoc: 20 };

describe('portal drift alarm (UP-3)', () => {
  const cleanup = () => {
    db.prepare('DELETE FROM portal_scan_runs').run();
    db.prepare(
      'UPDATE portal_health SET layout_changed_at = NULL, layout_note = NULL, layout_snapshot = NULL, layout_baseline_from = NULL'
    ).run();
    db.prepare(`DELETE FROM app_settings WHERE key IN ('portal_watch_states', 'portal_watch_events')`).run();
    fs.rmSync(path.join(DATA_DIR, 'layout-snapshots'), { recursive: true, force: true });
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
  });
  afterEach(cleanup);

  it('stores the coverage of a scan and uses it to judge the next one', () => {
    for (let i = 0; i < 5; i++) recordPortalScanRun(stored(i));
    checkLayoutDrift(PORTAL, normal, '<html>fine</html>');
    expect(getPortalLayoutState(PORTAL).changedAt).toBeNull();
  });

  it('raises the flag, keeps the page HTML under data/, and logs one event', () => {
    for (let i = 0; i < 5; i++) recordPortalScanRun(stored(i));
    checkLayoutDrift(PORTAL, broken, '<html>new layout</html>', '2026-12-25T05:00:00.000Z');

    const state = getPortalLayoutState(PORTAL);
    expect(state).toMatchObject({
      changedAt: '2026-12-25T05:00:00.000Z',
      note: 'closing date 95% → 5%',
      snapshot: 'layout-snapshots/mofept.html'
    });
    expect(fs.readFileSync(path.join(DATA_DIR, 'layout-snapshots', 'mofept.html'), 'utf8')).toBe(
      '<html>new layout</html>'
    );

    db.prepare(
      `UPDATE portal_health SET last_scan_at = '2026-12-25T05:00:00.000Z', status = 'online', consecutive_zero_yields = 0
       WHERE portal_id = ?`
    ).run(PORTAL);
    const activity = buildPortalActivity().find(p => p.portal_id === PORTAL)!;
    expect(activity.health).toMatchObject({ state: 'layout_changed', label: 'Layout changed?' });
    expect(recordPortalWatchChanges().map(e => e.state)).toContain('layout_changed');
    expect(getPortalWatchEvents().filter(e => e.portal_id === PORTAL)).toHaveLength(1);
    expect(recordPortalWatchChanges()).toHaveLength(0);
  });

  it('keeps the first snapshot and the baseline frozen while the flag stays up, then drops it when the layout returns', () => {
    for (let i = 0; i < 5; i++) recordPortalScanRun(stored(i));
    checkLayoutDrift(PORTAL, broken, '<html>first</html>');
    // Later drifted scans are stored but must not become the new normal.
    for (let i = 5; i < 9; i++) recordPortalScanRun(stored(i, { with_date_count: 1 }));
    checkLayoutDrift(PORTAL, broken, '<html>second</html>');
    expect(fs.readFileSync(path.join(DATA_DIR, 'layout-snapshots', 'mofept.html'), 'utf8')).toBe('<html>first</html>');
    expect(getPortalLayoutState(PORTAL).changedAt).not.toBeNull();

    checkLayoutDrift(PORTAL, { listed: 3, withDate: 3, withRef: 3, withDoc: 3 }); // too few listings: no verdict
    expect(getPortalLayoutState(PORTAL).changedAt).not.toBeNull();
    checkLayoutDrift(PORTAL, normal);
    expect(getPortalLayoutState(PORTAL)).toMatchObject({ changedAt: null, note: null, snapshot: null });
  });

  it('judges nothing without history, and never reads old scans that did not measure coverage', () => {
    for (let i = 0; i < 5; i++)
      recordPortalScanRun(stored(i, { with_date_count: null, with_ref_count: null, with_doc_count: null }));
    checkLayoutDrift(PORTAL, broken, '<html/>');
    expect(getPortalLayoutState(PORTAL).changedAt).toBeNull();
  });

  it('ScanRunLog measures a clean read, stores it, and skips an AI-fallback read', () => {
    const items = Array.from({ length: 6 }, (_, i) => ({
      title: `t${i}`,
      organization: 'o',
      directUrl: `https://example.org/${i}`,
      closingDate: i < 4 ? '2026-12-30' : null,
      referenceNo: `R-${i}`,
      attachmentUrls: i === 0 ? ['https://example.org/a.pdf'] : []
    }));
    const clean = new ScanRunLog(PORTAL);
    clean.finishScrape({ items, hitlRequired: false, pageHtml: '<html/>' }, false);
    clean.save();
    const ai = new ScanRunLog(PORTAL);
    ai.finishScrape({ items, hitlRequired: false, usedAiFallback: true }, true);
    ai.save();

    const rows = db
      .prepare(
        'SELECT used_ai_fallback AS ai, with_date_count AS d, with_ref_count AS r, with_doc_count AS f FROM portal_scan_runs ORDER BY id'
      )
      .all();
    expect(rows).toEqual([
      { ai: 0, d: 4, r: 6, f: 1 },
      { ai: 1, d: null, r: null, f: null }
    ]);
  });

  it('POST /api/portals/:id/layout-ack accepts the new layout and starts the baseline afresh', async () => {
    for (let i = 0; i < 5; i++) recordPortalScanRun(stored(i));
    checkLayoutDrift(PORTAL, broken, '<html/>');
    const app = createApp();

    expect((await request(app).post('/api/portals/nope/layout-ack')).status).toBe(404);
    const res = await request(app).post(`/api/portals/${PORTAL}/layout-ack`);
    expect(res.status).toBe(200);
    const state = getPortalLayoutState(PORTAL);
    expect(state.changedAt).toBeNull();
    expect(state.baselineFrom).not.toBeNull();
    // Old scans no longer count: the same drifted scan now has no baseline and raises nothing.
    checkLayoutDrift(PORTAL, broken, '<html/>');
    expect(getPortalLayoutState(PORTAL).changedAt).toBeNull();
  });
});
