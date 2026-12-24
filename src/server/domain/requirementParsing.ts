import type { RequirementInput } from '../../shared/requirementTypes.js';
import { cleanScoring } from './factRegister.js';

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

/** One part of an RFP reading: the text sent to the AI in one call and how many pages it holds. */
export interface RequirementBatch {
  text: string;
  pages: number;
}

export interface RequirementReadingPlan {
  batches: RequirementBatch[];
  /** Every page of the tender text, read or not. */
  pagesTotal: number;
}

/**
 * Splits a page-tagged corpus (`[file p.N]` blocks) into batches of the pages that talk about requirements, in
 * document order. When the pack is larger than the budget, the pages with the most requirement wording are kept; the
 * plan says how many pages that leaves out so the screen can show "read N of M pages" (S1-4).
 */
export function planRequirementReading(
  corpus: string,
  maxCharsPerBatch = 30_000,
  maxBatches = 3
): RequirementReadingPlan {
  const blocks = pageBlocks(corpus);
  const scored = blocks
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
  const batches: RequirementBatch[] = [];
  let current: RequirementBatch = { text: '', pages: 0 };
  for (const block of kept) {
    if (current.text && current.text.length + block.text.length > maxCharsPerBatch) {
      batches.push(current);
      current = { text: '', pages: 0 };
    }
    current.text += (current.text ? '\n\n' : '') + block.text;
    current.pages++;
  }
  if (current.text) batches.push(current);
  return { batches: batches.slice(0, maxBatches), pagesTotal: blocks.length };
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
export function isRequirementAnswer(parsed: unknown): boolean {
  if (Array.isArray(parsed)) return true;
  return Boolean(parsed) && Array.isArray((parsed as { requirements?: unknown }).requirements);
}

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
      mandatory: r.mandatory !== false && r.mandatory !== 'false',
      points: typeof pointsRaw === 'number' && Number.isFinite(pointsRaw) ? pointsRaw : null,
      source: sourceFromCitation(r.citation),
      scoring: r.scoring === 'counted' || r.scoring === 'judged' ? r.scoring : null,
      ...scoringFrom(r)
    });
  }
  return out;
}

/** The marking rules of a criterion as the RFP reading gave them; unreadable bands are kept to be shown. */
function scoringFrom(r: Record<string, unknown>) {
  const s = cleanScoring({
    bands: r.bands,
    unit: r.bands_unit,
    per_item_marks: r.per_item_marks,
    per_item_cap: r.per_item_cap
  });
  return {
    bands: s.bands,
    score_unit: s.unit,
    per_item_marks: s.perItem,
    per_item_cap: s.cap,
    bands_unread: s.unread
  };
}
