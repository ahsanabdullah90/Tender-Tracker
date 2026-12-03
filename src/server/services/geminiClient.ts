import { GoogleGenAI } from '@google/genai';
import { asErrorLike } from '../../shared/errors.js';

/**
 * Validated production models ordered by latency, availability, and capability.
 * Live benchmark verified:
 * 1. gemini-flash-lite-latest (fastest response ~2.0s)
 * 2. gemini-3.1-flash-lite (fast secondary lite ~2.6s)
 * 3. gemini-3.5-flash (high quality multimodal ~3.9s)
 * 4. gemini-3.8-flash (comprehensive reasoning fallback)
 */
export const CANDIDATE_MODELS = [
  'gemini-flash-lite-latest',
  'gemini-3.1-flash-lite',
  'gemini-3.5-flash',
  'gemini-3.8-flash'
];

const QUOTA_COOLDOWN_MS = 30 * 60 * 1000;
const OVERLOAD_COOLDOWN_MS = 60 * 1000;
const modelCooldownUntil = new Map<string, number>();

export function resetModelCooldownsForTests(): void {
  modelCooldownUntil.clear();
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
  modelCooldownUntil.clear();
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
 * `models` defaults to `CANDIDATE_MODELS`; callers that only need a cheap model (keyword
 * suggestions) pass a shorter Flash-Lite list so they never fall through to pricier models.
 */
export async function generateWithFallback(
  ai: GoogleGenAI,
  params: Omit<Parameters<GoogleGenAI['models']['generateContent']>[0], 'model'>,
  models: readonly string[] = CANDIDATE_MODELS
): Promise<string | null> {
  const now = Date.now();
  const activeModels = models.filter(m => (modelCooldownUntil.get(m) ?? 0) <= now);
  if (activeModels.length === 0) {
    console.warn('[Gemini] All candidate models are currently in quota/overload cooldown; skipping request.');
    return null;
  }

  let lastErr: unknown = null;
  for (let i = 0; i < activeModels.length; i++) {
    const model = activeModels[i];
    try {
      const response = await ai.models.generateContent({
        ...params,
        model
      });
      if (response?.text && response.text.trim()) {
        return response.text;
      }
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      lastErr = err;
      if (isQuotaExhaustedError(err)) {
        modelCooldownUntil.set(model, Date.now() + QUOTA_COOLDOWN_MS);
        console.warn(`[Gemini] Model ${model} quota exhausted (429); cooling down for 30m:`, err?.message || err);
      } else if (isTransientOverloadError(err)) {
        modelCooldownUntil.set(model, Date.now() + OVERLOAD_COOLDOWN_MS);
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
  const now = Date.now();
  return CANDIDATE_MODELS.every(m => (modelCooldownUntil.get(m) ?? 0) > now);
}
