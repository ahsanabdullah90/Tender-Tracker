import crypto from 'crypto';
import { isWithinDeepSeekOffPeakUtc } from '../../../shared/aiSchedule.js';
import type {
  AiUsageBucket,
  AiUsageModelBreakdown,
  AiUsageSummary,
  AiUsageToolBreakdown
} from '../../../shared/aiUsageTypes.js';
import { reportIgnoredError } from '../../../shared/errors.js';
import { getPktDateKey, PKT_OFFSET_MS } from '../../../shared/pktDate.js';
import { db } from '../connection.js';
import { currentProfileId } from '../profileContext.js';
import type { AiSpendRow, AiUsageAggregateRow, AiUsageModelRow, AiUsageToolRow } from '../rowTypes.js';
import { getAiDailySpendCapUsd } from './aiConfigRepo.js';
import { getAppSetting } from './appSettingsRepo.js';
import { getModelPricing, isClaudeModelId } from '../../../shared/aiTools.js';

export { isWithinDeepSeekOffPeakUtc };

/**
 * Estimates the USD cost of a single LLM call from input/cache-hit/output token counts
 * (`promptTokens` is all input, incl. cache reads and writes), the price table in
 * `shared/aiTools.ts`, Claude Haiku's long-prompt step and DeepSeek's off-peak 50% discount.
 */
export function estimateAiCallCostUsd(params: {
  model: string;
  promptTokens: number;
  cacheHitTokens: number;
  cacheCreationTokens?: number;
  completionTokens: number;
  isOffPeakUtc?: boolean;
  geminiPaidTier?: boolean;
}): number {
  const base = getModelPricing(params.model, { geminiPaidTier: params.geminiPaidTier });
  const promptTokens = Math.max(0, Number.isFinite(params.promptTokens) ? params.promptTokens : 0);
  const cacheHit = Math.min(
    promptTokens,
    Math.max(0, Number.isFinite(params.cacheHitTokens) ? params.cacheHitTokens : 0)
  );
  const cacheMiss = Math.max(0, promptTokens - cacheHit);
  const cacheCreate = Math.min(
    cacheMiss,
    Math.max(0, Number.isFinite(params.cacheCreationTokens) ? params.cacheCreationTokens! : 0)
  );
  const completionTokens = Math.max(0, Number.isFinite(params.completionTokens) ? params.completionTokens : 0);
  const pricing = base.longContext && promptTokens > base.longContext.minInputTokens ? base.longContext : base;

  const rawUsd =
    ((cacheMiss - cacheCreate) * pricing.inputUsd +
      cacheCreate * (pricing.cacheWriteUsd ?? pricing.inputUsd) +
      cacheHit * pricing.cacheHitUsd +
      completionTokens * pricing.outputUsd) /
    1_000_000;
  const multiplier = base.offPeakHalfPrice && params.isOffPeakUtc ? 0.5 : 1;
  return Number((rawUsd * multiplier).toFixed(6));
}

export interface RecordAiUsageInput {
  toolId: string;
  provider: string;
  model: string;
  promptTokens?: number;
  cacheHitTokens?: number;
  cacheMissTokens?: number;
  cacheCreationTokens?: number;
  completionTokens?: number;
  pktDate?: string;
  nowMs?: number;
}

/**
 * Persists one AI call's token counts, cache hits, and estimated cost into `ai_usage_logs`.
 * Failures are reported non-fatally so telemetry never breaks AI requests.
 */
