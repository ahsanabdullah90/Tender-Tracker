import { createHash } from 'node:crypto';
import type { MarkingCriterionResult } from '../../shared/markingReviewTypes.js';

/** Pure parts of the marking-scheme review (S2): what is sent to the AI, how its answer is read, how it is keyed. */

/** The most draft text one review reads; the rest is left out and the review says so. */
export const MARKING_DRAFT_CHAR_LIMIT = 70_000;

/** An evaluation criterion that carries marks. */
export interface MarkingCriterion {
  id: string;
  text: string;
  max: number;
}

export interface MarkingDraft {
  pack_type: string;
  title: string;
  version: number;
  content_markdown: string;
}

/** Packs a bid evaluator marks: the technical proposal, the declarations and any custom document. */
export const MARKED_PACK_TYPES: readonly string[] = ['pack3_technical', 'pack4_declarations', 'custom_document'];

export function isMarkedDraft(draft: Pick<MarkingDraft, 'pack_type'>): boolean {
  return MARKED_PACK_TYPES.includes(draft.pack_type);
}

/** Identifies the draft versions a review scored, so a new version makes the saved review stale. */
export function draftSignature(drafts: Array<Pick<MarkingDraft, 'pack_type' | 'title' | 'version'>>): string {
  return drafts
    .map(d => `${d.pack_type}|${d.title}|v${d.version}`)
    .sort()
    .join(';');
}

/** "Technical proposal v2, Declarations v1": what the operator sees as the scored draft. */
export function draftLabel(drafts: Array<Pick<MarkingDraft, 'title' | 'version'>>): string {
  return drafts.map(d => `${d.title || 'Draft'} v${d.version}`).join(', ');
}

/** Identifies the criteria a review used, so changed marks or lines make the saved review stale. */
export function criteriaFingerprint(criteria: MarkingCriterion[]): string {
  const key = criteria
    .map(c => `${c.id}|${c.max}|${c.text}`)
    .sort()
    .join('\n');
  return createHash('sha1').update(key).digest('hex').slice(0, 16);
}

/** The drafts as one text under their titles, cut at the limit (the review reads the start of each draft first). */
export function buildDraftText(
  drafts: Array<Pick<MarkingDraft, 'title' | 'content_markdown'>>,
  limit = MARKING_DRAFT_CHAR_LIMIT
): { text: string; truncated: boolean } {
  const parts: string[] = [];
  let used = 0;
  let truncated = false;
  const perDraft = Math.max(2_000, Math.floor(limit / Math.max(1, drafts.length)));
  for (const d of drafts) {
    const body = (d.content_markdown || '').trim();
    if (!body) continue;
    const room = Math.min(perDraft, limit - used);
    if (room <= 0) {
      truncated = true;
      break;
    }
    const cut = body.length > room ? body.slice(0, room) : body;
    if (cut.length < body.length) truncated = true;
    parts.push(`=== ${d.title || 'Draft'} ===\n${cut}`);
    used += cut.length;
  }
  return { text: parts.join('\n\n'), truncated };
}

function cleanText(value: unknown, max = 600): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

/**
 * Reads the model's JSON answer into one result per criterion. Marks are clamped to 0..max, answers for unknown ids are
 * ignored, and a criterion the model skipped scores 0 and says it was not assessed, so the total never rests on a guess.
 */
export function parseMarkingReview(parsed: unknown, criteria: MarkingCriterion[]): MarkingCriterionResult[] {
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { scores?: unknown }).scores)
      ? (parsed as { scores: unknown[] }).scores
      : [];
  const byId = new Map<string, Record<string, unknown>>();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (typeof r.id === 'string') byId.set(r.id, r);
  }
  return criteria.map(c => {
    const r = byId.get(c.id);
    if (!r) return { requirement_id: c.id, text: c.text, max: c.max, score: 0, lost: 'Not assessed.', add: '' };
    const raw = typeof r.score === 'string' ? Number.parseFloat(r.score) : r.score;
    const score = typeof raw === 'number' && Number.isFinite(raw) ? Math.min(c.max, Math.max(0, raw)) : 0;
    return {
      requirement_id: c.id,
      text: c.text,
      max: c.max,
      score: Math.round(score * 10) / 10,
      lost: cleanText(r.lost),
      add: cleanText(r.add)
    };
  });
}

export function summarizeMarking(results: MarkingCriterionResult[]): { total_score: number; total_max: number } {
  const total_score = results.reduce((n, r) => n + r.score, 0);
  const total_max = results.reduce((n, r) => n + r.max, 0);
  return { total_score: Math.round(total_score * 10) / 10, total_max };
}
