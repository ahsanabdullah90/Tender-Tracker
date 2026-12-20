import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import {
  db,
  initDatabase,
  getPortalListingStats,
  listPortalScanRuns,
  getLatestPortalScanRuns,
  pruneOldPortalScanRuns,
  recordPortalScanRun,
  updatePortalHealth
} from '../../src/server/db/index.js';
import { getPortalWatchEvents, recordPortalWatchChanges } from '../../src/server/services/portalWatch.js';
import type { PortalScanRun } from '../../src/shared/portalHealth.js';
import { daysFromNow } from '../setup/dates.js';

const PREFIX = 't-portal-activity-';
const NOW = '2026-12-11T06:00:00.000Z'; // explicit-now: passed to getPortalListingStats, so it can stay fixed
// Scan runs are pruned after 90 days, so their dates are built from today.
const RECENT_START = daysFromNow(-5, 5);
const RECENT_END = new Date(Date.parse(RECENT_START) + 5000).toISOString();
const EARLIER_START = daysFromNow(-6, 5);
const EARLIER_END = new Date(Date.parse(EARLIER_START) + 5000).toISOString();

function run(over: Partial<PortalScanRun> = {}): PortalScanRun {
  return {
    portal_id: 'mofept',
    started_at: RECENT_START,
    finished_at: RECENT_END,
    outcome: 'ok',
    error_code: null,
    listed_count: 12,
    new_count: 2,
    relevant_count: 1,
    filtered_count: 11,
    pages_read: 1,
    pages_available: 1,
    duration_ms: 5000,
    used_ai_fallback: false,
    ...over
  };
}