export function recordAiUsage(entry: RecordAiUsageInput): void {
  try {
    const nowMs = entry.nowMs ?? Date.now();
    const pktDate = entry.pktDate || getPktDateKey(nowMs);
    const promptTokens = Math.max(0, Math.round(entry.promptTokens ?? 0));
    const cacheHitTokens = Math.min(promptTokens, Math.max(0, Math.round(entry.cacheHitTokens ?? 0)));
    const cacheMissTokens =
      entry.cacheMissTokens !== undefined
        ? Math.max(0, Math.round(entry.cacheMissTokens))
        : Math.max(0, promptTokens - cacheHitTokens);
    const completionTokens = Math.max(0, Math.round(entry.completionTokens ?? 0));
    const estimatedCostUsd = estimateAiCallCostUsd({
      model: entry.model,
      promptTokens,
      cacheHitTokens,
      cacheCreationTokens: entry.cacheCreationTokens,
      completionTokens,
      isOffPeakUtc: isWithinDeepSeekOffPeakUtc(nowMs),
      geminiPaidTier: getAppSetting('gemini_paid_tier') === 'true'
    });

    db.prepare(
      `
      INSERT INTO ai_usage_logs (
        id, pkt_date, tool_id, provider, model, prompt_tokens, cache_hit_tokens,
        cache_miss_tokens, completion_tokens, estimated_cost_usd, profile_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `
    ).run(
      crypto.randomUUID(),
      pktDate,
      (entry.toolId || 'text_ai').slice(0, 64),
      (entry.provider || 'openai').slice(0, 32),
      (entry.model || 'unknown').slice(0, 160),
      promptTokens,
      cacheHitTokens,
      cacheMissTokens,
      completionTokens,
      estimatedCostUsd,
      // Only the fit check is counted per profile (P-2c); other tools are shared work.
      entry.toolId === 'tender_fit' ? currentProfileId() : null
    );
  } catch (err) {
    reportIgnoredError('AiUsage', err);
  }
}

export function getTodayAiSpendUsd(pktDate: string = getPktDateKey()): number {
  const row = db
    .prepare('SELECT COALESCE(SUM(estimated_cost_usd), 0) AS spend FROM ai_usage_logs WHERE pkt_date = ?')
    .get(pktDate) as AiSpendRow | undefined;
  return Number((row?.spend ?? 0).toFixed(6));
}

/**
 * Today's fit-check spend of every profile that has any (P-4a): rows are tagged with the profile the check ran for
 * (`profile_id`, P-2c). A profile with no spend today is not listed; the caller fills those in with zero.
 */
export function getTodayFitSpendByProfile(pktDate: string = getPktDateKey()): Map<string, number> {
  const rows = db
    .prepare(
      `SELECT profile_id, COALESCE(SUM(estimated_cost_usd), 0) AS spend FROM ai_usage_logs
       WHERE pkt_date = ? AND tool_id = 'tender_fit' AND profile_id IS NOT NULL GROUP BY profile_id`
    )
    .all(pktDate) as { profile_id: string; spend: number }[];
  return new Map(rows.map(r => [r.profile_id, Number(r.spend.toFixed(6))]));
}

