/**
 * Builds each open tender's structured Summary (docs/13 SUM-1). A tender with enough document or
 * full-notice text gets one AI call on the Auto-Brief AI (Claude Haiku, its backup and its time
 * window); the Summary is stored and rebuilt only when new text arrives. A tender without such text,
 * or while that AI is off or outside its window, gets a Summary from its listing fields with no AI.
 * Attached files that are not tender documents (a pay order, a receipt, another tender's papers) are
 * left out first, with no AI (`domain/tenderSourceFilter.ts`); when nothing is left, the listing is used.
 */
import {
  getSummaryCandidateById,
  getTenderSummaryText,
  getTendersNeedingSummary,
  invalidateGenericFitScore,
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
import { describeSkippedSources, saysNotATender, selectSummarySources } from '../domain/tenderSourceFilter.js';
import type { TenderSummary } from '../../shared/types.js';
import { hasTextAiEngine } from './ocrService.js';
import { callTextAiCompletion } from './textAiClient.js';

/** Tenders handled per run (the document worker's 2-minute tick calls this). */
const SUMMARY_TENDERS_PER_RUN = 10;
const FAILURE_BACKOFF_MS = 30 * 60 * 1000;
const AI_SAID_NOT_A_TENDER = 'The AI read the attached files as not a tender document.';
const TOO_LITTLE_TEXT = 'The attached files hold too little readable tender text.';

export interface TenderSummaryReport {
  fromAi: number;
  fromListing: number;
  /** Summaries that left out at least one attached file as not a tender document. */
  withSkippedFiles: number;
  error: string | null;
}

let running = false;
let retryAfterMs = 0;
let lastRunAt: string | null = null;
let lastReport: TenderSummaryReport | null = null;

export function resetTenderSummaryStateForTests(): void {
  running = false;
  retryAfterMs = 0;
  lastRunAt = null;
  lastReport = null;
}

/** Returns current in-process tender summary batch state. */
export function getTenderSummaryRuntimeState(): {
  inFlight: boolean;
  lastRunAt: string | null;
  lastReport: TenderSummaryReport | null;
} {
  return { inFlight: running, lastRunAt, lastReport };
}

function aiAvailable(nowMs: number): boolean {
  return (
    nowMs >= retryAfterMs &&
    isAiToolEnabled('auto_brief') &&
    hasTextAiEngine('auto_brief') &&
    isAiToolCallAllowedNow('auto_brief')
  );
}

interface SummarySources {
  /** Tender documents first, doubtful files after, non-tender files left out. */
  text: string;
  /** Only the files that read as tender documents; set when doubtful ones were kept too. */
  tenderOnlyText: string;
  /** Every file was left out, so any brief read from them is not used either. */
  junkOnly: boolean;
  note: string | null;
}

function summarySources(tender: SummaryCandidate): SummarySources {
  // Short text is checked too: a brief read from a lone pay order or ID card is then not used.
  const stored = tender.textChars > 0 ? getTenderSummaryText(tender.id) : '';
  const selection = selectSummarySources(stored, tender);
  const tenderOnly = selection.kept.filter(c => c.verdict === 'tender');
  return {
    text: cleanTenderText(selection.text),
    tenderOnlyText:
      tenderOnly.length && tenderOnly.length < selection.kept.length
        ? cleanTenderText(tenderOnly.map(c => c.text).join('\n'))
        : '',
    junkOnly: selection.skipped.length > 0 && selection.kept.length === 0,
    note: describeSkippedSources(selection.skipped, selection.kept.length === 0)
  };
}

/** The AI's Summary; `notATender` when it replied that the text is not a tender (never saved). */
async function summarizeWithAi(
  tender: SummaryCandidate,
  text: string,
  onError: (message: string) => void
): Promise<{ summary: TenderSummary | null; notATender: boolean }> {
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
  const summary = parseSummaryReply(raw, tender.hasDocuments ? 'documents' : 'notice');
  if (summary && saysNotATender(summary.scope)) return { summary: null, notATender: true };
  return { summary, notATender: false };
}

/** Saves the Summary from the listing fields; a brief read from files that were all left out is not used. */
function saveListingSummary(tender: SummaryCandidate, junkOnly: boolean, note: string | null): TenderSummary | null {
  const listing = buildListingSummary(junkOnly ? { ...tender, bid_brief: null } : tender);
  if (!listing) return null;
  const finalSummary = note ? { ...listing, sourceNote: note } : listing;
  saveTenderSummary(tender.id, finalSummary, tender.textChars);
  return finalSummary;
}

/**
 * Rebuilds one tender's structured Summary immediately (e.g. after manual Extract with AI) using
 * the AI when available and enough text exists, or the updated listing/BidBrief fields otherwise.
 */
export async function refreshTenderSummary(tenderId: string): Promise<TenderSummary | null> {
  const candidate = getSummaryCandidateById(tenderId);
  if (!candidate) return null;
  const sources = summarySources(candidate);
  const nowMs = Date.now();
  if (aiAvailable(nowMs) && sources.text.length >= SUMMARY_MIN_SOURCE_CHARS) {
    let result = await summarizeWithAi(candidate, sources.text, () => undefined);
    if (result.notATender && sources.tenderOnlyText.length >= SUMMARY_MIN_SOURCE_CHARS) {
      result = await summarizeWithAi(candidate, sources.tenderOnlyText, () => undefined);
    }
    if (result.summary) {
      const saved = sources.note ? { ...result.summary, sourceNote: sources.note } : result.summary;
      saveTenderSummary(candidate.id, saved, candidate.textChars);
      invalidateGenericFitScore(candidate.id);
      return saved;
    }
    if (result.notATender) {
      return saveListingSummary(candidate, false, AI_SAID_NOT_A_TENDER);
    }
  }
  if (candidate.textChars >= SUMMARY_MIN_SOURCE_CHARS && sources.text.length < SUMMARY_MIN_SOURCE_CHARS) {
    return saveListingSummary(candidate, sources.junkOnly, sources.note ?? TOO_LITTLE_TEXT);
  }
  return saveListingSummary(candidate, sources.junkOnly, sources.junkOnly ? sources.note : null);
}

/**
 * Builds the Summaries that are missing or out of date, a few per run. A failed AI call leaves that
 * tender for a later run and pauses AI Summaries for 30 minutes; listing Summaries still go ahead.
 */
export async function runTenderSummaries(
  options: { limit?: number; nowMs?: number } = {}
): Promise<TenderSummaryReport> {
  const report: TenderSummaryReport = { fromAi: 0, fromListing: 0, withSkippedFiles: 0, error: null };
  if (running) return report;
  running = true;
  const nowMs = options.nowMs ?? Date.now();
  let ai = aiAvailable(nowMs);
  try {
    // Without the AI only tenders that have no Summary at all are worth a pass.
    const candidates = getTendersNeedingSummary(options.limit ?? SUMMARY_TENDERS_PER_RUN, { onlyMissing: !ai });
    for (const tender of candidates) {
      const sources = summarySources(tender);
      if (sources.note) report.withSkippedFiles++;
      if (ai && sources.text.length >= SUMMARY_MIN_SOURCE_CHARS) {
        let error: string | null = null;
        const onError = (message: string) => (error = message);
        let result = await summarizeWithAi(tender, sources.text, onError);
        // The AI says it read something else: try once more with only the files that read as tender documents.
        if (result.notATender && sources.tenderOnlyText.length >= SUMMARY_MIN_SOURCE_CHARS)
          result = await summarizeWithAi(tender, sources.tenderOnlyText, onError);
        if (result.summary) {
          saveTenderSummary(
            tender.id,
            sources.note ? { ...result.summary, sourceNote: sources.note } : result.summary,
            tender.textChars
          );
          invalidateGenericFitScore(tender.id);
          report.fromAi++;
          continue;
        }
        if (result.notATender) {
          if (saveListingSummary(tender, false, AI_SAID_NOT_A_TENDER)) report.fromListing++;
          continue;
        }
        report.error = error ?? 'The AI reply could not be read.';
        retryAfterMs = nowMs + FAILURE_BACKOFF_MS;
        ai = false;
      }
      // The files hold too little tender text once non-tender ones are left out: the listing, marked
      // with why, so it is not rebuilt (or re-read) until new files arrive.
      if (tender.textChars >= SUMMARY_MIN_SOURCE_CHARS && sources.text.length < SUMMARY_MIN_SOURCE_CHARS) {
        if (saveListingSummary(tender, sources.junkOnly, sources.note ?? TOO_LITTLE_TEXT)) report.fromListing++;
        continue;
      }
      // No usable text, or no AI right now: the listing fields in the meantime (rebuilt once the AI runs).
      if (tender.hasSummary) continue;
      // A note stops later rebuilds, so it is set only when no file is usable at all.
      if (saveListingSummary(tender, sources.junkOnly, sources.junkOnly ? sources.note : null)) report.fromListing++;
    }
  } finally {
    running = false;
    lastRunAt = new Date().toISOString();
    lastReport = report;
  }
  return report;
}
