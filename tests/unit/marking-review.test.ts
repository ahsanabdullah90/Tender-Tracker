import { describe, expect, it } from 'vitest';
import {
  buildDraftText,
  criteriaFingerprint,
  draftLabel,
  draftSignature,
  isMarkedDraft,
  parseMarkingReview,
  summarizeMarking
} from '../../src/server/domain/markingReview.js';

const criteria = [
  { id: 'c1', text: 'Technical approach', max: 40 },
  { id: 'c2', text: 'Key personnel', max: 30 }
];

describe('marking-scheme review (S2) pure parts', () => {
  it('marks only the technical, declarations and custom packs', () => {
    expect(isMarkedDraft({ pack_type: 'pack3_technical' })).toBe(true);
    expect(isMarkedDraft({ pack_type: 'custom_document' })).toBe(true);
    expect(isMarkedDraft({ pack_type: 'financial_framework' })).toBe(false);
    expect(isMarkedDraft({ pack_type: 'pack1_gonogo' })).toBe(false);
  });

  it('keys a review by the draft versions and the criteria, so a change makes it stale', () => {
    const a = [{ pack_type: 'pack3_technical', title: 'Technical', version: 1 }];
    const b = [{ pack_type: 'pack3_technical', title: 'Technical', version: 2 }];
    expect(draftSignature(a)).not.toBe(draftSignature(b));
    expect(draftLabel(b)).toBe('Technical v2');
    expect(criteriaFingerprint(criteria)).toBe(criteriaFingerprint([...criteria].reverse()));
    expect(criteriaFingerprint(criteria)).not.toBe(criteriaFingerprint([{ ...criteria[0], max: 50 }, criteria[1]]));
  });

  it('joins the drafts under their titles and cuts at the limit', () => {
    const small = buildDraftText([
      { title: 'Technical', content_markdown: 'Approach text' },
      { title: 'Empty', content_markdown: '  ' }
    ]);
    expect(small).toEqual({ text: '=== Technical ===\nApproach text', truncated: false });
    const big = buildDraftText([{ title: 'Long', content_markdown: 'x'.repeat(5000) }], 3000);
    expect(big.truncated).toBe(true);
    expect(big.text.length).toBeLessThan(3100);
  });

  it('clamps marks, ignores unknown ids and scores a skipped criterion 0 as not assessed', () => {
    const results = parseMarkingReview(
      {
        scores: [
          { id: 'c1', score: 55, lost: 'No work plan.', add: 'Add a work plan.' },
          { id: 'zzz', score: 10 }
        ]
      },
      criteria
    );
    expect(results[0]).toMatchObject({ requirement_id: 'c1', score: 40, max: 40, lost: 'No work plan.' });
    expect(results[1]).toMatchObject({ requirement_id: 'c2', score: 0, lost: 'Not assessed.' });
    expect(summarizeMarking(results)).toEqual({ total_score: 40, total_max: 70 });
    expect(parseMarkingReview([{ id: 'c2', score: '12.34' }], criteria)[1].score).toBe(12.3);
    expect(parseMarkingReview('nope', criteria).every(r => r.score === 0)).toBe(true);
  });
});