/** Today's spend that counts toward the daily cap: everything except Claude, which has no cap (F2-25). */
export function getTodayCappedSpendUsd(pktDate: string = getPktDateKey()): number {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(estimated_cost_usd), 0) AS spend FROM ai_usage_logs WHERE pkt_date = ? AND LOWER(model) NOT LIKE 'claude-%'`
    )
    .get(pktDate) as AiSpendRow | undefined;
  return Number((row?.spend ?? 0).toFixed(6));
}

/** True when DeepSeek and Gemini have used today's cap; a Claude model is never held back by it. */
export function isDailySpendCapReached(model?: string | null, pktDate: string = getPktDateKey()): boolean {
  if (isClaudeModelId(model)) return false;
  const cap = getAiDailySpendCapUsd();
  if (!(cap > 0)) return false;
  return getTodayCappedSpendUsd(pktDate) >= cap;
}

function toBucket(row: AiUsageAggregateRow | undefined): AiUsageBucket {
  const calls = row?.calls ?? 0;
  const promptTokens = row?.prompt_tokens ?? 0;
  const cacheHitTokens = row?.cache_hit_tokens ?? 0;
  const cacheMissTokens = row?.cache_miss_tokens ?? 0;
  const completionTokens = row?.completion_tokens ?? 0;
  const cacheHitRatePct = promptTokens > 0 ? Number(((cacheHitTokens / promptTokens) * 100).toFixed(1)) : 0;
  const estimatedCostUsd = Number((row?.estimated_cost_usd ?? 0).toFixed(6));
  return {
    calls,
    promptTokens,
    cacheHitTokens,
    cacheMissTokens,
    completionTokens,
    cacheHitRatePct,
    estimatedCostUsd
  };
}

function shiftPktDate(pktDate: string, deltaDays: number): string {
  const baseMs = Date.parse(`${pktDate}T12:00:00+05:00`);
  if (!Number.isFinite(baseMs)) return pktDate;
  return new Date(baseMs + deltaDays * 86_400_000 + PKT_OFFSET_MS).toISOString().slice(0, 10);
}

/** Returns aggregated AI token, prompt-cache hit rate, and estimated spend telemetry. */
export function getAiUsageSummary(days: number = 30, pktDate: string = getPktDateKey()): AiUsageSummary {
  const cleanDays = Math.max(1, Math.min(365, Math.round(days)));
  const cutoffDate = shiftPktDate(pktDate, -(cleanDays - 1));

  const todayRow = db
    .prepare(
      `
      SELECT
        COUNT(*) AS calls,
        COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
        COALESCE(SUM(cache_hit_tokens), 0) AS cache_hit_tokens,
        COALESCE(SUM(cache_miss_tokens), 0) AS cache_miss_tokens,
        COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
        COALESCE(SUM(estimated_cost_usd), 0) AS estimated_cost_usd
      FROM ai_usage_logs
      WHERE pkt_date = ?
    `
    )
    .get(pktDate) as AiUsageAggregateRow | undefined;

  const periodRow = db
    .prepare(
      `
      SELECT
        COUNT(*) AS calls,
        COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
        COALESCE(SUM(cache_hit_tokens), 0) AS cache_hit_tokens,
        COALESCE(SUM(cache_miss_tokens), 0) AS cache_miss_tokens,
        COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
        COALESCE(SUM(estimated_cost_usd), 0) AS estimated_cost_usd
      FROM ai_usage_logs
      WHERE pkt_date >= ?
    `
    )
    .get(cutoffDate) as AiUsageAggregateRow | undefined;

  const toolRows = db
    .prepare(
      `
      SELECT
        tool_id,
        COUNT(*) AS calls,
        COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
        COALESCE(SUM(cache_hit_tokens), 0) AS cache_hit_tokens,
        COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
        COALESCE(SUM(estimated_cost_usd), 0) AS estimated_cost_usd
      FROM ai_usage_logs
      WHERE pkt_date >= ?
      GROUP BY tool_id
      ORDER BY estimated_cost_usd DESC, calls DESC
    `
    )
    .all(cutoffDate) as AiUsageToolRow[];

  const modelRows = db
    .prepare(
      `
      SELECT
        model,
        COUNT(*) AS calls,
        COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
        COALESCE(SUM(cache_hit_tokens), 0) AS cache_hit_tokens,
        COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
        COALESCE(SUM(estimated_cost_usd), 0) AS estimated_cost_usd
      FROM ai_usage_logs
      WHERE pkt_date >= ?
      GROUP BY model
      ORDER BY estimated_cost_usd DESC, calls DESC
    `
    )
    .all(cutoffDate) as AiUsageModelRow[];

  const byTool: AiUsageToolBreakdown[] = toolRows.map(r => ({
    toolId: r.tool_id,
    calls: r.calls,
    promptTokens: r.prompt_tokens,
    cacheHitTokens: r.cache_hit_tokens,
    completionTokens: r.completion_tokens,
    estimatedCostUsd: Number(r.estimated_cost_usd.toFixed(6))
  }));

  const byModel: AiUsageModelBreakdown[] = modelRows.map(r => ({
    model: r.model,
    calls: r.calls,
    promptTokens: r.prompt_tokens,
    cacheHitTokens: r.cache_hit_tokens,
    completionTokens: r.completion_tokens,
    estimatedCostUsd: Number(r.estimated_cost_usd.toFixed(6))
  }));

  return {
    pktDate,
    days: cleanDays,
    today: toBucket(todayRow),
    period: toBucket(periodRow),
    byTool,
    byModel
  };
}

export function pruneOldAiUsageLogs(retentionDays: number = 90): number {
  const cleanDays = Math.max(1, Math.round(retentionDays));
  const cutoffDate = shiftPktDate(getPktDateKey(), -cleanDays);
  return db.prepare('DELETE FROM ai_usage_logs WHERE pkt_date < ?').run(cutoffDate).changes;
}
