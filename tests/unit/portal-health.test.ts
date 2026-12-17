import { describe, expect, it } from 'vitest';
import {
  derivePortalHealth,
  needsAttention,
  quietThreshold,
  type PortalActivityInput
} from '../../src/shared/portalHealth.js';

const NOW = Date.parse('2026-12-11T06:00:00Z');

function input(over: Partial<PortalActivityInput> = {}): PortalActivityInput {
  return {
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
    recentMissingDocuments: 0,
    ...over
  };
}

/** Every day from start for `count` days, stepping `step` days. */
function days(start: string, count: number, step = 1): string[] {
  return Array.from({ length: count }, (_, i) =>
    new Date(Date.parse(start) + i * step * 86_400_000).toISOString().slice(0, 10)
  );
}

describe('portal health state (derivePortalHealth)', () => {
  it('reports Not checked yet for a portal never scanned, and does not ask for attention', () => {
    const v = derivePortalHealth(input({ last_scan_at: null, last_success_at: null }), NOW);
    expect(v.state).toBe('not_checked');
    expect(v.tone).toBe('muted');
    expect(needsAttention(v.state)).toBe(false);
  });

  it('reports Blocked since the last good scan for an error, firewall or login wall', () => {
    const v = derivePortalHealth(input({ status: 'error', last_success_at: '2026-12-03T04:00:00Z' }), NOW);
    expect(v).toMatchObject({ state: 'blocked', tone: 'danger', line: 'Blocked since 3 Dec' });
    expect(derivePortalHealth(input({ status: 'hitl_required', last_success_at: null }), NOW).line).toBe(
      'Blocked: no scan has worked yet'
    );
  });

  it('reports Page empty after 3 empty scans in a row', () => {
    expect(derivePortalHealth(input({ consecutive_zero_yields: 3 }), NOW).state).toBe('page_empty');
  });

  it('reports Incomplete scan only for PPRA boards that read fewer pages than hold open tenders', () => {
    const kp = derivePortalHealth(
      input({ portal_id: 'kppra', category: 'Regulatory', pages_scanned: 4, pages_available: 6 }),
      NOW
    );
    expect(kp).toMatchObject({ state: 'incomplete', line: 'Read 4 of 6 pages of open tenders' });
    expect(derivePortalHealth(input({ pages_scanned: 1, pages_available: 9 }), NOW).state).toBe('healthy');
  });

  it('reports Documents failing for World Bank when 2 or more recent relevant tenders have no files', () => {
    const wb = derivePortalHealth(
      input({ portal_id: 'worldbank', category: 'Multilateral', recentRelevantOpen: 5, recentMissingDocuments: 3 }),
      NOW
    );
    expect(wb).toMatchObject({ state: 'documents_failing', line: '3 of 5 missing documents' });
  });

  it('keeps BPPRA healthy when Portal notice is cached (0 missing) and still alerts when real fetches fail', () => {
    const healthyBppra = derivePortalHealth(
      input({ portal_id: 'bppra', category: 'Regulatory', recentRelevantOpen: 4, recentMissingDocuments: 0 }),
      NOW
    );
    expect(healthyBppra.state).toBe('healthy');

    const failingBppra = derivePortalHealth(
      input({ portal_id: 'bppra', category: 'Regulatory', recentRelevantOpen: 4, recentMissingDocuments: 2 }),
      NOW
    );
    expect(failingBppra).toMatchObject({ state: 'documents_failing', line: '2 of 4 missing documents' });
  });

  it('reports the Ministry of Federal Education Quiet since 11 Nov (default 21 days for Federal)', () => {
    const mofept = derivePortalHealth(
      input({
        portal_id: 'mofept',
        category: 'Federal/Regional',
        activeDays: ['2026-11-04', '2026-11-11'],
        lastNewListingAt: '2026-11-11T07:00:00Z'
      }),
      NOW
    );
    expect(mofept).toMatchObject({ state: 'quiet', line: 'Quiet for 30 days', quietAfterDays: 21 });
    expect(needsAttention(mofept.state)).toBe(true);
  });

  it('learns the usual gap: daily PPRA boards go Quiet after 3 days and say how often they usually post', () => {
    const daily = input({
      portal_id: 'sppra',
      category: 'Regulatory',
      activeDays: days('2026-11-20', 15),
      lastNewListingAt: '2026-12-04T10:00:00Z'
    });
    expect(derivePortalHealth(daily, NOW)).toMatchObject({ state: 'quiet', line: 'Quiet for 7 days (usually 1)' });
    expect(derivePortalHealth({ ...daily, lastNewListingAt: '2026-12-09T10:00:00Z' }, NOW)).toMatchObject({
      state: 'healthy',
      line: 'Last new listing 2 days ago'
    });
  });

  it('keeps the worst state: Blocked beats Documents failing and Quiet', () => {
    const v = derivePortalHealth(
      input({ status: 'error', recentMissingDocuments: 4, lastNewListingAt: '2026-10-01T00:00:00Z' }),
      NOW
    );
    expect(v.state).toBe('blocked');
  });
});

describe('quiet threshold', () => {
  it('uses category defaults until 5 active days, then 3x the median gap clamped to 3..30', () => {
    expect(quietThreshold(['2026-12-01'], 'Regulatory').days).toBe(3);
    expect(quietThreshold([], 'Multilateral').days).toBe(14);
    expect(quietThreshold([], 'Tech & Skills').days).toBe(21);
    expect(quietThreshold(days('2026-10-01', 6, 4), 'Regulatory')).toEqual({ days: 12, usualGapDays: 4 });
    expect(quietThreshold(days('2026-01-01', 6, 20), 'Regulatory').days).toBe(30);
    expect(quietThreshold(days('2026-11-01', 10), 'Multilateral').days).toBe(3);
  });

  it("honours the operator's override", () => {
    expect(quietThreshold(days('2026-11-01', 10), 'Regulatory', 9).days).toBe(9);
  });
});