function insertTender(
  id: string,
  createdAt: string,
  over: { dossiers?: string; status?: string; portalId?: string; docFetchStatus?: string } = {}
) {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, closing_date,
       pipeline_status, ingestion_status, cached_dossiers, doc_fetch_status, created_at)
     VALUES (?, ?, ?, 'World Bank', 'Consulting services', 'Ministry', 'https://example.com/t',
       '2099-01-15T09:00:00.000Z', ?, 'ready', ?, ?, ?)`
  ).run(
    id,
    id,
    over.portalId ?? 'worldbank',
    over.status ?? 'New Opportunity',
    over.dossiers ?? '[]',
    over.docFetchStatus ?? 'none',
    createdAt
  );
}

describe('portal scan history and activity', () => {
  const cleanup = () => {
    db.prepare('DELETE FROM portal_scan_runs').run();
    db.prepare(`DELETE FROM tenders WHERE id LIKE '${PREFIX}%'`).run();
    db.prepare(`DELETE FROM app_settings WHERE key IN ('portal_watch_states', 'portal_watch_events')`).run();
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
  });
  afterEach(cleanup);

  it('records scan runs, returns the latest and last good one per portal, and prunes after 90 days', () => {
    recordPortalScanRun(run({ started_at: EARLIER_START, finished_at: EARLIER_END }));
    recordPortalScanRun(run({ outcome: 'error', error_code: 'TIMEOUT', listed_count: 0, used_ai_fallback: true }));
    recordPortalScanRun(run({ started_at: '2026-01-01T00:00:00.000Z', finished_at: '2026-01-01T00:00:01.000Z' }));

    const latest = getLatestPortalScanRuns().get('mofept');
    expect(latest?.latest).toMatchObject({ outcome: 'error', error_code: 'TIMEOUT', used_ai_fallback: true });
    expect(latest?.lastGoodAt).toBe(EARLIER_END);
    expect(listPortalScanRuns(daysFromNow(-20), 'mofept')).toHaveLength(2);

    expect(pruneOldPortalScanRuns(90)).toBe(1);
    expect(listPortalScanRuns('2000-01-01T00:00:00.000Z')).toHaveLength(2);
  });

  it('counts relevant open tenders, files, missing documents, new this week and active days', () => {
    insertTender(`${PREFIX}1`, '2026-12-10 04:00:00', { dossiers: '[{"filename":"a.pdf","sizeBytes":2048}]' });
    insertTender(`${PREFIX}2`, '2026-12-09 04:00:00');
    insertTender(`${PREFIX}3`, '2026-12-08 20:00:00');
    insertTender(`${PREFIX}4`, '2026-10-01 04:00:00', { status: 'Passed' });

    const wb = getPortalListingStats(NOW).get('worldbank')!;
    expect(wb).toMatchObject({
      relevantOpen: 3,
      relevantWithDocuments: 1,
      recentRelevantOpen: 3,
      recentMissingDocuments: 2,
      newThisWeek: 3,
      lastNewListingAt: '2026-12-10 04:00:00'
    });
    // 2026-12-08 20:00 UTC is 9 Dec in Pakistan.
    expect(wb.activeDays).toEqual(['2026-12-09', '2026-12-10']);
  });

  it('does not flag complete Portal notice dossiers as missing, while failed/partial fetches still count as missing', () => {
    insertTender(`${PREFIX}bppra-ok`, '2026-12-10 04:00:00', {
      portalId: 'bppra',
      dossiers: '[{"label":"Portal notice","sizeBytes":2400,"clientDocument":false}]',
      docFetchStatus: 'complete'
    });
    insertTender(`${PREFIX}bppra-fail`, '2026-12-10 05:00:00', {
      portalId: 'bppra',
      dossiers: '[{"label":"Portal notice","sizeBytes":2400,"clientDocument":false}]',
      docFetchStatus: 'failed'
    });
    insertTender(`${PREFIX}bppra-partial`, '2026-12-10 06:00:00', {
      portalId: 'bppra',
      dossiers: '[{"label":"Portal notice","sizeBytes":2400,"clientDocument":false}]',
      docFetchStatus: 'partial'
    });

    const bppra = getPortalListingStats(NOW).get('bppra')!;
    expect(bppra.relevantOpen).toBe(3);
    expect(bppra.recentMissingDocuments).toBe(2);
  });

  it('counts only a failed document state as missing, and reports notice-only and sign-in separately (DR-2)', () => {
    const states: [string, string][] = [
      ['failed', 'failed'],
      ['notice', 'no_files_published'],
      ['signin', 'needs_sign_in'],
      ['retrying', 'retrying'],
      ['blocked', 'portal_blocked'],
      ['unchecked', 'not_checked']
    ];
    states.forEach(([name, state], i) => {
      insertTender(`${PREFIX}state-${name}`, `2026-12-10 0${i}:00:00`, { portalId: 'bppra', docFetchStatus: 'none' });
      db.prepare('UPDATE tenders SET doc_state = ? WHERE id = ?').run(state, `${PREFIX}state-${name}`);
    });

    const bppra = getPortalListingStats(NOW).get('bppra')!;
    expect(bppra.relevantOpen).toBe(6);
    expect(bppra.failedDocuments).toBe(1);
    expect(bppra.recentMissingDocuments).toBe(1);
    expect(bppra.noticeOnly).toBe(1);
    expect(bppra.needsSignIn).toBe(1);
  });
  it('serves GET /api/portals/activity and the 14-day run list', async () => {
    insertTender(`${PREFIX}1`, new Date().toISOString());
    recordPortalScanRun(run({ portal_id: 'worldbank', started_at: new Date().toISOString() }));
    const app = createApp();

    const res = await request(app).get('/api/portals/activity');
    expect(res.status).toBe(200);
    const wb = res.body.portals.find((p: { portal_id: string }) => p.portal_id === 'worldbank');
    expect(wb).toMatchObject({ listedLastScan: 12, relevantOpen: 1 });
    expect(wb.health.state).toBeTypeOf('string');

    const runs = await request(app).get('/api/portals/worldbank/runs?days=14');
    expect(runs.status).toBe(200);
    expect(runs.body.runs).toHaveLength(1);
  });

  it('logs one watch event when a portal turns Blocked, and none while it stays Blocked', () => {
    updatePortalHealth('mofept', {
      status: 'error',
      last_scan_at: new Date().toISOString(),
      last_success_at: '2026-12-03T04:00:00.000Z'
    });
    const first = recordPortalWatchChanges();
    expect(first.filter(e => e.portal_id === 'mofept')).toHaveLength(1);
    expect(recordPortalWatchChanges().filter(e => e.portal_id === 'mofept')).toHaveLength(0);
    expect(getPortalWatchEvents().find(e => e.portal_id === 'mofept')).toMatchObject({ state: 'blocked' });
  });
});
