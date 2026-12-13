/**
 * The weekly line-of-work suggestion (docs/13 MATCH-10): once a week, after enough new disagreements,
 * one `tender_fit` AI call drafts an edit to the text the fit check scores against. It is only stored;
 * the operator applies or dismisses it.
 */
import { isWithinDeepSeekOffPeakUtc } from '../../shared/aiSchedule.js';
import type { FitProfileSuggestion } from '../../shared/tenderFit.js';
import {
  getAiProcessingWindowConfig,
  getFitEngine,
  getFitProfile,
  getFitSuggestionRecord,
  listFitDisagreements,
  planFitCall,
  resetFitChecks,
  setFitProfile,
  setFitSuggestionRecord
} from '../db/index.js';
import {
  buildTunePrompt,
  countNewDisagreements,
  isTuneWeekOver,
  parseTuneReply,
  TUNE_MAX_DISAGREEMENTS,
  TUNE_MIN_NEW_DISAGREEMENTS
} from '../domain/fitProfileTuner.js';
import { defaultNetworkMonitor, type NetworkMonitor } from './networkMonitor.js';
import { callTextAiCompletion } from './textAiClient.js';

/** A call that got no answer is tried again after this long, not on every scheduler tick. */
const TUNE_FAILURE_BACKOFF_MS = 6 * 60 * 60 * 1000;

export type FitTuneOutcome =
  | 'suggested'
  | 'unchanged'
  | 'failed'
  | 'off'
  | 'not_connected'
  | 'not_due'
  | 'too_few'
  | 'waiting_for_offpeak'
  | 'backing_off'
  | 'offline'
  | 'busy';

let running = false;
let retryAfterMs = 0;

export function resetFitTuneStateForTests(): void {
  running = false;
  retryAfterMs = 0;
}

export async function runFitProfileTuneUp(
  options: { nowMs?: number; networkMonitor?: NetworkMonitor } = {}
): Promise<FitTuneOutcome> {
  const nowMs = options.nowMs ?? Date.now();
  const engine = getFitEngine();
  if (engine.state !== 'ok') return engine.state;
  const lastAsked = getFitSuggestionRecord()?.created_at ?? null;
  if (!isTuneWeekOver(lastAsked, nowMs)) return 'not_due';
  const { items } = listFitDisagreements({ limit: 200, excludeBulk: true });
  if (countNewDisagreements(items, lastAsked) < TUNE_MIN_NEW_DISAGREEMENTS) return 'too_few';
  // The same AI processing window as the fit check.
  const plan = planFitCall(engine, isWithinDeepSeekOffPeakUtc(nowMs), getAiProcessingWindowConfig(), nowMs);
  if (!plan.allowed) return 'waiting_for_offpeak';
  if (nowMs < retryAfterMs) return 'backing_off';
  if (running) return 'busy';
  running = true;
  try {
    if (options.networkMonitor || !process.env.VITEST) {
      const monitor = options.networkMonitor ?? defaultNetworkMonitor;
      if (!monitor.canRunLightTask(await monitor.checkHealth())) return 'offline';
    }
    const profile = getFitProfile();
    const sent = items.slice(0, TUNE_MAX_DISAGREEMENTS);
    const prompt = buildTunePrompt(profile, sent);
    const raw = await callTextAiCompletion({
      systemPrompt: prompt.system,
      userPrompt: prompt.user,
      jsonMode: true,
      temperature: 0, // not sent to Claude
      maxTokens: 2048,
      timeoutMs: 90_000,
      privacyClass: 'public_tender',
      toolId: 'tender_fit',
      models: plan.useMain ? [engine.model] : [],
      noFallback: !plan.useBackup,
      disableThinking: true
    });
    if (!raw) {
      retryAfterMs = Math.max(nowMs, Date.now()) + TUNE_FAILURE_BACKOFF_MS;
      return 'failed';
    }
    const reply = parseTuneReply(raw, profile);
    // A text the operator changed during the call would be overwritten by a suggestion based on the old one.
    const suggestion = reply && reply !== 'unchanged' && getFitProfile() === profile ? reply : null;
    // Every answered call starts a new week, so an unhelpful reply is not asked for again at once.
    setFitSuggestionRecord({
      text: suggestion?.text ?? null,
      reasons: suggestion?.reasons ?? [],
      created_at: new Date(nowMs).toISOString(),
      based_on_decision_count: sent.length
    });
    if (suggestion) return 'suggested';
    return reply === null ? 'failed' : 'unchanged';
  } finally {
    running = false;
  }
}

export function getFitProfileSuggestion(): FitProfileSuggestion | null {
  const record = getFitSuggestionRecord();
  return record?.text ? { ...record, text: record.text } : null;
}

/** Drops the pending suggestion but keeps when the AI was asked, so the next one still waits a week. */
export function discardFitProfileSuggestion(): void {
  const record = getFitSuggestionRecord();
  if (record?.text) setFitSuggestionRecord({ ...record, text: null, reasons: [] });
}

/**
 * "Use this": saves the suggested text and marks everything open for a fresh score. `createdAt` names the
 * suggestion the operator saw; false (nothing saved) when it is no longer the pending one.
 */
export function applyFitProfileSuggestion(createdAt: string): boolean {
  const suggestion = getFitProfileSuggestion();
  if (!suggestion || suggestion.created_at !== createdAt) return false;
  setFitProfile(suggestion.text);
  discardFitProfileSuggestion();
  resetFitChecks();
  return true;
}
