import type { ContentBlock, ContentBlockSectionType } from '../../shared/contentBlocks.js';

/**
 * Pure choice of the approved text to offer one proposal draft (S4): only approved blocks, only the sections that
 * belong in that kind of document, never text tagged for another buyer, best match first, within a size budget.
 */

/** Which section types each document type can reuse (null = any); document types not listed reuse nothing. */
const SECTIONS_BY_PACK: Record<string, readonly ContentBlockSectionType[] | null> = {
  pack1_gonogo: ['firm_background', 'other'],
  pack3_technical: [
    'firm_background',
    'methodology',
    'work_plan',
    'quality',
    'team_management',
    'hse',
    'risk',
    'other'
  ],
  pack4_declarations: ['declaration', 'firm_background'],
  custom_document: null
};

const STOP = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'government',
  'department',
  'authority',
  'project',
  'services',
  'service',
  'pakistan'
]);

function words(text: string | null | undefined): Set<string> {
  return new Set(
    (text ?? '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(w => w.length >= 3 && !STOP.has(w))
  );
}

const overlaps = (a: Set<string>, b: Set<string>): boolean => [...a].some(w => b.has(w));

export interface BlockTender {
  title: string;
  organization: string;
  domain_tracks?: string[] | null;
}

export interface BlockSelectionOptions {
  /** How many blocks at most (default 5). */
  limit?: number;
  /** Characters of text at most across the chosen blocks (default 8000). */
  maxChars?: number;
}

/** The most text of one block that goes into a prompt. */
export const BLOCK_PROMPT_CHARS = 2000;

export function selectBlocksForDraft(
  blocks: ContentBlock[],
  tender: BlockTender,
  packType: string,
  options: BlockSelectionOptions = {}
): ContentBlock[] {
  if (!(packType in SECTIONS_BY_PACK)) return [];
  const allowed = SECTIONS_BY_PACK[packType];
  const buyerWords = words(tender.organization);
  const subjectWords = words(`${tender.title} ${(tender.domain_tracks ?? []).join(' ')}`);

  const scored: Array<{ block: ContentBlock; score: number }> = [];
  for (const block of blocks) {
    if (!block.approved_at) continue;
    if (allowed && !allowed.includes(block.section_type)) continue;
    let score = 1;
    if (block.buyer) {
      if (!overlaps(words(block.buyer), buyerWords)) continue; // text written for another buyer
      score += 4;
    }
    if (block.sector) score += overlaps(words(block.sector), subjectWords) ? 3 : -0.5;
    scored.push({ block, score });
  }
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      (a.block.last_used_at ?? '').localeCompare(b.block.last_used_at ?? '') ||
      a.block.title.localeCompare(b.block.title)
  );

  const limit = options.limit ?? 5;
  const maxChars = options.maxChars ?? 8000;
  const chosen: ContentBlock[] = [];
  let used = 0;
  for (const { block } of scored) {
    const size = Math.min(block.body.length, BLOCK_PROMPT_CHARS);
    if (chosen.length >= limit || used + size > maxChars) continue;
    chosen.push(block);
    used += size;
  }
  return chosen;
}

const SECTION_HINTS: Array<[RegExp, ContentBlockSectionType]> = [
  [/declar|undertak|affidavit/i, 'declaration'],
  [/methodolog|approach/i, 'methodology'],
  [/work ?plan|schedule|timeline|phasing/i, 'work_plan'],
  [/quality/i, 'quality'],
  [/team|management|organi[sz]ation|staffing/i, 'team_management'],
  [/\bhse\b|safety|health|environment/i, 'hse'],
  [/risk/i, 'risk'],
  [/background|profile|about|introduction|experience/i, 'firm_background']
];

/** The most likely section type for a heading, so a promoted draft section starts out tagged (the operator can change it). */
export function guessSectionType(heading: string): ContentBlockSectionType {
  return SECTION_HINTS.find(([pattern]) => pattern.test(heading))?.[1] ?? 'other';
}

const squash = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ').trim();

/** Which of the offered blocks a finished draft used: those the writer named plus any whose opening text appears. */
export function findReusedBlocks(
  offered: ContentBlock[],
  markdown: string,
  declaredNumbers: number[] = []
): ContentBlock[] {
  const text = squash(markdown);
  return offered.filter((block, i) => {
    if (declaredNumbers.includes(i + 1)) return true;
    const opening = squash(block.body).slice(0, 80);
    return opening.length >= 30 && text.includes(opening);
  });
}
