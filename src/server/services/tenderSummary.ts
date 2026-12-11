/**
 * Builds each open tender's structured Summary (docs/13 SUM-1). A tender with enough document or
 * full-notice text gets one AI call on the Auto-Brief AI (Claude Haiku, its backup and its time
 * window); the Summary is stored and rebuilt only when new text arrives. A tender without such text,
 * or while that AI is off or outside its window, gets a Summary from its listing fields with no AI.
 */
import {
  getTenderSummaryText,
  getTendersNeedingSummary,
  isAiToolCallAllowedNow,
  isAiToolEnabled,
  saveTenderSummary,
  type SummaryCandidate
} from '../db/index.js';
import {
  SUMMARY_MIN_SOURCE_CHARS,
  SUMMARY_SYSTEM_PROMPT,
  buildListingSummary,
  buildSummaryUserPrompt,
  cleanTenderText,
  parseSummaryReply
} from '../domain/tenderSummary.js';
import { hasTextAiEngine } from './ocrService.js';
import { callTextAiCompletion } from './textAiClient.js';

/** Tenders handled per run (the document worker's 2-minute tick calls this). */
export const SUMMARY_TENDERS_PER_RUN = 10;
const FAILURE_BACKOFF_MS = 30 * 60 * 1000;

export interface TenderSummaryReport {
  fromAi: number;
  fromListing: number;
  error: string | null;
}

let running = false;
let retryAfterMs = 0;

export function resetTenderSummaryStateForTests(): void {
  running = false;
  retryAfterMs = 0;
}

function aiAvailable(nowMs: number): boolean {
  return (
    nowMs >= retryAfterMs &&
    isAiToolEnabled('auto_brief') &&
    hasTextAiEngine('auto_brief') &&
    isAiToolCallAllowedNow('auto_brief')
  );
}

async function summarizeWithAi(tender: SummaryCandidate, text: string, onError: (message: string) => void) {
  const raw = await callTextAiCompletion({
    systemPrompt: SUMMARY_SYSTEM_PROMPT,
    cachePrefix: SUMMARY_SYSTEM_PROMPT,
    userPrompt: buildSummaryUserPrompt(tender, text),
    jsonMode: true,
    temperature: 0,
    maxTokens: 1200,
    timeoutMs: 60_000,
    privacyClass: 'public_tender',
    toolId: 'auto_brief',
    disableThinking: true,
    onError
  });
  return parseSummaryReply(raw, tender.hasDocuments ? 'documents' : 'notice');
}

/**
 * Builds the Summaries that are missing or out of date, a few per run. A failed AI call leaves that
 * tender for a later run and pauses AI Summaries for 30 minutes; listing Summaries still go ahead.
 */
export async function runTenderSummaries(
  options: { limit?: number; nowMs?: number } = {}
): Promise<TenderSummaryReport> {
  const report: TenderSummaryReport = { fromAi: 0, fromListing: 0, error: null };
  if (running) return report;
  running = true;
  const nowMs = options.nowMs ?? Date.now();
  let ai = aiAvailable(nowMs);
  try {
    // Without the AI only tenders that have no Summary at all are worth a pass.
    const candidates = getTendersNeedingSummary(options.limit ?? SUMMARY_TENDERS_PER_RUN, { onlyMissing: !ai });
    for (const tender of candidates) {
      const text = tender.textChars >= SUMMARY_MIN_SOURCE_CHARS ? cleanTenderText(getTenderSummaryText(tender.id)) : '';
      if (ai && text.length >= SUMMARY_MIN_SOURCE_CHARS) {
        let error: string | null = null;
        const summary = await summarizeWithAi(tender, text, message => (error = message));
        if (summary) {
          saveTenderSummary(tender.id, summary, tender.textChars);
          report.fromAi++;
          continue;
        }
        report.error = error ?? 'The AI reply could not be read.';
        retryAfterMs = nowMs + FAILURE_BACKOFF_MS;
        ai = false;
      }
      // No usable text, or no AI right now: the listing fields in the meantime (rebuilt once the AI runs).
      if (tender.hasSummary) continue;
      const listing = buildListingSummary(tender);
      if (listing) {
        saveTenderSummary(tender.id, listing, tender.textChars);
        report.fromListing++;
      }
    }
  } finally {
    running = false;
  }
  return report;
}
