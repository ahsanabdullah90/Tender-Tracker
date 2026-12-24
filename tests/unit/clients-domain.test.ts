import { describe, expect, it } from 'vitest';
import { clampQuietDays, clientCoverage, isClientQuiet, normalizeAgencyName } from '../../src/server/domain/clients.js';

const NOW = Date.parse('2026-12-24T06:00:00Z');
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString();

describe('client list rules', () => {
  it('treats spellings of one agency as one client', () => {
    expect(normalizeAgencyName('The Higher Education Commission (HEC)')).toBe(
      normalizeAgencyName('Higher Education Commission')
    );
    expect(normalizeAgencyName('Water & Power')).toBe(normalizeAgencyName('water and power'));
    expect(normalizeAgencyName('  ')).toBe('');
  });

  it('is covered with a confirmed source or newspaper only, suggested with pre-filled sources, else missing', () => {
    expect(clientCoverage({ newspaperOnly: true, confirmedSources: 0, suggestedSources: 0 })).toBe('covered');
    expect(clientCoverage({ newspaperOnly: false, confirmedSources: 1, suggestedSources: 0 })).toBe('covered');
    expect(clientCoverage({ newspaperOnly: false, confirmedSources: 0, suggestedSources: 2 })).toBe('suggested');
    expect(clientCoverage({ newspaperOnly: false, confirmedSources: 0, suggestedSources: 0 })).toBe('missing');
  });

  it('is quiet only with a confirmed source and a last listing older than the setting', () => {
    const base = { newspaperOnly: false, confirmedSources: 1, lastSeenAt: daysAgo(61) };
    expect(isClientQuiet(base, 60, NOW)).toBe(true);
    expect(isClientQuiet({ ...base, lastSeenAt: daysAgo(59) }, 60, NOW)).toBe(false);
    expect(isClientQuiet({ ...base, newspaperOnly: true }, 60, NOW)).toBe(false);
    expect(isClientQuiet({ ...base, confirmedSources: 0 }, 60, NOW)).toBe(false);
    expect(isClientQuiet({ ...base, lastSeenAt: null }, 60, NOW)).toBe(false);
    // No listing at all: the days count from when the source was confirmed.
    expect(isClientQuiet({ ...base, lastSeenAt: null, confirmedAt: daysAgo(61) }, 60, NOW)).toBe(true);
    expect(isClientQuiet({ ...base, lastSeenAt: null, confirmedAt: daysAgo(5) }, 60, NOW)).toBe(false);
    expect(isClientQuiet({ ...base, lastSeenAt: '2026-10-01 04:00:00' }, 60, NOW)).toBe(true); // SQLite time format
  });

  it('keeps the quiet-days setting between 7 and 365 and falls back to 60', () => {
    expect(clampQuietDays(1)).toBe(7);
    expect(clampQuietDays('1000')).toBe(365);
    expect(clampQuietDays('abc')).toBe(60);
    expect(clampQuietDays(90)).toBe(90);
  });
});
