import {
  getNextAiWindowOpenLabel,
  isAiProcessingWindowOpen,
  type AiProcessingWindow,
  type AiProcessingWindowMode
} from '../../shared/aiSchedule.js';
import { getPktDateKey } from '../../shared/pktDate.js';
import type { AiToolId } from '../../shared/aiTools.js';
import {
  getAiDailySpendCapUsd,
  getAiProcessingWindowConfig,
  getTodayAiSpendUsd,
  getTodayCappedSpendUsd,
  hasTextAiKeyForTool,
  isAiToolEnabled,
  isAiOffPeakBatchOnly,
  isAutoPrepareOnTrackEnabled,
  isDailySpendCapReached,
  isWithinDeepSeekOffPeakUtc,
  setAiDailySpendCapUsd,
  setAiOffPeakBatchOnly,
  setAiProcessingWindowConfig,
  resolveTextAiConfigForTool,
  setAutoPrepareOnTrackEnabled
} from '../db/index.js';
import { getAppSetting, setAppSetting } from '../db/repositories/systemRepo.js';

/**
 * Cost limits for document ingest (docs/13-ingestion-pipeline-plan.md, §3.2).
 *
 * Downloads and local text reading use no Gemini quota, so a scan is limited by TIME (how long
 * it may spend fetching documents before deferring the rest to the background queue) and by
 * file size. Only Gemini Vision calls (scanned documents/images) have a call budget: per scan,
 * and per day for the background worker.
 */

export const INGEST_DEFAULTS = {
  upfrontTimeBudgetSec: 300,
  maxFileMb: 60,
  visionCallsPerScan: 20,
  visionCallsPerDay: 100,
  aiTextCallsPerDay: 150,
  perTenderBudgetMs: 20000
};

export const UPFRONT_MAX_DOCS = 2;

function intSetting(key: string, fallback: number): number {
  const v = parseInt(getAppSetting(key) || '', 10);
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}

export interface ScanIngestBudget {
  deadlineMs: number;
  visionLeft: number;
  maxFileBytes: number;
  documentsDeferred: number;
  visionDeferred: number;
}

let activeBudget: ScanIngestBudget | null = null;

/** Starts a scan's budget. Outside a scan (tests, manual calls) no budget applies. */
export function beginScanBudget(): ScanIngestBudget {
  activeBudget = {
    deadlineMs: Date.now() + intSetting('ingest_upfront_time_budget_sec', INGEST_DEFAULTS.upfrontTimeBudgetSec) * 1000,
    visionLeft: intSetting('ingest_vision_calls_per_scan', INGEST_DEFAULTS.visionCallsPerScan),
    maxFileBytes: maxFileBytes(),
    documentsDeferred: 0,
    visionDeferred: 0
  };
  return activeBudget;
}

export function endScanBudget(): ScanIngestBudget | null {
  const finished = activeBudget;
  activeBudget = null;
  return finished;
}

export function getActiveScanBudget(): ScanIngestBudget | null {
  return activeBudget;
}

export function maxFileBytes(): number {
  return intSetting('ingest_max_file_mb', INGEST_DEFAULTS.maxFileMb) * 1024 * 1024;
}

/** True while the current scan may still fetch documents before inserting tenders. */
export function hasUpfrontTime(): boolean {
  return !activeBudget || Date.now() < activeBudget.deadlineMs;
}

export function noteDeferredDocuments(count: number): void {
  if (activeBudget && count > 0) activeBudget.documentsDeferred += count;
}

/** Spends one Vision call from the current scan's budget (or daily budget if outside a scan); false once used up. */
export function tryConsumeScanVision(): boolean {
  if (!activeBudget) return tryConsumeDailyVision();
  if (activeBudget.visionLeft <= 0) {
    activeBudget.visionDeferred++;
    return false;
  }
  if (!tryConsumeDailyVision()) {
    activeBudget.visionDeferred++;
    return false;
  }
  activeBudget.visionLeft--;
  return true;
}

function todayKey(): string {
  return `ingest_vision_calls_${getPktDateKey()}`; // PKT day
}

function todayAiTextKey(): string {
  return `ingest_ai_text_calls_${getPktDateKey()}`;
}

/**
 * Spends one Gemini text call (document cross-check, on-demand Analyze summary) from the daily
 * budget; false once it is used up (docs/16 C3).
 */
export function tryConsumeDailyAiText(model?: string): boolean {
  if (isDailySpendCapReached(model)) return false;
  const limit = intSetting('ingest_ai_text_calls_per_day', INGEST_DEFAULTS.aiTextCallsPerDay);
  const key = todayAiTextKey();
  const used = parseInt(getAppSetting(key) || '0', 10) || 0;
  if (used >= limit) return false;
  setAppSetting(key, String(used + 1));
  return true;
}

