import { describe, expect, it } from 'vitest';
import type { DomainTrack, Tender } from '../../src/shared/types.js';
import {
  DEFAULT_PRIORITY_WEIGHTS,
  priorityReasons,
  priorityScore,
  timeFit
} from '../../src/client/components/inbox/priority.js';
import {
  OTHER_CATEGORY,
  categoryBubbleLabel,
  computeCategorySummary,
  passSeenTargets,
  pickTopPicks
} from '../../src/client/components/inbox/inboxDashboardModel.js';
import { sortInboxTenders } from '../../src/client/components/inbox/inboxFilters.js';

const NOW = Date.parse('2026-12-06T09:00:00Z');
const inDays = (d: number) => new Date(NOW + d * 86_400_000).toISOString();

function tender(id: string, extra: Partial<Tender> = {}): Tender {
  return {
    id,
    canonical_id: id,
    portal_id: 'ppra',
    portal_name: 'PPRA',
    reference_no: null,
    title: `Tender ${id}`,
    organization: 'Works Department',
    description: '',
    estimated_value: null,
    location: null,
    publish_date: inDays(-2),
    closing_date: inDays(10),
    closing_date_formatted: '',
    direct_url: 'https://example.com',
    secondary_sources: [],
    domain_tracks: ['Solar'],
    matched_keywords: [],
    match_score: 80,
    cached_dossiers: [],
    has_corrigendum: 0,
    pipeline_status: 'New Opportunity',
    status_notes: '',
    is_bookmarked: 0,
    viewed: 0,
    created_at: inDays(-2),
    updated_at: inDays(-2),
    ...extra
  } as Tender;
}

const track = (name: string): DomainTrack => ({
  id: name,
  name,
  positive_keywords: [],
  negative_keywords: [],
  is_active: 1
});

describe('priorityScore', () => {
  it('scores the 5-21 day window highest, penalises the last two days and zeroes closed tenders', () => {
    const at = (days: number) => priorityScore(tender('x', { closing_date: inDays(days) }), NOW);
    expect(at(10)).toBe(Math.round(0.6 * 80 + 0.4 * 100));
    expect(at(10)).toBe(at(20));
    expect(at(1)).toBeLessThan(at(4));
    expect(at(4)).toBeLessThan(at(10));
    expect(at(60)).toBeLessThan(at(10));
    expect(at(1)).toBeLessThan(at(60));
    expect(at(-1)).toBe(0);
  });

  it('gives undated tenders a neutral time value and adds small bonuses', () => {
    const undated = priorityScore(tender('u', { closing_date: null }), NOW);
    expect(undated).toBe(Math.round(0.6 * 80 + 0.4 * 50));
    const plain = priorityScore(tender('p'), NOW);
    expect(priorityScore(tender('b', { is_bookmarked: 1 }), NOW)).toBe(plain + 5);
    expect(priorityScore(tender('c', { has_corrigendum: 1 }), NOW)).toBe(plain + 3);
    expect(priorityScore(tender('max', { match_score: 100, is_bookmarked: 1 }), NOW)).toBe(100);
  });

  it('takes custom weights without changing callers', () => {
    const matchOnly = { ...DEFAULT_PRIORITY_WEIGHTS, match: 1, time: 0 };
    expect(priorityScore(tender('w', { match_score: 42 }), NOW, matchOnly)).toBe(42);
    expect(timeFit(null, { ...DEFAULT_PRIORITY_WEIGHTS, undatedTime: 0.2 })).toBe(0.2);
  });

  it('blends fit_score with match_score when both exist, and uses fit_score alone for rescued or 0%-keyword tenders', () => {
    expect(priorityScore(tender('both', { fit_score: 80, match_score: 40 }), NOW)).toBe(
      Math.round(0.6 * (0.65 * 80 + 0.35 * 40) + 0.4 * 100)
    );
    expect(priorityScore(tender('rescued', { fit_score: 80, fit_rescued: 1, match_score: 40 }), NOW)).toBe(
      Math.round(0.6 * 80 + 0.4 * 100)
    );
    expect(priorityScore(tender('zero-kw', { fit_score: 80, match_score: 0 }), NOW)).toBe(
      Math.round(0.6 * 80 + 0.4 * 100)
    );
    expect(priorityScore(tender('no-fit', { fit_score: null, match_score: 40 }), NOW)).toBe(
      Math.round(0.6 * 40 + 0.4 * 100)
    );
  });

  it('explains the score in short chips', () => {
    expect(priorityReasons(tender('r', { match_score: 92, closing_date: inDays(6.5) }), NOW)).toEqual([
      '92% match',
      'Closes in 6 days',
      'Solar'
    ]);
    expect(
      priorityReasons(tender('fit', { fit_score: 84.6, match_score: 60, closing_date: inDays(6.5) }), NOW)
    ).toEqual(['AI fit 85', 'Closes in 6 days', 'Solar']);
    expect(
      priorityReasons(
        tender('rescued', { fit_score: 75, fit_rescued: 1, match_score: 0, closing_date: inDays(6.5) }),
        NOW
      )
    ).toEqual(['AI fit 75', 'AI rescue', 'Closes in 6 days', 'Solar']);
    expect(priorityReasons(tender('t', { closing_date: inDays(1.5), has_corrigendum: 1 }), NOW)).toContain(
      'Closes tomorrow'
    );
    expect(priorityReasons(tender('n', { closing_date: null, match_score: 0 }), NOW)).toEqual(['No deadline', 'Solar']);
  });

  it('sorts the Inbox list by priority', () => {
    const list = [
      tender('late', { closing_date: inDays(1) }),
      tender('good', { closing_date: inDays(9) }),
      tender('far', { closing_date: inDays(80) })
    ];
    expect(sortInboxTenders(list, 'priority', NOW).map(t => t.id)).toEqual(['good', 'far', 'late']);
  });
});

