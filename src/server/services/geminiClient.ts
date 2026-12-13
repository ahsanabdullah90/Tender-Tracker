import { GoogleGenAI } from '@google/genai';
import { GEMINI_CANDIDATE_MODELS } from '../../shared/aiTools.js';
import { asErrorLike } from '../../shared/errors.js';
import { getGeminiConfig, isDailySpendCapReached, recordAiUsage } from '../db/index.js';
import {
  clearTextAiCooldownScope,
  GEMINI_COOLDOWN_SCOPE,
  isTextAiModelInCooldown,
  OVERLOAD_COOLDOWN_MS,
  QUOTA_COOLDOWN_MS,
  rateLimitCooldownMs,
  redactSecrets,
  setTextAiModelCooldown
} from './textAiState.js';

/**
 * Validated production models ordered by latency, availability, and capability.
 * Live benchmark verified:
 * 1. gemini-flash-lite-latest (fastest response ~2.0s)
 * 2. gemini-3.1-flash-lite (fast secondary lite ~2.6s)
 * 3. gemini-3.5-flash (high quality multimodal ~3.9s)
 */
export const CANDIDATE_MODELS: string[] = [...GEMINI_CANDIDATE_MODELS];

/** Models tried in order: the model chosen on the Gemini connection (`gemini_model`) first, then the list above. */
export function getGeminiCandidateModels(): string[] {
  const preferred = getGeminiConfig().model;
  return preferred ? [preferred, ...CANDIDATE_MODELS.filter(m => m !== preferred)] : [...CANDIDATE_MODELS];
}

/** True when this Gemini model is resting after a 429 or 503. */
export function isGeminiModelCoolingDown(model: string): boolean {
  return isTextAiModelInCooldown(model, GEMINI_COOLDOWN_SCOPE);
}

/**
 * Gemini puts its wait in the error body ("retryDelay": "37s"). A per-minute limit rests the model for
 * that wait (30 s to 30 min); a daily quota, or a 429 that names no wait, rests it for 30 minutes (AI-12).
 */
export function geminiRateLimitCooldownMs(message: string): number {
  const delay = /retryDelay"?\s*[:=]\s*"?(\d+(?:\.\d+)?)s/i.exec(message);
  return rateLimitCooldownMs(delay ? Number(delay[1]) * 1000 : QUOTA_COOLDOWN_MS, message);
}

export function resetModelCooldownsForTests(): void {
  clearTextAiCooldownScope(GEMINI_COOLDOWN_SCOPE);
}

/** Status-or-code and message of a provider error, without assuming its shape. */
function providerErrorInfo(err: unknown): { status: unknown; msg: string } {
  if (!err || typeof err !== 'object') return { status: undefined, msg: String(err || '') };
  const e = err as { status?: unknown; code?: unknown; message?: unknown };
  return { status: e.status ?? e.code, msg: String(e.message || err || '') };
}

function isQuotaExhaustedError(err: unknown): boolean {
  const { status, msg } = providerErrorInfo(err);
  if (status === 429) return true;
  return /\b429\b|RESOURCE_EXHAUSTED|quota\s+exceeded/i.test(msg);
}

function isTransientOverloadError(err: unknown): boolean {
  const { status, msg } = providerErrorInfo(err);
  if (status === 503 || status === 504) return true;
  return /\b50[34]\b|UNAVAILABLE|DEADLINE_EXCEEDED|Service Unavailable/i.test(msg);
}

let cachedClient: { key: string; client: GoogleGenAI } | null = null;

export function getAiClient(apiKey: string): GoogleGenAI {
  if (cachedClient && cachedClient.key === apiKey) {
    return cachedClient.client;
  }
  clearTextAiCooldownScope(GEMINI_COOLDOWN_SCOPE);
  const client = new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: 45000,
      retryOptions: {
        attempts: 1
      }
    }
  });
  cachedClient = { key: apiKey, client };
  return client;
}

/**
 * Tries each model in order (skipping models in cooldown) and returns the first non-empty text.
 * `models` defaults to `getGeminiCandidateModels()`; callers that only need a cheap model (keyword
 * suggestions) pass a shorter Flash-Lite list so they never fall through to pricier models.
 * `onError` receives a short, key-free reason for each failed model (connection Test button).
 */
export async function generateWithFallback(
  ai: GoogleGenAI,
  params: Omit<Parameters<GoogleGenAI['models']['generateContent']>[0], 'model'>,
  models: readonly string[] = getGeminiCandidateModels(),
  onError?: (message: string) => void,
  opts?: { toolId?: string; isTestProbe?: boolean; signal?: AbortSignal }
): Promise<string | null> {
  if (opts?.signal?.aborted) return null;
  if (!opts?.isTestProbe && isDailySpendCapReached()) {
    console.warn('[Gemini] Daily AI spend cap reached; skipping call.');
    return null;
  }
  const activeModels = models.filter(m => !isGeminiModelCoolingDown(m));
  if (activeModels.length === 0) {
    console.warn('[Gemini] All candidate models are currently in quota/overload cooldown; skipping request.');
    return null;
  }

  let lastErr: unknown = null;
  for (let i = 0; i < activeModels.length; i++) {
    if (opts?.signal?.aborted) return null;
    const model = activeModels[i];
    try {
      const response = await ai.models.generateContent({
        ...params,
        config: opts?.signal ? { ...params.config, abortSignal: opts.signal } : params.config,
        model
      });
      if (response?.text && response.text.trim()) {
        if (!opts?.isTestProbe) {
          const meta = response.usageMetadata;
          const promptTokens = Math.max(0, meta?.promptTokenCount ?? 0);
          const cacheHitTokens = Math.min(promptTokens, Math.max(0, meta?.cachedContentTokenCount ?? 0));
          const completionTokens = Math.max(0, meta?.candidatesTokenCount ?? 0);
          recordAiUsage({
            toolId: opts?.toolId ?? 'gemini',
            provider: 'gemini',
            model,
            promptTokens,
            cacheHitTokens,
            completionTokens
          });
        }
        return response.text;
      }
    } catch (errCaught) {
      if (opts?.signal?.aborted) return null;
      const err = asErrorLike(errCaught);
      lastErr = err;
      onError?.(
        `${model}: ${redactSecrets(String(err?.message || err))
          .replace(/\s+/g, ' ')
          .slice(0, 240)}`
      );
      if (isQuotaExhaustedError(err)) {
        const ms = geminiRateLimitCooldownMs(String(err?.message || err));
        setTextAiModelCooldown(model, ms, GEMINI_COOLDOWN_SCOPE);
        console.warn(
          `[Gemini] Model ${model} rate limited (429); cooling down for ${Math.round(ms / 1000)}s:`,
          err?.message || err
        );
      } else if (isTransientOverloadError(err)) {
        setTextAiModelCooldown(model, OVERLOAD_COOLDOWN_MS, GEMINI_COOLDOWN_SCOPE);
        console.warn(`[Gemini] Model ${model} overloaded (503/504); cooling down for 60s:`, err?.message || err);
      } else {
        console.warn(`[Gemini] Model ${model} generation attempt failed:`, err?.message || err);
      }
      // Brief pause before trying fallback model if rate-limited or experiencing high demand
      if (i < activeModels.length - 1) {
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    }
  }
  if (lastErr) {
    console.warn(
      '[Gemini] All candidate models exhausted:',
      lastErr instanceof Error ? lastErr.message : String(lastErr)
    );
  }
  return null;
}

export function allGeminiModelsCoolingDown(): boolean {
  return getGeminiCandidateModels().every(isGeminiModelCoolingDown);
}
