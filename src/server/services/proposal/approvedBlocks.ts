import type { ContentBlock } from '../../../shared/contentBlocks.js';
import { CONTENT_BLOCK_SECTION_LABELS } from '../../../shared/contentBlocks.js';
import type { Tender } from '../../../shared/types.js';
import { BLOCK_PROMPT_CHARS, selectBlocksForDraft } from '../../domain/contentBlocks.js';
import { listContentBlocks, markContentBlocksUsed } from '../../db/index.js';

/** The approved text library in the drafting (S4): which blocks to offer, how they read in the prompt, what was reused. */

/** The approved blocks that suit this tender and document type (none for a document type that reuses no text). */
export function selectApprovedBlocks(tender: Tender, packType: string): ContentBlock[] {
  return selectBlocksForDraft(listContentBlocks({ approvedOnly: true }), tender, packType);
}

/** Counts the reused blocks in the library (last used, use count) and passes them on to the caller. */
export function recordBlockReuse(blocks: ContentBlock[], notify?: (blocks: ContentBlock[]) => void): void {
  markContentBlocksUsed(blocks.map(b => b.id));
  notify?.(blocks);
}

/** The prompt section that tells the writer to use the approved text first, with numbered blocks to point back at. */
export function buildApprovedBlocksPrompt(blocks: ContentBlock[]): string {
  if (blocks.length === 0) return '';
  const listed = blocks
    .map(
      (b, i) =>
        `[B${i + 1}] ${b.title} (${CONTENT_BLOCK_SECTION_LABELS[b.section_type]})\n${b.body.slice(0, BLOCK_PROMPT_CHARS)}`
    )
    .join('\n\n');
  return (
    '=== APPROVED TEXT LIBRARY (reviewed by the firm; use it first) ===\n' +
    'Where a section of this document is covered by one of these blocks, reuse its wording, changing only names and ' +
    'facts the RFP or the Firm Vault says differently. Do not contradict the verified Firm Vault facts.\n' +
    'After the document, add one last line exactly like `REUSED_BLOCKS: B1, B3` naming the blocks you used, or ' +
    '`REUSED_BLOCKS: none`.\n\n' +
    listed
  );
}

const MARKER = /^[ \t]*REUSED_BLOCKS:[ \t]*(.*)$/im;

/** Splits the writer's closing REUSED_BLOCKS line from the document, returning the block numbers it named. */
export function splitReusedMarker(text: string): { markdown: string; declared: number[] } {
  const found = MARKER.exec(text);
  if (!found) return { markdown: text, declared: [] };
  const declared = [...found[1].matchAll(/B(\d+)/gi)].map(m => Number(m[1]));
  return { markdown: text.replace(MARKER, '').trimEnd(), declared };
}
