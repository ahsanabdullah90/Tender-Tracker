import { beforeEach, describe, expect, it } from 'vitest';
import type { Tender } from '../../src/shared/types.js';
import {
  REMOVED_PORTALS,
  computePortalTiles,
  isAlwaysShownPortalTile,
  isRemovedPortalTender,
  readInboxGroupBy,
  saveInboxGroupBy
} from '../../src/client/components/inbox/portalTilesModel.js';
import { groupRunsByDay } from '../../src/client/components/sources/portals/portalRunDays.js';
import { parseQuietAfterDays } from '../../src/client/components/sources/portals/usePortalEditor.js';
import { portalActivityFacts } from '../../src/client/components/sources/portals/PortalActivityLine.js';
import { portalWatchItems } from '../../src/client/components/today/PortalWatchLine.js';
import { activity } from './portal-health-fixtures.js';

const NOW = Date.parse('2026-12-10T07:00:00.000Z');
const DAY = 86_400_000;

function tender(id: string, portal_id: string, extra: Partial<Tender> = {}): Tender {
  return {
    id,
    portal_id,
    portal_name: portal_id,
    title: id,
    pipeline_status: 'New Opportunity',
    closing_date: new Date(NOW + 20 * DAY).toISOString(),
    publish_date: new Date(NOW - DAY).toISOString(),
    created_at: new Date(NOW - DAY).toISOString(),
    domain_tracks: [],
    viewed: 0,
    is_bookmarked: 0,
    ...extra
  } as Tender;
}

describe('computePortalTiles', () => {
  const portals = [
    activity('busy', 'healthy', 'Last new listing today'),
    activity('kppra', 'healthy', 'Last new listing yesterday'),
    activity('quiet', 'quiet', 'Quiet for 9 days (usually 2)'),
    activity('epms_ppra', 'blocked', 'Blocked since 3 Dec'),
    activity('idle', 'healthy', 'No listings yet'),
    activity('fresh', 'not_checked', 'Not checked yet: run a scan')
  ];
  const tenders = [
    tender('b1', 'busy'),
    tender('b2', 'busy', { viewed: 1 }),
    tender('b3', 'busy', { closing_date: new Date(NOW + 2 * DAY).toISOString() }),
    tender('k1', 'kppra'),
    tender('closed', 'busy', { closing_date: new Date(NOW - DAY).toISOString() }),
    tender('gone1', 'deleted_portal'),
    tender('gone2', '')
  ];

  it('orders PPRA boards first, then portals needing attention, then by open tenders', () => {
    const tiles = computePortalTiles(tenders, portals, { viewedIds: new Set(), now: NOW });
    expect(tiles.map(t => t.key)).toEqual(['epms_ppra', 'kppra', 'quiet', 'busy', 'fresh', 'idle', REMOVED_PORTALS]);
  });

  it('counts unread, closing within 7 days and open like the keyword-group tiles (closed left out)', () => {
    const tiles = computePortalTiles(tenders, portals, { viewedIds: new Set(['b1']), now: NOW });
    const busy = tiles.find(t => t.key === 'busy');
    expect(busy).toMatchObject({ open: 3, unread: 1, closingSoon: 1, attention: false });
    expect(tiles.find(t => t.key === 'quiet')).toMatchObject({ open: 0, attention: true });
  });

  it('counts the failed and retrying documents a tile can retry (DR-4)', () => {
    const withFailures = portals.map(p =>
      p.portal_id === 'busy' ? { ...p, failedDocuments: 2, retryingDocuments: 1 } : p
    );
    const tiles = computePortalTiles(tenders, withFailures, { viewedIds: new Set(), now: NOW });
    expect(tiles.find(t => t.key === 'busy')?.retryable).toBe(3);
    expect(tiles.find(t => t.key === 'fresh')?.retryable).toBe(0);
    expect(tiles.find(t => t.key === REMOVED_PORTALS)?.retryable).toBe(0);
  });

  it('collects tenders of deleted portals in one Removed portals tile, shown only when it has tenders', () => {
    const tiles = computePortalTiles(tenders, portals, { viewedIds: new Set(), now: NOW });
    expect(tiles.at(-1)).toMatchObject({ key: REMOVED_PORTALS, label: 'Removed portals', open: 2, health: null });
    const none = computePortalTiles([tender('b1', 'busy')], portals, { viewedIds: new Set(), now: NOW });
    expect(none.some(t => t.key === REMOVED_PORTALS)).toBe(false);
    expect(isRemovedPortalTender(tender('x', 'deleted_portal'), new Set(['busy']))).toBe(true);
    expect(isRemovedPortalTender(tender('y', 'busy'), new Set(['busy']))).toBe(false);
  });

  it('always shows tiles with open tenders or that need attention; the rest wait behind Show empty', () => {
    const tiles = computePortalTiles(tenders, portals, { viewedIds: new Set(), now: NOW });
    expect(tiles.filter(isAlwaysShownPortalTile).map(t => t.key)).toEqual([
      'epms_ppra',
      'kppra',
      'quiet',
      'busy',
      REMOVED_PORTALS
    ]);
  });
});

