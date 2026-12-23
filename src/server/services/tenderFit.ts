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
  getListingVerdicts,
  getListingsAwaitingFit,
  getMatchTracks,
  getProfilesWithoutVerdict,
  getTendersAwaitingFit,
  rescueListingForProfiles,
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
/** An unreadable reply is asked again once, in pieces this big or smaller (half a batch when that is fewer). */
export const FIT_RETRY_BATCH_SIZE = 8;
const FIT_UNREADABLE = 'The AI reply could not be read.';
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
  /** The AI answered, but nothing in the reply could be used (cut off, or not JSON). */
  unreadable?: boolean;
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
  const unreadable = verdicts.size === 0 && Boolean(raw) && !error;
  if (unreadable) {
    // Kept in the server log (public tender scores only) so the cause, e.g. a cut-off reply, can be found.
    console.warn(
      `[TenderFit] Unreadable reply for ${items.length} items (${raw!.length} chars): ${raw!.slice(0, 200)} ... ${raw!.slice(-200)}`
    );
  }
  if (verdicts.size === 0) error ??= raw ? FIT_UNREADABLE : 'The AI did not answer.';
  return { verdicts, error: verdicts.size === 0 ? error : null, unreadable };
}

/**
 * Scores a batch. When the reply cannot be read at all, the same tenders are asked again once in smaller
 * pieces, so one bad reply costs a few tenders a later run instead of pausing the whole check.
 */
async function scoreWithRetry(
  context: FitContext,
  items: FitListing[],
  model: string,
  plan: FitCallPlan
): Promise<BatchOutcome> {
  const first = await scoreBatch(context, items, model, plan);
  if (!first.unreadable) return first;
  const size = Math.max(1, Math.min(FIT_RETRY_BATCH_SIZE, Math.ceil(items.length / 2)));
  const verdicts = new Map<number, FitVerdict>();
  let error: string | null = null;
  for (let start = 0; start < items.length; start += size) {
    const part = await scoreBatch(context, items.slice(start, start + size), model, plan);
    if (part.error && !part.unreadable) {
      error = part.error; // the AI itself failed: stop asking
      break;
    }
    for (const [i, verdict] of part.verdicts) verdicts.set(start + i, verdict);
  }
  if (verdicts.size > 0) return { verdicts, error: null };
  return error ? { verdicts, error } : { verdicts, error: FIT_UNREADABLE, unreadable: true };
}

function applyTenderVerdicts(
  tenders: FitTenderCandidate[],
  verdicts: Map<number, FitVerdict>,
  report: TenderFitReport
): void {
  const tracks = getMatchTracks();
  for (const [index, verdict] of verdicts) {
    const tender = tenders[index];
    const review = placeMatchedTender(verdict.score) !== 'inbox' && !isAlwaysKept(tender, tracks);
    if (saveTenderFit(tender.id, verdict, review)) report.movedToReview++;
    report.checked++;
  }
}

/**
 * A listing is brought back only once every profile has scored it (P-2c), into each profile whose own verdict
 * says it fits. With one profile that is the moment it is scored. Returns how many profiles it was brought back for.
 */
function settleListing(id: string): number {
  if (getProfilesWithoutVerdict(id).length > 0) return 0;
  const picks = getListingVerdicts(id).flatMap(row => {
    const verdict: FitVerdict = {
      score: row.fit_score ?? 0,
      reason: row.fit_reason,
      sector: row.fit_sector,
      workType: row.fit_work_type
    };
    const place = placeLeftOutListing(verdict.score);
    return place === 'filtered' ? [] : [{ profileId: row.profile_id, verdict, review: place === 'review' }];
  });
  return picks.length > 0 && rescueListingForProfiles(id, picks) ? picks.length : 0;
}

function applyListingVerdicts(
  listings: FitListingCandidate[],
  verdicts: Map<number, FitVerdict>,
  report: TenderFitReport
): void {
  for (const [index, verdict] of verdicts) {
    const { id } = listings[index];
    saveListingFit(id, verdict);
    report.broughtBack += settleListing(id);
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
    let unreadableBatches = 0;
    const nextBatch = <T extends { id: string }>(load: (limit: number) => T[]) =>
      load(FIT_BATCH_SIZE + unanswered.size)
        .filter(item => !unanswered.has(item.id))
        .slice(0, FIT_BATCH_SIZE);
    for (let batch = 0; batch < FIT_MAX_BATCHES_PER_RUN; batch++) {
      // A long first run must not carry on into DeepSeek's full-price hours.
      const plan = batch === 0 ? planFor(nowMs) : planFor(options.nowMs !== undefined ? nowMs : Date.now());
      if (!plan.allowed) break;
      const tenders = nextBatch(getTendersAwaitingFit);
      const listings = tenders.length ? [] : nextBatch(getListingsAwaitingFit);
      const items: (FitListing & { id: string })[] = tenders.length ? tenders : listings;
      if (items.length === 0) break;
      // A failed Claude batch during DeepSeek's peak hours is left for an off-peak run (backup off).
      const { verdicts, error, unreadable } = await scoreWithRetry(context, items, engine.model, plan);
      if (unreadable) {
        // Skipped for this run; a second such batch in a row means the AI is not giving usable replies.
        unreadableBatches++;
        items.forEach(item => unanswered.add(item.id));
        if (unreadableBatches >= 2) break;
        continue;
      }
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
      unreadableBatches = 0;
    }
    if (unreadableBatches > 0 && (unreadableBatches >= 2 || report.checked === 0)) {
      report.error = FIT_UNREADABLE;
      retryAfterMs = Math.max(nowMs, Date.now()) + FIT_FAILURE_BACKOFF_MS;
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
