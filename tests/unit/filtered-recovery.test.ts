import { describe, expect, it } from 'vitest';
import { suggestRecoveryForFilteredListing } from '../../src/server/domain/filteredRecovery.js';
import type { DomainTrack } from '../../src/shared/types.js';

const TRACKS: DomainTrack[] = [
  {
    id: 'trk-edu',
    name: 'Education & LMS',
    positive_keywords: ['education', 'lms', 'teacher training'],
    negative_keywords: ['furniture'],
    is_active: 1
  },
  {
    id: 'trk-solar',
    name: 'Solar & Clean Energy',
    positive_keywords: ['solar', 'photovoltaic'],
    negative_keywords: ['generator'],
    is_active: 1
  }
];

describe('suggestRecoveryForFilteredListing', () => {
  it('extracts meaningful phrases and picks the closest track when no keyword matched', () => {
    const suggestion = suggestRecoveryForFilteredListing(
      {
        id: 'flt-1',
        title: 'Digital Assessment Platform for Secondary Schools in Punjab',
        organization: 'School Education Department',
        description: 'Online student assessment and formative testing.',
        reason: 'no_keyword',
        reason_detail: null,
        had_wanted_word: 0,
        fit_sector: 'Education'
      },
      TRACKS,
      ['catering']
    );

    expect(suggestion.blockedIgnoreWord).toBeNull();
    expect(suggestion.suggestedTrackId).toBe('trk-edu');
    expect(suggestion.candidates.length).toBeGreaterThan(0);
    expect(suggestion.candidates[0]).toEqual({ phrase: 'digital assessment', kind: 'positive' });
    expect(suggestion.candidates.some(c => c.phrase.includes('punjab'))).toBe(false);
  });

  it('identifies the blocking ignore word and suggests always_keep phrases', () => {
    const suggestion = suggestRecoveryForFilteredListing(
      {
        id: 'flt-2',
        title: 'Supply of Smart Classroom Furniture and Interactive LMS Boards',
        organization: 'Higher Education Commission',
        description: null,
        reason: 'ignore_word',
        reason_detail: 'Blocked by ignore word "furniture"',
        had_wanted_word: 1,
        fit_sector: 'Education'
      },
      TRACKS,
      ['catering']
    );

    expect(suggestion.blockedIgnoreWord).toBe('furniture');
    expect(suggestion.suggestedTrackId).toBe('trk-edu');
    expect(suggestion.candidates.length).toBeGreaterThan(0);
    expect(suggestion.candidates.every(c => c.kind === 'always_keep')).toBe(true);
    expect(suggestion.candidates.some(c => c.phrase === 'furniture')).toBe(false);
    expect(suggestion.note).toContain('furniture');
  });

  it('returns no keyword candidates for M&R or under-value exclusions', () => {
    const mr = suggestRecoveryForFilteredListing(
      {
        id: 'flt-3',
        title: 'Annual Repair and Maintenance of School Building',
        organization: 'C&W',
        description: null,
        reason: 'repair_maintenance',
        reason_detail: null,
        had_wanted_word: 0,
        fit_sector: null
      },
      TRACKS,
      []
    );
    expect(mr.candidates).toEqual([]);
    expect(mr.suggestedTrackId).toBeNull();
    expect(mr.note).toContain('M&R');
  });
});