describe('portal activity document counts (DR-2)', () => {
  it('shows notice-only and sign-in tenders as small text, not as failures', () => {
    const facts = portalActivityFacts(
      activity('p', 'healthy', 'x', {
        relevantOpen: 6,
        relevantWithDocuments: 3,
        failedDocuments: 1,
        noticeOnly: 2,
        needsSignIn: 1
      })
    );
    expect(facts).toContain('Relevant open 6 (3 with documents, 1 failed)');
    expect(facts).toContain('2 notice only (portal published no files)');
    expect(facts).toContain('1 need a portal sign-in');
    const quiet = portalActivityFacts(activity('q', 'healthy', 'x', { relevantOpen: 2, relevantWithDocuments: 2 }));
    expect(quiet.join(' ')).not.toContain('notice only');
  });
});
describe('Inbox group-by choice', () => {
  beforeEach(() => localStorage.clear());

  it('defaults to keyword groups and remembers By portal in tt_inbox_group_by', () => {
    expect(readInboxGroupBy()).toBe('track');
    saveInboxGroupBy('portal');
    expect(localStorage.getItem('tt_inbox_group_by')).toBe('portal');
    expect(readInboxGroupBy()).toBe('portal');
  });
});

describe('Portals page helpers', () => {
  it('groups 14 days of scan runs per Pakistan day, coloured by the worst outcome', () => {
    const run = (started_at: string, outcome: 'ok' | 'blocked' | 'empty', listed: number) => ({
      portal_id: 'p',
      started_at,
      finished_at: started_at,
      outcome,
      error_code: null,
      listed_count: listed,
      new_count: 1,
      relevant_count: 1,
      filtered_count: 0,
      pages_read: 2,
      pages_available: 3,
      duration_ms: 1000,
      used_ai_fallback: false
    });
    const days = groupRunsByDay(
      [
        run('2026-12-10T02:00:00.000Z', 'ok', 40),
        run('2026-12-10T05:00:00.000Z', 'blocked', 0),
        run('2026-12-09T05:00:00.000Z', 'empty', 0),
        run('2026-11-01T05:00:00.000Z', 'ok', 5)
      ],
      NOW
    );
    expect(days).toHaveLength(14);
    expect(days.at(-1)).toMatchObject({ day: '2026-12-10', scans: 2, tone: 'danger', newCount: 2, relevant: 2 });
    expect(days.at(-1)?.text).toBe('10 Dec: 2 scans, a scan failed. Listed 0, new 2, relevant 2, pages 2 of 3');
    expect(days.at(-2)).toMatchObject({ day: '2026-12-09', tone: 'warn' });
    expect(days[0]).toMatchObject({ day: '2026-11-27', scans: 0, tone: 'none', text: '27 Nov: no scan' });
  });

  it('parses the quiet warning field: blank is learned, 1..90 whole days, anything else invalid', () => {
    expect(parseQuietAfterDays('')).toBeNull();
    expect(parseQuietAfterDays(' 14 ')).toBe(14);
    expect(parseQuietAfterDays('0')).toBeUndefined();
    expect(parseQuietAfterDays('91')).toBeUndefined();
    expect(parseQuietAfterDays('2.5')).toBeUndefined();
  });

  it('lists the activity facts shown on a portal row', () => {
    const facts = portalActivityFacts(
      activity('p', 'healthy', 'x', {
        listedLastScan: 42,
        newThisWeek: 3,
        relevantOpen: 5,
        relevantWithDocuments: 4,
        failedDocuments: 1,
        pages_scanned: 3,
        pages_available: 5,
        lastNewListingAt: null,
        lastGoodScanAt: null
      })
    );
    expect(facts).toEqual([
      'Listed last scan 42',
      'New this week 3',
      'Relevant open 5 (4 with documents, 1 failed)',
      'No new listing yet',
      'Pages read 3 of 5',
      'No good scan yet'
    ]);
  });

  it('puts only portals needing attention on the Today Portal watch line, blocked first', () => {
    const items = portalWatchItems([
      activity('a', 'healthy', 'Last new listing today'),
      activity('b', 'quiet', 'Quiet for 30 days'),
      activity('c', 'not_checked', 'Not checked yet: run a scan'),
      activity('d', 'blocked', 'Blocked since 3 Dec')
    ]);
    expect(items.map(i => i.portal_id)).toEqual(['d', 'b']);
  });
});
