/**
 * The AI tender fit check (docs/13 MATCH-10). On its chosen AI (calls to DeepSeek wait for off-peak hours) it scores every new open
 * tender and filtered-out listing 0-100 against the operator's line of work, then moves low scorers to
 * the Inbox's Review list and brings good filtered-out ones back. A failed or unreadable reply moves
 * nothing: those tenders are asked about again later.
 */
import { getNextAiWindowOpenLabel, isWithinDeepSeekOffPeakUtc } from '../../shared/aiSchedule.js';
import type { FitRunSummary, TenderFitStatus } from '../../shared/tenderFit.js';
import {
  countAwaitingFit,
  countReviewTenders,
  describeFitEngine,
  getAiProcessingWindowConfig,
  getFitEngine,
  getFitLastRun,
  planFitCall,
  type FitCallPlan,
  getFitExamples,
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
import { listUnlinkedFolderNames } from './bidFolderListings.js';
import { getBidFolderSettings } from './bidFolderSettings.js';
import { defaultNetworkMonitor, type NetworkMonitor } from './networkMonitor.js';
import { callTextAiCompletion } from './textAiClient.js';

export const FIT_BATCH_SIZE = 25;
/** Upper bound per run; the rest waits for the next scheduler tick. */
const FIT_MAX_BATCHES_PER_RUN = 100;
const FIT_FAILURE_BACKOFF_MS = 2 * 60 * 60 * 1000;
const FIT_MAX_EXAMPLES = 30;
/** So a long list of folders still leaves room for tender titles. */
const FIT_MAX_FOLDER_EXAMPLES = 15;

export interface TenderFitReport {
  checked: number;
  movedToReview: number;
  broughtBack: number;
  error: string | null;
  skipped?: 'off' | 'not_connected' | 'waiting_for_offpeak' | 'busy' | 'backing_off' | 'offline';
}

let running = false;
let retryAfterMs = 0;

export function clearTenderFitBackoff(): void {
  retryAfterMs = 0;
}

export function resetTenderFitStateForTests(): void {
  running = false;
  retryAfterMs = 0;
}

/** The examples sent with every batch: the operator's own bid folders (when folder sync is on) and past choices. */
function fitExamples(): { pursued: string[]; passed: string[] } {
  const { pursued, passed } = getFitExamples(FIT_MAX_EXAMPLES);
  const folders = getBidFolderSettings();
  const names = folders.enabled && folders.rootExists ? listUnlinkedFolderNames(folders.root) : [];
  const merged = new Set([...names.slice(0, FIT_MAX_FOLDER_EXAMPLES), ...pursued]);
  return { pursued: [...merged].slice(0, FIT_MAX_EXAMPLES), passed };
}

interface BatchOutcome {
  verdicts: Map<number, FitVerdict>;
  error: string | null;
}

async function scoreBatch(
  context: FitContext,
  items: FitListing[],
  model: string,
  plan: FitCallPlan
): Promise<BatchOutcome> {
  const prompt = buildFitPrompt(context, items);
  let error: string | null = null;
  const raw = await callTextAiCompletion({
    systemPrompt: prompt.system,
    cachePrefix: prompt.cachePrefix,
    userPrompt: prompt.user,
    jsonMode: true,
    temperature: 0, // not sent to Claude
    maxTokens: Math.max(4096, 140 * items.length + 1024),
    timeoutMs: 90_000,
    privacyClass: 'public_tender',
    toolId: 'tender_fit',
    // The main AI is skipped when DeepSeek's peak hours hold it back; only the backup is tried then.
    models: plan.useMain ? [model] : [],
    noFallback: !plan.useBackup,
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

/** The live-update channel (the scan state's SSE stream); injected so this layer does not import scrapers. */
export interface FitChangeNotifier {
  refreshLiveDocQueueStatus(options?: { documentsUpdated?: boolean }): void;
}

/**
 * Scores what is waiting, open tenders first. `force` (tests, and the sample-data walk-through) skips
 * the off-peak and back-off checks; the switch and the connection always apply.
 * When tenders moved, `scanState` is told so open screens reload their lists (AI-4).
 */
export async function runTenderFitCheck(
  options: { force?: boolean; nowMs?: number; networkMonitor?: NetworkMonitor; scanState?: FitChangeNotifier } = {}
): Promise<TenderFitReport> {
  const nowMs = options.nowMs ?? Date.now();
  const report: TenderFitReport = { checked: 0, movedToReview: 0, broughtBack: 0, error: null };
  const engine = getFitEngine();
  if (engine.state !== 'ok') return { ...report, skipped: engine.state };
  const windowConfig = getAiProcessingWindowConfig();
  // Only calls that go to DeepSeek wait for its off-peak hours (unless processing window is `always` or `custom`).
  const planFor = (ms: number) =>
    options.force === true
      ? planFitCall(engine, true)
      : planFitCall(engine, isWithinDeepSeekOffPeakUtc(ms), windowConfig, ms);
  if (!planFor(nowMs).allowed) return { ...report, skipped: 'waiting_for_offpeak' };
  if (!options.force && nowMs < retryAfterMs) return { ...report, skipped: 'backing_off' };
  if (running) return { ...report, skipped: 'busy' };
  if (!options.force && (options.networkMonitor || !process.env.VITEST)) {
    const monitor = options.networkMonitor ?? defaultNetworkMonitor;
    const net = await monitor.checkHealth();
    if (!monitor.canRunLightTask(net)) return { ...report, skipped: 'offline' };
  }
  if (running) return { ...report, skipped: 'busy' };
  running = true;
  try {
    const context: FitContext = {
      profile: getFitProfile(),
      groups: getMatchTracks().map(t => t.name),
      ...fitExamples()
    };
    // Anything the reply left out waits for the next run instead of being asked again at once.
    const unanswered = new Set<string>();
    const nextBatch = <T extends { id: string }>(load: (limit: number) => T[]) =>
      load(FIT_BATCH_SIZE + unanswered.size)
        .filter(item => !unanswered.has(item.id))
        .slice(0, FIT_BATCH_SIZE);
    for (let batch = 0; batch < FIT_MAX_BATCHES_PER_RUN; batch++) {
      // A long first run must not carry on into DeepSeek's full-price hours.
      const plan = batch === 0 ? planFor(nowMs) : planFor(Date.now());
      if (!plan.allowed) break;
      const tenders = nextBatch(getTendersAwaitingFit);
      const listings = tenders.length ? [] : nextBatch(getListingsAwaitingFit);
      const items: (FitListing & { id: string })[] = tenders.length ? tenders : listings;
      if (items.length === 0) break;
      // A failed Claude batch during DeepSeek's peak hours is left for an off-peak run (backup off).
      const { verdicts, error } = await scoreBatch(context, items, engine.model, plan);
      if (error) {
        report.error = error;
        retryAfterMs = Math.max(nowMs, Date.now()) + FIT_FAILURE_BACKOFF_MS;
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
    if (report.movedToReview + report.broughtBack > 0) {
      options.scanState?.refreshLiveDocQueueStatus({ documentsUpdated: true });
    }
  }
  return report;
}

/** Returns current in-process fit check runner state. */
export function getTenderFitRuntimeState(): { running: boolean; retryAfterMs: number } {
  return { running, retryAfterMs };
}

/** The Settings card (`GET /api/storage` -> `ai_fit`) and Background Tasks snapshot. */
export function buildFitStatus(): TenderFitStatus {
  const engine = getFitEngine();
  const offPeakNow = isWithinDeepSeekOffPeakUtc();
  const windowConfig = getAiProcessingWindowConfig();
  const runsNow = planFitCall(engine, offPeakNow, windowConfig).allowed;
  return {
    state: engine.state,
    model: engine.model,
    engineLabel: describeFitEngine(engine),
    runsNow,
    profile: getFitProfile(),
    monthSpendUsd: getFitMonthSpendUsd(),
    pending: countAwaitingFit(),
    reviewCount: countReviewTenders(),
    offPeakNow,
    nextOffPeakLabel: runsNow
      ? null
      : windowConfig.mode === 'custom'
        ? getNextAiWindowOpenLabel(windowConfig)
        : getNextAiWindowOpenLabel({ mode: 'deepseek_offpeak', windows: [] }),
    lastRun: getFitLastRun()
  };
}
