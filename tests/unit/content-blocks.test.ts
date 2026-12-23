import { describe, expect, it } from 'vitest';
import { findReusedBlocks, guessSectionType, selectBlocksForDraft } from '../../src/server/domain/contentBlocks.js';
import { buildApprovedBlocksPrompt, splitReusedMarker } from '../../src/server/services/proposal/approvedBlocks.js';
import type { ContentBlock, ContentBlockSectionType } from '../../src/shared/contentBlocks.js';

const stamp = '2026-01-01 00:00:00'; // explicit-now: fixed record timestamp, not a clock

function block(over: Partial<ContentBlock> & { id: string }): ContentBlock {
  return {
    company_id: null,
    title: over.id,
    body: `Body of ${over.id}. `.repeat(6),
    section_type: 'methodology' as ContentBlockSectionType,
    sector: null,
    buyer: null,
    approved_by: 'Ahsan',
    approved_at: stamp,
    last_used_at: null,
    use_count: 0,
    source_draft_id: null,
    created_at: stamp,
    updated_at: stamp,
    ...over
  };
}

const tender = {
  title: 'Learning management system for teachers',
  organization: 'Higher Education Department Khyber Pakhtunkhwa',
  domain_tracks: ['Education']
};

describe('approved text library selection (S4)', () => {
  it('offers only approved blocks, in the sections that belong in that document', () => {
    const blocks = [
      block({ id: 'ok-method' }),
      block({ id: 'unapproved', approved_at: null, approved_by: null }),
      block({ id: 'decl', section_type: 'declaration' })
    ];
    expect(selectBlocksForDraft(blocks, tender, 'pack3_technical').map(b => b.id)).toEqual(['ok-method']);
    expect(selectBlocksForDraft(blocks, tender, 'pack4_declarations').map(b => b.id)).toEqual(['decl']);
    expect(selectBlocksForDraft(blocks, tender, 'custom_document').map(b => b.id)).toEqual(['decl', 'ok-method']);
  });

  it('reuses nothing for document types that are not narrative text', () => {
    const blocks = [block({ id: 'a' })];
    expect(selectBlocksForDraft(blocks, tender, 'pack2_queries')).toEqual([]);
    expect(selectBlocksForDraft(blocks, tender, 'financial_framework')).toEqual([]);
  });

  it('never offers text written for another buyer, and ranks buyer and sector matches first', () => {
    const blocks = [
      block({ id: 'generic', title: 'generic' }),
      block({ id: 'other-buyer', buyer: 'Punjab Skills Development Fund' }),
      block({ id: 'same-sector', sector: 'Education' }),
      block({ id: 'same-buyer', buyer: 'Higher Education Department' }),
      block({ id: 'wrong-sector', sector: 'Solar energy' })
    ];
    const ids = selectBlocksForDraft(blocks, tender, 'pack3_technical').map(b => b.id);
    expect(ids).not.toContain('other-buyer');
    expect(ids.slice(0, 2)).toEqual(['same-buyer', 'same-sector']);
    expect(ids.indexOf('wrong-sector')).toBeGreaterThan(ids.indexOf('generic'));
  });

  it('keeps within the block count and the size budget', () => {
    const blocks = Array.from({ length: 9 }, (_, i) => block({ id: `b${i}`, body: 'x'.repeat(1900) }));
    expect(selectBlocksForDraft(blocks, tender, 'pack3_technical')).toHaveLength(4); // 4 x 1,900 fits 8,000
    expect(selectBlocksForDraft(blocks, tender, 'pack3_technical', { limit: 2 })).toHaveLength(2);
  });

  it('prefers the block used longest ago when matches tie', () => {
    const blocks = [
      block({ id: 'recent', last_used_at: '2026-02-01 00:00:00' }),
      block({ id: 'never' }),
      block({ id: 'old', last_used_at: '2025-01-01 00:00:00' })
    ];
    expect(selectBlocksForDraft(blocks, tender, 'pack3_technical').map(b => b.id)).toEqual(['never', 'old', 'recent']);
  });

  it('guesses a section type from a heading', () => {
    expect(guessSectionType('2. Technical Approach & Methodology')).toBe('methodology');
    expect(guessSectionType('Firm background')).toBe('firm_background');
    expect(guessSectionType('Health, Safety and Environment plan')).toBe('hse');
    expect(guessSectionType('Anything else')).toBe('other');
  });
});

describe('reused blocks in the draft (S4)', () => {
  const offered = [
    block({
      id: 'b1',
      title: 'Our methodology',
      body: 'We deliver every assignment through five phases, each ending in a review.'
    }),
    block({
      id: 'b2',
      title: 'Quality plan',
      body: 'Quality assurance is led by a named partner who signs every deliverable.'
    })
  ];

  it('numbers the blocks and asks for the closing REUSED_BLOCKS line', () => {
    const prompt = buildApprovedBlocksPrompt(offered);
    expect(prompt).toContain('[B1] Our methodology (Methodology)');
    expect(prompt).toContain('[B2] Quality plan');
    expect(prompt).toContain('REUSED_BLOCKS:');
    expect(buildApprovedBlocksPrompt([])).toBe('');
  });

  it('strips the closing line and reads the numbers it names', () => {
    const split = splitReusedMarker('# Technical proposal\n\nText.\n\nREUSED_BLOCKS: B2, b1\n');
    expect(split.markdown).toBe('# Technical proposal\n\nText.');
    expect(split.declared).toEqual([2, 1]);
    expect(splitReusedMarker('REUSED_BLOCKS: none').declared).toEqual([]);
    expect(splitReusedMarker('No marker here.')).toEqual({ markdown: 'No marker here.', declared: [] });
  });

  it('counts a block as reused when named or when its opening text appears', () => {
    const draft = 'Intro. We deliver every assignment through five phases, each ending in a review. More text.';
    expect(findReusedBlocks(offered, draft).map(b => b.id)).toEqual(['b1']);
    expect(findReusedBlocks(offered, 'Nothing copied.', [2]).map(b => b.id)).toEqual(['b2']);
    expect(findReusedBlocks(offered, 'Nothing copied.')).toEqual([]);
  });
});