/**
 * The one gate before a routed text-AI call (AI-8): the feature switch (`switchToolId`, by default the
 * tool itself) is on, the tool reaches a connected text engine, and a call is left in today's AI-text
 * budget. The budget is spent only when the first two hold.
 */
export function tryStartAiTextCall(toolId: AiToolId, switchToolId: AiToolId = toolId): boolean {
  if (!isAiToolEnabled(switchToolId) || !hasTextAiKeyForTool(toolId)) return false;
  // A tool on Claude is not held back by the daily spend cap (F2-25).
  return tryConsumeDailyAiText(resolveTextAiConfigForTool(toolId).candidateModels[0]);
}

export function getDailyAiTextUsage(): { used: number; limit: number } {
  return {
    used: parseInt(getAppSetting(todayAiTextKey()) || '0', 10) || 0,
    limit: intSetting('ingest_ai_text_calls_per_day', INGEST_DEFAULTS.aiTextCallsPerDay)
  };
}

/** Spends one Vision call from the background worker's daily budget; false once it is used up. */
export function tryConsumeDailyVision(): boolean {
  if (isDailySpendCapReached()) return false;
  const limit = intSetting('ingest_vision_calls_per_day', INGEST_DEFAULTS.visionCallsPerDay);
  const key = todayKey();
  const used = parseInt(getAppSetting(key) || '0', 10) || 0;
  if (used >= limit) return false;
  setAppSetting(key, String(used + 1));
  return true;
}

export function getDailyVisionUsage(): { used: number; limit: number } {
  return {
    used: parseInt(getAppSetting(todayKey()) || '0', 10) || 0,
    limit: intSetting('ingest_vision_calls_per_day', INGEST_DEFAULTS.visionCallsPerDay)
  };
}

// AI keyword suggestions (Keywords tab, `keywordAssistant.ts`): on/off switch and their own daily cap.
const KEYWORD_ASSIST_ENABLED_KEY = 'ai_keyword_assist_enabled';
const KEYWORD_ASSIST_CALLS_PER_DAY_KEY = 'ai_keyword_calls_per_day';
const KEYWORD_ASSIST_DEFAULT_CALLS_PER_DAY = 30;
const todayKeywordKey = () => `ai_keyword_calls_${getPktDateKey()}`;

export function isKeywordAssistEnabled(): boolean {
  return getAppSetting(KEYWORD_ASSIST_ENABLED_KEY) !== 'false';
}

export function getDailyKeywordUsage(): { used: number; limit: number } {
  return {
    used: intSetting(todayKeywordKey(), 0),
    limit: intSetting(KEYWORD_ASSIST_CALLS_PER_DAY_KEY, KEYWORD_ASSIST_DEFAULT_CALLS_PER_DAY)
  };
}

/** Spends one keyword-suggestion call from its own daily cap and the shared AI-text cap; false once either is used up. */
export function tryConsumeDailyKeywordCall(): boolean {
  const { used, limit } = getDailyKeywordUsage();
  if (used >= limit) return false;
  if (!tryConsumeDailyAiText()) return false;
  setAppSetting(todayKeywordKey(), String(used + 1));
  return true;
}

export interface IngestBudgetSettings {
  upfrontTimeBudgetSec: number;
  maxFileMb: number;
  visionCallsPerScan: number;
  visionCallsPerDay: number;
  dailyVisionUsed: number;
  aiTextCallsPerDay: number;
  dailyAiTextUsed: number;
  keywordAssistEnabled: boolean;
  keywordCallsPerDay: number;
  dailyKeywordUsed: number;
  dailySpendCapUsd: number;
  dailySpendUsd: number;
  /** The part of today's spend that counts toward the cap: everything except Claude. */
  dailyCappedSpendUsd: number;
  offPeakBatchOnly: boolean;
  isOffPeakNow: boolean;
  autoPrepareOnTrack: boolean;
  processingWindowMode: AiProcessingWindowMode;
  processingWindows: AiProcessingWindow[];
  isProcessingWindowOpen: boolean;
  nextProcessingWindowLabel: string | null;
}

