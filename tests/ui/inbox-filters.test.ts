import { describe, it, expect } from 'vitest';
import type { Tender } from '../../src/shared/types.js';
import {
  buildInboxCsvExportUrl,
  closesWithinSoonWindow,
  computePortalSummary,
  filterInboxTenders,
  isClosedUntracked,
  orderForTriage,
  sortInboxTenders
} from '../../src/client/components/inbox/inboxFilters.js';

const NOW = Date.parse('2026-12-01T06:00:00Z');
const hours = (h: number) => new Date(NOW + h * 3_600_000).toISOString();

function tender(over: Partial<Tender>): Tender {
  return {
    id: 'x',
    canonical_id: 'x',
    reference_no: null,
    title: 'T',
    organization: 'O',
    portal_id: 'p1',
    portal_name: 'Portal 1',
    direct_url: 'https://example.org',
    secondary_sources: [],
    domain_tracks: [],
    matched_keywords: [],
    match_score: 50,
    publish_date: hours(-24),
    closing_date: hours(72),
    closing_date_formatted: '',
    estimated_value: null,
    location: null,
    description: '',
    cached_dossiers: [],
    has_corrigendum: 0,
    pipeline_status: 'New Opportunity',
    status_notes: '',
    is_bookmarked: 0,
    viewed: 0,
    created_at: hours(-24),
    updated_at: hours(-24),
    ...over
  } as Tender;
}

describe('inboxFilters (pure Inbox list logic)', () => {
  it('treats past-deadline and 90-day-old undated tenders as closed, except protected ones', () => {
    expect(isClosedUntracked(tender({ closing_date: hours(-1) }), NOW)).toBe(true);
    expect(isClosedUntracked(tender({ closing_date: null, publish_date: hours(-24 * 91) }), NOW)).toBe(true);
    expect(isClosedUntracked(tender({ closing_date: hours(-1), is_bookmarked: 1 }), NOW)).toBe(false);
    expect(isClosedUntracked(tender({ closing_date: hours(-1), needs_review: 1 }), NOW)).toBe(false);
    expect(isClosedUntracked(tender({ closing_date: hours(-1), pipeline_status: 'Watching' }), NOW)).toBe(false);
    expect(isClosedUntracked(tender({}), NOW)).toBe(false);
  });

  it('detects the 72-hour closing-soon window', () => {
    expect(closesWithinSoonWindow(tender({ closing_date: hours(10) }), NOW)).toBe(true);
    expect(closesWithinSoonWindow(tender({ closing_date: hours(73) }), NOW)).toBe(false);
    expect(closesWithinSoonWindow(tender({ closing_date: hours(-1) }), NOW)).toBe(false);
    expect(closesWithinSoonWindow(tender({ closing_date: null }), NOW)).toBe(false);
  });

  it('summarises portals by unread then total, skipping closed tenders unless shown', () => {
    const list = [
      tender({ id: 'a', portal_id: 'p1' }),
      tender({ id: 'b', portal_id: 'p2', viewed: 0 }),
      tender({ id: 'c', portal_id: 'p2' }),
      tender({ id: 'd', portal_id: 'p1', closing_date: hours(-5) })
    ];
    const names = new Map([['p2', 'Second']]);
    const summary = computePortalSummary(list, {
      showClosed: false,
      viewedIds: new Set(['a']),
      portalNameById: names,
      now: NOW
    });
    expect(summary.map(s => [s.portal_id, s.portal_name, s.total_count, s.unread_count])).toEqual([
      ['p2', 'Second', 2, 2],
      ['p1', 'Portal 1', 1, 0]
    ]);
    const withClosed = computePortalSummary(list, {
      showClosed: true,
      viewedIds: new Set(),
      portalNameById: names,
      now: NOW
    });
    expect(withClosed.find(s => s.portal_id === 'p1')?.total_count).toBe(2);
  });

  it('applies unread, urgent, watching, portal and runway filters', () => {
    const list = [
      tender({ id: 'urgent', closing_date: hours(5) }),
      tender({ id: 'later', closing_date: hours(100), portal_id: 'p2' }),
      tender({ id: 'watch', pipeline_status: 'Watching' })
    ];
    const base = {
      unreadOnly: false,
      closingSoonOnly: false,
      watchingOnly: false,
      selectedPortalId: 'All',
      selectedRunwayDate: null,
      viewedIds: new Set<string>(),
      now: NOW
    };
    expect(filterInboxTenders(list, base).map(t => t.id)).toEqual(['urgent', 'later']);
    expect(filterInboxTenders(list, { ...base, watchingOnly: true }).map(t => t.id)).toEqual(['watch']);
    expect(filterInboxTenders(list, { ...base, closingSoonOnly: true }).map(t => t.id)).toEqual(['urgent']);
    expect(filterInboxTenders(list, { ...base, selectedPortalId: 'p2' }).map(t => t.id)).toEqual(['later']);
    expect(
      filterInboxTenders(list, { ...base, unreadOnly: true, viewedIds: new Set(['urgent']) }).map(t => t.id)
    ).toEqual(['later']);
    expect(filterInboxTenders(list, { ...base, selectedRunwayDate: '1999-01-01' })).toEqual([]);
  });

  it('sorts by urgency (open soonest, closed after, undated last), score and newest', () => {
    const list = [
      tender({ id: 'undated', closing_date: null, match_score: 90, publish_date: hours(-1) }),
      tender({ id: 'closed', closing_date: hours(-10), match_score: 10, publish_date: hours(-50) }),
      tender({ id: 'soon', closing_date: hours(3), match_score: 40, publish_date: hours(-30) }),
      tender({ id: 'later', closing_date: hours(30), match_score: 70, publish_date: hours(-5) })
    ];
    expect(sortInboxTenders(list, 'urgency', NOW).map(t => t.id)).toEqual(['soon', 'later', 'closed', 'undated']);
    expect(sortInboxTenders(list, 'score', NOW).map(t => t.id)).toEqual(['undated', 'later', 'soon', 'closed']);
    expect(sortInboxTenders(list, 'newest', NOW).map(t => t.id)).toEqual(['undated', 'later', 'soon', 'closed']);
  });

  it('puts flagged tenders first and marks the first undated row under urgency sort', () => {
    const sorted = [
      tender({ id: 'a', closing_date: hours(5) }),
      tender({ id: 'b', closing_date: null }),
      tender({ id: 'c', closing_date: hours(9), needs_review: 1 })
    ];
    const { ordered, firstNoDeadlineId } = orderForTriage(sorted, 'urgency');
    expect(ordered.map(t => t.id)).toEqual(['c', 'a', 'b']);
    expect(firstNoDeadlineId).toBe('b');
    expect(orderForTriage(sorted, 'score').firstNoDeadlineId).toBeUndefined();
  });

  it('builds the CSV export URL from active filters only', () => {
    const url = buildInboxCsvExportUrl({
      selectedTrack: 'Solar',
      selectedPortalId: 'All',
      searchQuery: '  pump ',
      bookmarkedOnly: true,
      corrigendumOnly: false,
      unreadOnly: false,
      watchingOnly: true
    });
    expect(url).toBe('/api/export/csv?scope=inbox&track=Solar&search=pump&bookmarkedOnly=true&watchingOnly=true');
  });
});
