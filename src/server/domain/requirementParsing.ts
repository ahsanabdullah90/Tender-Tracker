import type { RequirementInput } from '../../shared/requirementTypes.js';

/** Reading an RFP for its requirements (S1): which pages to send, and how to read the model's answer. */

const REQUIREMENT_KEYWORDS =
  /(shall|must|should|required|mandatory|evaluation|criteria|criterion|marks?|points?|score|scoring|submit|submission|eligib|qualif|envelope|bid security|validity|technical proposal|financial proposal|methodology|work ?plan|key (?:personnel|experts?|staff)|experience|turnover|registration|certificate|format|copies|signed|stamp|page limit|minimum)/gi;

function pageBlocks(corpus: string): string[] {
  return corpus.split('\n\n').reduce<string[]>((acc, block) => {
    if (/^\[[^\]\n]+\]\n/.test(block) || acc.length === 0) acc.push(block);
    else acc[acc.length - 1] += `\n\n${block}`;
    return acc;
  }, []);
}

/**
 * Splits a page-tagged corpus (`[file p.N]` blocks) into batches of the pages that talk about requirements, in
 * document order. When the pack is larger than the budget, the pages with the most requirement wording are kept.
 */
export function selectRequirementBatches(corpus: string, maxCharsPerBatch = 30_000, maxBatches = 3): string[] {
  const scored = pageBlocks(corpus)
    .map((text, index) => ({ text, index, score: (text.match(REQUIREMENT_KEYWORDS) ?? []).length }))
    .filter(b => b.score > 0);
  const budget = maxCharsPerBatch * maxBatches;
  const kept: typeof scored = [];
  let used = 0;
  for (const block of [...scored].sort((a, b) => b.score - a.score || a.index - b.index)) {
    const text = block.text.length > 6_000 ? block.text.slice(0, 6_000) : block.text;
    if (used + text.length > budget) continue;
    kept.push({ ...block, text });
    used += text.length + 2;
  }
  kept.sort((a, b) => a.index - b.index);
  const batches: string[] = [];
  let current = '';
  for (const block of kept) {
    if (current && current.length + block.text.length > maxCharsPerBatch) {
      batches.push(current);
      current = '';
    }
    current += (current ? '\n\n' : '') + block.text;
  }
  if (current) batches.push(current);
  return batches.slice(0, maxBatches);
}

/** "[RFP.pdf p.12]" or "RFP.pdf p.12" gives "RFP.pdf p.12"; anything else is kept short and plain. */
export function sourceFromCitation(citation: unknown): string {
  if (typeof citation !== 'string') return '';
  return citation
    .replace(/^[\s[(]+|[\s\])]+$/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 160);
}

/** Reads the requirement list out of the model's parsed JSON answer; anything unusable gives an empty list. */
export function requirementsFromAiJson(parsed: unknown): RequirementInput[] {
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { requirements?: unknown }).requirements)
      ? (parsed as { requirements: unknown[] }).requirements
      : [];
  const out: RequirementInput[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const text = typeof r.text === 'string' ? r.text : typeof r.requirement === 'string' ? r.requirement : '';
    if (!text.trim()) continue;
    const pointsRaw = typeof r.points === 'string' ? Number.parseFloat(r.points) : r.points;
    out.push({
      text,
      kind: r.kind === 'criterion' ? 'criterion' : 'requirement',
      category: r.category as RequirementInput['category'],
      mandatory: r.mandatory === false || r.mandatory === 'false' ? false : true,
      points: typeof pointsRaw === 'number' && Number.isFinite(pointsRaw) ? pointsRaw : null,
      source: sourceFromCitation(r.citation)
    });
  }
  return out;
}