export function getIngestBudgetSettings(): IngestBudgetSettings {
  const daily = getDailyVisionUsage();
  const aiText = getDailyAiTextUsage();
  const keyword = getDailyKeywordUsage();
  const windowConfig = getAiProcessingWindowConfig();
  return {
    upfrontTimeBudgetSec: intSetting('ingest_upfront_time_budget_sec', INGEST_DEFAULTS.upfrontTimeBudgetSec),
    maxFileMb: intSetting('ingest_max_file_mb', INGEST_DEFAULTS.maxFileMb),
    visionCallsPerScan: intSetting('ingest_vision_calls_per_scan', INGEST_DEFAULTS.visionCallsPerScan),
    visionCallsPerDay: daily.limit,
    dailyVisionUsed: daily.used,
    aiTextCallsPerDay: aiText.limit,
    dailyAiTextUsed: aiText.used,
    keywordAssistEnabled: isKeywordAssistEnabled(),
    keywordCallsPerDay: keyword.limit,
    dailyKeywordUsed: keyword.used,
    dailySpendCapUsd: getAiDailySpendCapUsd(),
    dailySpendUsd: getTodayAiSpendUsd(),
    dailyCappedSpendUsd: getTodayCappedSpendUsd(),
    offPeakBatchOnly: isAiOffPeakBatchOnly(),
    isOffPeakNow: isWithinDeepSeekOffPeakUtc(),
    autoPrepareOnTrack: isAutoPrepareOnTrackEnabled(),
    processingWindowMode: windowConfig.mode,
    processingWindows: windowConfig.windows,
    isProcessingWindowOpen: isAiProcessingWindowOpen(windowConfig),
    nextProcessingWindowLabel: getNextAiWindowOpenLabel(windowConfig)
  };
}

export function updateIngestBudgetSettings(
  input: Partial<{
    upfrontTimeBudgetSec: number;
    maxFileMb: number;
    visionCallsPerScan: number;
    visionCallsPerDay: number;
    aiTextCallsPerDay: number;
    keywordAssistEnabled: boolean;
    keywordCallsPerDay: number;
    dailySpendCapUsd: number;
    offPeakBatchOnly: boolean;
    autoPrepareOnTrack: boolean;
    processingWindowMode: AiProcessingWindowMode;
    processingWindows: AiProcessingWindow[];
  }>
): IngestBudgetSettings {
  if (input.keywordAssistEnabled !== undefined) {
    setAppSetting(KEYWORD_ASSIST_ENABLED_KEY, input.keywordAssistEnabled ? 'true' : 'false');
  }
  if (input.keywordCallsPerDay !== undefined) {
    const val = Math.max(0, Math.min(500, Math.round(Number(input.keywordCallsPerDay))));
    if (Number.isFinite(val)) setAppSetting(KEYWORD_ASSIST_CALLS_PER_DAY_KEY, String(val));
  }
  if (input.aiTextCallsPerDay !== undefined) {
    const val = Math.max(0, Math.min(5000, Math.round(Number(input.aiTextCallsPerDay))));
    if (Number.isFinite(val)) setAppSetting('ingest_ai_text_calls_per_day', String(val));
  }
  if (input.upfrontTimeBudgetSec !== undefined) {
    const val = Math.max(0, Math.min(3600, Math.round(Number(input.upfrontTimeBudgetSec))));
    if (Number.isFinite(val)) setAppSetting('ingest_upfront_time_budget_sec', String(val));
  }
  if (input.maxFileMb !== undefined) {
    const val = Math.max(1, Math.min(200, Math.round(Number(input.maxFileMb))));
    if (Number.isFinite(val)) setAppSetting('ingest_max_file_mb', String(val));
  }
  if (input.visionCallsPerScan !== undefined) {
    const val = Math.max(0, Math.min(500, Math.round(Number(input.visionCallsPerScan))));
    if (Number.isFinite(val)) setAppSetting('ingest_vision_calls_per_scan', String(val));
  }
  if (input.visionCallsPerDay !== undefined) {
    const val = Math.max(0, Math.min(5000, Math.round(Number(input.visionCallsPerDay))));
    if (Number.isFinite(val)) setAppSetting('ingest_vision_calls_per_day', String(val));
  }
  if (input.dailySpendCapUsd !== undefined) {
    setAiDailySpendCapUsd(Number(input.dailySpendCapUsd));
  }
  if (input.processingWindowMode !== undefined || input.processingWindows !== undefined) {
    setAiProcessingWindowConfig({
      ...(input.processingWindowMode !== undefined ? { mode: input.processingWindowMode } : {}),
      ...(input.processingWindows !== undefined ? { windows: input.processingWindows } : {})
    });
  } else if (input.offPeakBatchOnly !== undefined) {
    setAiOffPeakBatchOnly(Boolean(input.offPeakBatchOnly));
  }
  if (input.autoPrepareOnTrack !== undefined) {
    setAutoPrepareOnTrackEnabled(Boolean(input.autoPrepareOnTrack));
  }
  return getIngestBudgetSettings();
}
