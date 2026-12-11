import { describe, expect, it } from 'vitest';
import {
  buildDeadlineChange,
  parseEarlierDeadlineReason,
  sameDeadlineDay
} from '../../src/server/domain/alertChanges.js';

describe('alert change helpers', () => {
  it('reads both dates from a "deadline moved earlier" review reason', () => {
    expect(
      parseEarlierDeadlineReason('deadline_moved_earlier: 20 Dec 2026, 11:00 AM PKT → 15 Dec 2026, 11:00 AM PKT')
    ).toEqual({ oldFormatted: '20 Dec 2026, 11:00 AM PKT', newFormatted: '15 Dec 2026, 11:00 AM PKT' });
    expect(parseEarlierDeadlineReason('corrigendum_cancelled: x')).toBeNull();
    expect(parseEarlierDeadlineReason(null)).toBeNull();
  });

  it('builds a deadline change with ISO dates read from the shown text', () => {
    const change = buildDeadlineChange('20 Dec 2026, 11:00 AM PKT', '27 Dec 2026, 11:00 AM PKT');
    expect(change).toEqual(
      expect.objectContaining({
        field: 'closing_date',
        old_iso: '2026-12-20T06:00:00.000Z',
        new_iso: '2026-12-27T06:00:00.000Z'
      })
    );
  });

  it('compares deadlines by Pakistan calendar day', () => {
    expect(sameDeadlineDay('2026-12-20T06:00:00.000Z', '2026-12-20T09:00:00.000Z')).toBe(true);
    expect(sameDeadlineDay('2026-12-20T06:00:00.000Z', '2026-12-21T06:00:00.000Z')).toBe(false);
    expect(sameDeadlineDay(null, '2026-12-21T06:00:00.000Z')).toBe(false);
  });
});