describe('category summary and top picks', () => {
  const tracks = [track('Solar'), track('Civil Works'), track('IT')];
  const tenders = [
    tender('a', { domain_tracks: ['Solar', 'Civil Works'], closing_date: inDays(3) }),
    tender('b', { domain_tracks: ['Solar'], viewed: 1 }),
    tender('c', { domain_tracks: [] }),
    tender('d', { domain_tracks: ['Retired group'] }),
    tender('closed', { domain_tracks: ['Solar'], closing_date: inDays(-1) })
  ];

  it('counts open, unread and closing-this-week per group, a tender in each of its groups', () => {
    const summary = computeCategorySummary(tenders, tracks, { viewedIds: new Set(), now: NOW });
    const by = Object.fromEntries(summary.map(s => [s.key, s]));
    expect(summary.map(s => s.key)).toEqual(['Solar', 'Civil Works', 'IT', OTHER_CATEGORY]);
    expect(by.Solar).toMatchObject({ open: 2, unread: 1, closingSoon: 1 });
    expect(by['Civil Works']).toMatchObject({ open: 1, unread: 1, closingSoon: 1 });
    expect(by.IT).toMatchObject({ open: 0, unread: 0, closingSoon: 0 });
    // No group, or only groups that no longer exist, go to Other.
    expect(by[OTHER_CATEGORY]).toMatchObject({ open: 2, unread: 2, label: 'Other' });
  });

  it('clears unread in every group once the tender is read', () => {
    const summary = computeCategorySummary(tenders, tracks, { viewedIds: new Set(['a']), now: NOW });
    expect(summary.find(s => s.key === 'Solar')?.unread).toBe(0);
    expect(summary.find(s => s.key === 'Civil Works')?.unread).toBe(0);
  });

  it('labels the bubbles for screen readers', () => {
    expect(categoryBubbleLabel({ unread: 12, closingSoon: 3, open: 20 })).toBe(
      '12 unread, 3 closing within 7 days, 20 open'
    );
  });

  it('picks unread, open New Opportunity tenders by priority, at most the limit', () => {
    const many = [
      ...tenders,
      tender('watch', { pipeline_status: 'Watching', match_score: 100 }),
      tender('top', { match_score: 100 })
    ];
    const picks = pickTopPicks(many, { viewedIds: new Set(['c']), now: NOW, limit: 3 }).map(p => p.tender.id);
    expect(picks[0]).toBe('top');
    expect(picks).toHaveLength(3);
    expect(picks).not.toContain('b');
    expect(picks).not.toContain('c');
    expect(picks).not.toContain('closed');
    expect(picks).not.toContain('watch');
  });

  it('passes only read, unbookmarked New Opportunity tenders', () => {
    const list = [
      tender('read', { viewed: 1 }),
      tender('session-read'),
      tender('unread'),
      tender('kept', { viewed: 1, is_bookmarked: 1 }),
      tender('watching', { viewed: 1, pipeline_status: 'Watching' })
    ];
    expect(passSeenTargets(list, new Set(['session-read'])).map(t => t.id)).toEqual(['read', 'session-read']);
  });
});
