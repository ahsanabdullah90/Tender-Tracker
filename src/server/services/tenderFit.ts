/**
 * The AI tender fit check (docs/13 MATCH-10). In DeepSeek's off-peak hours it scores every new open
 * tender and filtered-out listing 0-100 against the operator's line of work, then moves low scorers to
 * the Inbox's Review list and brings good filtered-out ones back. It stops at its own monthly budget,
 * and a failed or unreadable reply moves nothing: those tenders are asked about again later.
 */
import { isWithinDeepSeekOffPeakUtc } from '../../shared/aiSchedule.js';
import type { FitRunSummary } from '../../shared/tenderFit.js';
import {
  getFitEngine,
  getFitExamples,
  getFitMonthlyCapUsd,
  getFitMonthSpendUsd,
  getFitProfile,
  getListingsAwaitingFit,
  getMatchTracks,
  getTendersAwaitingFit,
  rescueFilteredListing,
  saveListingFit,
  saveTenderFit,
  setFitLastRun,
  type FitListingCandidate,
  type FitTenderCandidate
} from '../db/index.js';
import {
  buildFitPrompt,
  isAlwaysKept,
  parseFitReply,
  placeLeftOutListing,
  placeMatchedTender,
  type FitContext,
  type FitListing,
  type FitVerdict
} from '../domain/tenderFit.js';
import { callTextAiCompletion } from './textAiClient.js';

export const FIT_BATCH_SIZE = 40;
/** Upper bound per run; the rest waits for the next scheduler tick. */
export const FIT_MAX_BATCHES_PER_RUN = 100;
const FIT_FAILURE_BACKOFF_MS = 2 * 60 * 60 * 1000;

export interface TenderFitReport {
  checked: number;
  movedToReview: number;
  broughtBack: number;
  error: string | null;
  skipped?: 'off' | 'not_connected' | 'waiting_for_offpeak' | 'budget_used' | 'busy' | 'backing_off';
}

let running = false;
let retryAfterMs = 0;

export function resetTenderFitStateForTests(): void {
  running = false;
  retryAfterMs = 0;
}

interface BatchOutcome {
  verdicts: Map<number, FitVerdict>;
  error: string | null;
}

async function scoreBatch(context: FitContext, items: FitListing[], model: string): Promise<BatchOutcome> {
  const prompt = buildFitPrompt(context, items);
  let error: string | null = null;
  const raw = await callTextAiCompletion({
    systemPrompt: prompt.system,
    userPrompt: prompt.user,
    jsonMode: true,
    temperature: 0,
    maxTokens: 100 * items.length + 200,
    timeoutMs: 90_000,
    privacyClass: 'public_tender',
    toolId: 'tender_fit',
    models: [model],
    disableThinking: true,
    onError: message => (error = message)
  });
  const verdicts = parseFitReply(raw, items.length);
  if (verdicts.size === 0) error ??= raw ? 'The AI reply could not be read.' : 'The AI did not answer.';
  return { verdicts, error: verdicts.size === 0 ? error : null };
}

function applyTenderVerdicts(
  tenders: FitTenderCandidate[],
  verdicts: Map<number, FitVerdict>,
  report: TenderFitReport
): void {
  const tracks = getMatchTracks();
  for (const [index, verdict] of verdicts) {
    const tender = tenders[index];
    // A rescued tender has no keyword match, so it keeps needing the higher rescue score.
    const place = tender.fit_rescued ? placeLeftOutListing(verdict.score) : placeMatchedTender(verdict.score);
    const review = place !== 'inbox' && !isAlwaysKept(tender, tracks);
    if (saveTenderFit(tender.id, verdict, review)) report.movedToReview++;
    report.checked++;
  }
}

function applyListingVerdicts(
  listings: FitListingCandidate[],
  verdicts: Map<number, FitVerdict>,
  report: TenderFitReport
): void {
  for (const [index, verdict] of verdicts) {
    const { id } = listings[index];
    const place = placeLeftOutListing(verdict.score);
    saveListingFit(id, verdict);
    if (place !== 'filtered' && rescueFilteredListing(id, verdict, place === 'review')) report.broughtBack++;
    report.checked++;
  }
}

/**
 * Scores what is waiting, open tenders first. `force` (tests, and the sample-data walk-through) skips
 * the off-peak and back-off checks; the switch, the connection and the budget always apply.
 */
export async function runTenderFitCheck(options: { force?: boolean; nowMs?: number } = {}): Promise<TenderFitReport> {
  const nowMs = options.nowMs ?? Date.now();
  const report: TenderFitReport = { checked: 0, movedToReview: 0, broughtBack: 0, error: null };
  const engine = getFitEngine();
  if (engine.state !== 'ok') return { ...report, skipped: engine.state };
  if (!options.force && !isWithinDeepSeekOffPeakUtc(nowMs)) return { ...report, skipped: 'waiting_for_offpeak' };
  if (!options.force && nowMs < retryAfterMs) return { ...report, skipped: 'backing_off' };
  if (running) return { ...report, skipped: 'busy' };
  running = true;
  try {
    const context: FitContext = {
      profile: getFitProfile(),
      groups: getMatchTracks().map(t => t.name),
      ...getFitExamples()
    };
    // Anything the reply left out waits for the next run instead of being asked again at once.
    const unanswered = new Set<string>();
    const nextBatch = <T extends { id: string }>(load: (limit: number) => T[]) =>
      load(FIT_BATCH_SIZE + unanswered.size)
        .filter(item => !unanswered.has(item.id))
        .slice(0, FIT_BATCH_SIZE);
    for (let batch = 0; batch < FIT_MAX_BATCHES_PER_RUN; batch++) {
      if (getFitMonthSpendUsd() >= getFitMonthlyCapUsd()) {
        if (batch === 0) report.skipped = 'budget_used';
        break;
      }
      // A long first run must not carry on into DeepSeek's full-price hours.
      if (!options.force && batch > 0 && !isWithinDeepSeekOffPeakUtc(Date.now())) break;
      const tenders = nextBatch(getTendersAwaitingFit);
      const listings = tenders.length ? [] : nextBatch(getListingsAwaitingFit);
      const items: (FitListing & { id: string })[] = tenders.length ? tenders : listings;
      if (items.length === 0) break;
      const { verdicts, error } = await scoreBatch(context, items, engine.model);
      if (error) {
        report.error = error;
        retryAfterMs = nowMs + FIT_FAILURE_BACKOFF_MS;
        break;
      }
      items.forEach((item, i) => {
        if (!verdicts.has(i)) unanswered.add(item.id);
      });
      if (tenders.length) applyTenderVerdicts(tenders, verdicts, report);
      else applyListingVerdicts(listings, verdicts, report);
    }
  } finally {
    running = false;
    if (report.checked > 0 || report.error) {
      const summary: FitRunSummary = {
        at: new Date().toISOString(),
        checked: report.checked,
        movedToReview: report.movedToReview,
        broughtBack: report.broughtBack,
        error: report.error
      };
      setFitLastRun(summary);
    }
  }
  return report;
}
