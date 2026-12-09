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
import type { AiSpendRow, AiUsageAggregateRow, AiUsageModelRow, AiUsageToolRow, CountRow } from '../rowTypes.js';
import { getAiDailySpendCapUsd } from './aiConfigRepo.js';

export { isWithinDeepSeekOffPeakUtc };

interface ModelPricingPerMillion {
  cacheMissInputUsd: number;
  cacheHitInputUsd: number;
  cacheCreationInputUsd?: number;
  outputUsd: number;
  supportsOffPeakHalfPrice: boolean;
}

function getModelPricing(model: string): ModelPricingPerMillion {
  const m = (model || '').toLowerCase();
  if (m.includes('deepseek-v4-pro') || m.includes('deepseek-reasoner')) {
    return { cacheMissInputUsd: 1.32, cacheHitInputUsd: 0.044, outputUsd: 3.96, supportsOffPeakHalfPrice: true };
  }
  if (m.includes('deepseek')) {
    return { cacheMissInputUsd: 0.3, cacheHitInputUsd: 0.006, outputUsd: 1.2, supportsOffPeakHalfPrice: true };
  }
  if (m.includes('claude') && m.includes('haiku')) {
    return {
      cacheMissInputUsd: 0.8,
      cacheHitInputUsd: 0.08,
      cacheCreationInputUsd: 1.0,
      outputUsd: 4.0,
      supportsOffPeakHalfPrice: false
    };
  }
  if (m.includes('claude') && m.includes('opus')) {
    return {
      cacheMissInputUsd: 15.0,
      cacheHitInputUsd: 1.5,
      cacheCreationInputUsd: 18.75,
      outputUsd: 75.0,
      supportsOffPeakHalfPrice: false
    };
  }
  if (m.includes('claude')) {
    return {
      cacheMissInputUsd: 3.0,
      cacheHitInputUsd: 0.3,
      cacheCreationInputUsd: 3.75,
      outputUsd: 15.0,
      supportsOffPeakHalfPrice: false
    };
  }
  if (m.includes('gemini')) {
    return { cacheMissInputUsd: 0.1, cacheHitInputUsd: 0.025, outputUsd: 0.4, supportsOffPeakHalfPrice: false };
  }
  return { cacheMissInputUsd: 0.25, cacheHitInputUsd: 0.05, outputUsd: 0.75, supportsOffPeakHalfPrice: false };
}

/**
 * Estimates the USD cost of a single LLM call from input/cache-hit/output token counts
 * and optional DeepSeek off-peak 50% discount.
 */
export function estimateAiCallCostUsd(params: {
  model: string;
  promptTokens: number;
  cacheHitTokens: number;
  cacheCreationTokens?: number;
  completionTokens: number;
  isOffPeakUtc?: boolean;
}): number {
  const pricing = getModelPricing(params.model);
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

  const rawUsd =
    ((cacheMiss - cacheCreate) * pricing.cacheMissInputUsd +
      cacheCreate * (pricing.cacheCreationInputUsd ?? pricing.cacheMissInputUsd) +
      cacheHit * pricing.cacheHitInputUsd +
      completionTokens * pricing.outputUsd) /
    1_000_000;
  const multiplier = pricing.supportsOffPeakHalfPrice && params.isOffPeakUtc ? 0.5 : 1;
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
      isOffPeakUtc: isWithinDeepSeekOffPeakUtc(nowMs)
    });

    db.prepare(
      `
      INSERT INTO ai_usage_logs (
        id, pkt_date, tool_id, provider, model, prompt_tokens, cache_hit_tokens,
        cache_miss_tokens, completion_tokens, estimated_cost_usd
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
      estimatedCostUsd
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

export function isDailySpendCapReached(pktDate: string = getPktDateKey()): boolean {
  const cap = getAiDailySpendCapUsd();
  if (!(cap > 0)) return false;
  return getTodayAiSpendUsd(pktDate) >= cap;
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
  const countRow = db.prepare('SELECT COUNT(*) AS c FROM ai_usage_logs WHERE pkt_date < ?').get(cutoffDate) as
    CountRow | undefined;
  const toDelete = countRow?.c ?? 0;
  if (toDelete > 0) {
    db.prepare('DELETE FROM ai_usage_logs WHERE pkt_date < ?').run(cutoffDate);
  }
  return toDelete;
}
