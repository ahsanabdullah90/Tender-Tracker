import { describe, expect, it } from 'vitest';
import {
  describeLayoutDrops,
  judgeLayout,
  measureCoverage,
  type CoverageRun,
  type ListingCoverage
} from '../../src/server/domain/layoutDrift.js';
import { derivePortalHealth, needsAttention, type PortalActivityInput } from '../../src/shared/portalHealth.js';

function run(over: Partial<CoverageRun> = {}): CoverageRun {
  return { outcome: 'ok', usedAiFallback: false, listed: 20, withDate: 19, withRef: 18, withDoc: 20, ...over };
}
const history = (n: number, over: Partial<CoverageRun> = {}) => Array.from({ length: n }, () => run(over));
const scan = (over: Partial<ListingCoverage> = {}): ListingCoverage => ({
  listed: 20,
  withDate: 19,
  withRef: 18,
  withDoc: 20,
  ...over
});

describe('measureCoverage', () => {
  it('counts listings with a closing date, a reference and a document link', () => {
    const c = measureCoverage([
      { closingDate: '2026-01-30', referenceNo: 'REF-1', attachmentUrls: ['https://example.org/a.pdf'] },
      { closingDate: null, referenceNo: '  ', attachmentUrls: [] },
      { closingDate: '2026-01-31' }
    ]);
    expect(c).toEqual({ listed: 3, withDate: 2, withRef: 1, withDoc: 1 });
  });
});

describe('judgeLayout (the drift alarm rules)', () => {
  it('stays quiet while the shares match the baseline', () => {
    expect(judgeLayout(scan({ withDate: 17 }), history(6))).toMatchObject({ drifted: false, skipped: null });
  });

  it('fires when a field the portal usually fills loses more than 30 points', () => {
    const v = judgeLayout(scan({ withDate: 2 }), history(6));
    expect(v.drifted).toBe(true);
    expect(v.drops.map(d => d.field)).toEqual(['closing_date']);
    expect(describeLayoutDrops(v.drops)).toBe('closing date 95% → 10%');
  });

  it('does not fire on a drop of exactly 30 points or less', () => {
    // baseline 95%, now 65% = 30 points: not more than 30
    expect(judgeLayout(scan({ withDate: 13 }), history(6)).drifted).toBe(false);
    expect(judgeLayout(scan({ withDate: 12 }), history(6)).drifted).toBe(true);
  });

  it('ignores a field the portal rarely filled in the first place', () => {
    const sparse = history(6, { withRef: 3 });
    expect(judgeLayout(scan({ withRef: 0 }), sparse).drifted).toBe(false);
  });

  it('needs enough history and enough listings before it judges', () => {
    expect(judgeLayout(scan({ withDate: 0 }), history(2))).toMatchObject({ drifted: false, skipped: 'short_history' });
    expect(judgeLayout(scan({ listed: 3, withDate: 0 }), history(6))).toMatchObject({
      drifted: false,
      skipped: 'few_listings'
    });
  });

  it('builds the baseline from clean scans only', () => {
    const noisy = [
      ...history(2, { outcome: 'empty' }),
      ...history(2, { usedAiFallback: true }),
      ...history(2, { listed: 2 })
    ];
    expect(judgeLayout(scan({ withDate: 0 }), noisy).skipped).toBe('short_history');
  });
});

describe('Layout changed? health state', () => {
  const base: PortalActivityInput = {
    portal_id: 'pseb',
    category: 'Tech & Skills',
    status: 'online',
    last_scan_at: '2026-12-11T05:00:00Z',
    last_success_at: '2026-12-11T05:00:00Z',
    consecutive_zero_yields: 0,
    pages_scanned: 1,
    pages_available: 1,
    quiet_after_days: null,
    activeDays: [],
    lastNewListingAt: '2026-12-10T08:00:00Z',
    recentRelevantOpen: 0,
    recentMissingDocuments: 0
  };
  const NOW = Date.parse('2026-12-11T06:00:00Z');

  it('shows the alarm, asks for attention, and ranks below Blocked and Page empty', () => {
    const flagged = { ...base, layout_changed_at: '2026-12-11T04:00:00Z', layout_note: 'closing date 95% → 10%' };
    const v = derivePortalHealth(flagged, NOW);
    expect(v).toMatchObject({ state: 'layout_changed', tone: 'warn', label: 'Layout changed?' });
    expect(v.line).toContain('closing date 95% → 10%');
    expect(needsAttention(v.state)).toBe(true);
    expect(derivePortalHealth({ ...flagged, status: 'error' }, NOW).state).toBe('blocked');
    expect(derivePortalHealth({ ...flagged, consecutive_zero_yields: 3 }, NOW).state).toBe('page_empty');
  });
});
