import {
  getLatestMarkingReview,
  getTenderById,
  insertMarkingReview,
  listMarkingReviewHistory,
  listTenderRequirements,
  type StoredMarkingReview
} from '../../db/index.js';
import {
  buildDraftText,
  criteriaFingerprint,
  draftLabel,
  draftSignature,
  isMarkedDraft,
  parseMarkingReview,
  summarizeMarking,
  type MarkingCriterion
} from '../../domain/markingReview.js';
import type { MarkingReview, MarkingReviewState } from '../../../shared/markingReviewTypes.js';
import { tryStartAiTextCall } from '../ingestBudget.js';
import { parseAiJsonValue } from '../ocrResponseParser.js';
import { callTextAiCompletionDetailed } from '../textAiClient.js';
import { latestDrafts } from './complianceMatrixService.js';

const SYSTEM_PROMPT =
  "You are a strict, fair evaluator on a Pakistani public-procurement evaluation committee. You score a bidder's draft proposal against the RFP's marking scheme using only the draft text. Never give marks for something the draft does not say. Return strict JSON only.";

function taskPrompt(criteria: MarkingCriterion[]): string {
  return `=== TASK: MARKING-SCHEME REVIEW ===
Score the draft proposal below against each evaluation criterion, as the committee would. For every criterion give:
- "score": marks earned, a number from 0 to max_marks (use one decimal at most),
- "lost": one or two sentences on where the draft loses marks (empty when it earns them all),
- "add": one or two sentences on exactly what to add or change to earn them (empty when nothing is needed).
Judge only what the draft says. A criterion the draft does not address scores 0.

Return strictly valid JSON: {"scores":[{"id":"<criterion id>","score":0,"lost":"","add":""}]} with exactly one entry per criterion.

CRITERIA:
${JSON.stringify(criteria.map(c => ({ id: c.id, criterion: c.text, max_marks: c.max })))}`;
}

export class MarkingReviewError extends Error {
  constructor(
    readonly code: 'NOT_FOUND' | 'NO_CRITERIA' | 'NO_DRAFT' | 'AI_UNAVAILABLE',
    message: string
  ) {
    super(message);
  }
}

/** The evaluation criteria that carry marks, read from the RFP in the compliance matrix. */
function markedCriteria(tenderId: string): MarkingCriterion[] {
  return listTenderRequirements(tenderId)
    .filter(r => r.kind === 'criterion' && r.points != null && r.points > 0)
    .map(r => ({ id: r.id, text: r.text, max: r.points as number }));
}

function markedDrafts(tenderId: string) {
  return latestDrafts(tenderId).filter(d => isMarkedDraft(d) && (d.content_markdown || '').trim());
}

function toPublic(stored: StoredMarkingReview): MarkingReview {
  const { draft_signature: _signature, criteria_fingerprint: _fingerprint, ...review } = stored;
  return review;
}

/** The newest saved review with what it was made from, whether it is still current, and the earlier ones. */
export function getMarkingReviewState(tenderId: string): MarkingReviewState {
  const criteria = markedCriteria(tenderId);
  const drafts = markedDrafts(tenderId);
  const latest = getLatestMarkingReview(tenderId);
  return {
    tender_id: tenderId,
    criteria_count: criteria.length,
    criteria_marks: criteria.reduce((n, c) => n + c.max, 0),
    has_draft: drafts.length > 0,
    latest: latest ? toPublic(latest) : null,
    current:
      latest !== null &&
      latest.draft_signature === draftSignature(drafts) &&
      latest.criteria_fingerprint === criteriaFingerprint(criteria),
    history: listMarkingReviewHistory(tenderId)
  };
}

/**
 * Scores the current draft against the RFP's marking scheme with the firm-private AI (Claude Sonnet) and saves the
 * review with the draft versions it scored. The same drafts and criteria are never scored twice unless `force` is set.
 */
export async function runMarkingReview(
  tenderId: string,
  options: { force?: boolean } = {}
): Promise<MarkingReviewState> {
  const tender = getTenderById(tenderId);
  if (!tender) throw new MarkingReviewError('NOT_FOUND', 'Tender not found');
  const criteria = markedCriteria(tenderId);
  if (criteria.length === 0) {
    throw new MarkingReviewError(
      'NO_CRITERIA',
      'No evaluation criteria with marks yet. Read the RFP in the Compliance matrix first.'
    );
  }
  const drafts = markedDrafts(tenderId);
  if (drafts.length === 0) {
    throw new MarkingReviewError('NO_DRAFT', 'There is no technical proposal draft to score yet. Generate one first.');
  }
  const signature = draftSignature(drafts);
  const fingerprint = criteriaFingerprint(criteria);
  const latest = getLatestMarkingReview(tenderId);
  if (!options.force && latest && latest.draft_signature === signature && latest.criteria_fingerprint === fingerprint) {
    return getMarkingReviewState(tenderId);
  }

  if (!tryStartAiTextCall('gap_analysis')) {
    throw new MarkingReviewError('AI_UNAVAILABLE', 'Claude is off, not connected, or over its budget for today.');
  }
  const { text, truncated } = buildDraftText(drafts);
  const res = await callTextAiCompletionDetailed({
    systemPrompt: SYSTEM_PROMPT,
    userPrompt: `Tender: ${tender.title}\nProcuring agency: ${tender.organization ?? 'unknown'}\n\n${taskPrompt(criteria)}\n\nDRAFT PROPOSAL:\n${text}`,
    jsonMode: true,
    temperature: 0,
    maxTokens: 6000,
    privacyClass: 'firm_private',
    toolId: 'gap_analysis'
  });
  if (!res) throw new MarkingReviewError('AI_UNAVAILABLE', 'The AI could not score the draft. Try again in a minute.');
  const results = parseMarkingReview(parseAiJsonValue<unknown>(res.text), criteria);
  if (results.every(r => r.lost === 'Not assessed.')) {
    throw new MarkingReviewError('AI_UNAVAILABLE', 'The AI answer could not be read. Try again in a minute.');
  }
  insertMarkingReview({
    tender_id: tenderId,
    draft_signature: signature,
    draft_label: draftLabel(drafts),
    criteria_fingerprint: fingerprint,
    model: res.model || 'unknown',
    truncated,
    results,
    ...summarizeMarking(results)
  });
  return getMarkingReviewState(tenderId);
}
