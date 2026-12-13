import type { AiToolProtocolMode } from '../../shared/aiTools.js';
import { getAnthropicWorkspaceId, getDeepSeekConfig, recordAiUsage } from '../db/index.js';

export type AiPrivacyClass = 'public_tender' | 'firm_private';
export type TextAiProtocol = 'openai' | 'anthropic';
export type TextAiFetchFn = (url: string, init: RequestInit) => Promise<Response>;

const ANTHROPIC_API_VERSION = '2023-06-01';

function isAnthropicHost(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === 'anthropic.com' || host.endsWith('.anthropic.com');
  } catch {
    /* not a URL: not Anthropic */
    return false;
  }
}

/**
 * Auth headers for an Anthropic `/v1/messages` (or `/v1/models`) request. Adds the saved
 * `anthropic-workspace-id` only when the request goes to anthropic.com, because keys that are not
 * scoped to a workspace are rejected without it.
 */
export function anthropicAuthHeaders(apiKey: string, baseUrl: string): Record<string, string> {
  const workspaceId = isAnthropicHost(baseUrl) ? getAnthropicWorkspaceId() : '';
  return {
    'x-api-key': apiKey,
    'anthropic-version': ANTHROPIC_API_VERSION,
    ...(workspaceId ? { 'anthropic-workspace-id': workspaceId } : {})
  };
}
export const OVERLOAD_COOLDOWN_MS = 60 * 1000;
export const QUOTA_COOLDOWN_MS = 30 * 60 * 1000;

const modelCooldowns = new Map<string, number>();
let customFetchFn: TextAiFetchFn | null = null;

/** Cooldown scope for Gemini models, so a Gemini model name never collides with another engine's (`gemini:<model>`). */
export const GEMINI_COOLDOWN_SCOPE = 'gemini';

function cooldownKey(model: string, scope?: string): string {
  const name = model.trim().toLowerCase();
  return name && scope ? `${scope}:${name}` : name;
}

export function setTextAiFetchForTests(fn: TextAiFetchFn | null): void {
  customFetchFn = fn;
}

export function getTextAiFetch(): TextAiFetchFn {
  return customFetchFn ?? fetch;
}

export function resetTextAiCooldownForTests(): void {
  modelCooldowns.clear();
}

export const MIN_RATE_LIMIT_COOLDOWN_MS = 30 * 1000;
/** A 429 that names no wait and no exhausted quota rests the model this long. */
export const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 2 * 60 * 1000;
const QUOTA_EXHAUSTED_PATTERN =
  /insufficient[\s_]+balance|credit balance|billing|exceeded your current quota|per\s*day|PerDay|daily limit/i;

/** Seconds (`"20"`) or an HTTP date from a `retry-after` header, as milliseconds; null when absent or invalid. */
export function parseRetryAfterMs(header: string | null | undefined, nowMs: number = Date.now()): number | null {
  const value = header?.trim();
  if (!value) return null;
  if (/^\d+(\.\d+)?$/.test(value)) return Number(value) * 1000;
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - nowMs) : null;
}

/**
 * How long a rate-limited model rests (AI-12): 30 minutes only when the provider says the quota or
 * balance is used up; otherwise the provider's own wait (`retry-after`), kept between 30 seconds and
 * 30 minutes, or 2 minutes when it names none. A short burst in one feature no longer parks the model
 * for every feature for half an hour.
 */
export function rateLimitCooldownMs(retryAfterMs: number | null, errorText = ''): number {
  if (QUOTA_EXHAUSTED_PATTERN.test(errorText)) return QUOTA_COOLDOWN_MS;
  if (retryAfterMs === null) return DEFAULT_RATE_LIMIT_COOLDOWN_MS;
  return Math.min(QUOTA_COOLDOWN_MS, Math.max(MIN_RATE_LIMIT_COOLDOWN_MS, retryAfterMs));
}

/**
 * Rests `model` after an HTTP error: 429 by `rateLimitCooldownMs` (pass the response's `retry-after`
 * header and error text), 5xx for 60 seconds. Returns the cooldown in milliseconds.
 */
export function markTextAiModelCooldown(
  model: string,
  status: number,
  detail: { retryAfter?: string | null; errorText?: string } = {}
): number {
  const key = cooldownKey(model);
  if (!key) return 0;
  const duration =
    status === 429 ? rateLimitCooldownMs(parseRetryAfterMs(detail.retryAfter), detail.errorText) : OVERLOAD_COOLDOWN_MS;
  modelCooldowns.set(key, Date.now() + duration);
  return duration;
}

/** Rests `model` for an exact `ms` (used when the wait comes from the error body, as Gemini's does). */
export function setTextAiModelCooldown(model: string, ms: number, scope?: string): void {
  const key = cooldownKey(model, scope);
  if (key) modelCooldowns.set(key, Date.now() + ms);
}

/** Clears the cooldowns of one scope (a new Gemini key was saved), leaving other engines alone. */
export function clearTextAiCooldownScope(scope: string): void {
  const prefix = `${scope}:`;
  for (const key of modelCooldowns.keys()) if (key.startsWith(prefix)) modelCooldowns.delete(key);
}

export function isTextAiModelInCooldown(model: string, scope?: string): boolean {
  const key = cooldownKey(model, scope);
  if (!key) return false;
  const until = modelCooldowns.get(key);
  if (!until) return false;
  if (Date.now() >= until) {
    modelCooldowns.delete(key);
    return false;
  }
  return true;
}

/**
 * Checks whether `model` (or the default Text AI model when omitted) is currently cooling down.
 */
export function isTextAiInCooldown(model?: string): boolean {
  const target = model?.trim() || getDeepSeekConfig().model;
  return isTextAiModelInCooldown(target);
}

/**
 * Detects whether an endpoint uses Anthropic's native `/v1/messages` protocol or an
 * OpenAI-compatible `/chat/completions` endpoint (DeepSeek, OpenCode Go, OpenRouter, LiteLLM).
 */
export function detectTextAiProtocol(baseUrl: string, model?: string, override?: AiToolProtocolMode): TextAiProtocol {
  if (override === 'anthropic' || override === 'openai') {
    return override;
  }
  const normalizedUrl = (baseUrl || '').trim().toLowerCase();
  if (normalizedUrl.includes('anthropic.com')) {
    return 'anthropic';
  }
  if (!normalizedUrl && (model || '').trim().toLowerCase().startsWith('claude-')) {
    return 'anthropic';
  }
  return 'openai';
}

/**
 * Claude 5-family models think before answering (thinking cannot be turned off) and reject non-default
 * `temperature`/`top_p`/`top_k`, so Anthropic requests never send sampling settings, give the reply at
 * least this many tokens, and set a low effort on those models to keep calls cheap.
 */
const ANTHROPIC_MIN_MAX_TOKENS = 1024;
const CLAUDE_EFFORT_MODEL_RX = /^claude-(?:opus|sonnet|haiku|fable|mythos)-5(?:[-.]|$)/i;

export type AnthropicEffort = 'low' | 'medium' | 'high';

/** Shared fields of every Anthropic `/v1/messages` body: model, max_tokens floor and effort (5-family only). */
export function anthropicRequestBase(
  model: string,
  maxTokens: number | undefined,
  effort: AnthropicEffort = 'low'
): Record<string, unknown> {
  const requested = typeof maxTokens === 'number' && maxTokens > 0 ? maxTokens : 4096;
  return {
    model,
    max_tokens: Math.max(requested, ANTHROPIC_MIN_MAX_TOKENS),
    ...(CLAUDE_EFFORT_MODEL_RX.test(model.trim()) ? { output_config: { effort } } : {})
  };
}

/** Joins the `text` blocks of an Anthropic reply; `thinking` and other blocks are ignored. */
export function anthropicReplyText(payload: { content?: Array<{ type?: string; text?: string }> } | null): string {
  return (payload?.content || [])
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text!)
    .join('\n')
    .trim();
}

const KEY_LIKE_RX = /\b(?:sk-(?:ant-)?|AIza)[A-Za-z0-9_-]{6,}/g;

/** Removes the API key (and anything that looks like one) from text shown to the operator. */
export function redactSecrets(text: string, apiKey?: string | null): string {
  let out = text;
  if (apiKey && apiKey.length >= 6) out = out.split(apiKey).join('[key]');
  return out.replace(KEY_LIKE_RX, '[key]');
}

/**
 * Short reason for a rejected provider request: `HTTP <status>: <provider message>`. Reads the error body
 * (`{"error":{"message":…}}` for Anthropic and OpenAI-style APIs), truncates it, and never includes the key.
 */
export async function describeProviderError(res: Response, apiKey?: string | null): Promise<string> {
  let detail = '';
  try {
    const raw = (await res.text()).slice(0, 4000);
    try {
      const parsed = JSON.parse(raw) as { error?: { message?: unknown } | string; message?: unknown };
      const err = parsed?.error;
      const message = typeof err === 'string' ? err : (err?.message ?? parsed?.message);
      detail = typeof message === 'string' ? message : '';
    } catch {
      /* not JSON: use the text body */
      detail = raw;
    }
  } catch {
    /* body unreadable: the status alone is the reason */
  }
  detail = redactSecrets(detail.replace(/\s+/g, ' ').trim(), apiKey).slice(0, 240);
  return `HTTP ${res.status}${detail ? `: ${detail}` : ''}`;
}

export function buildAnthropicMessagesEndpoint(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (clean.endsWith('/messages')) return clean;
  if (clean.endsWith('/v1')) return `${clean}/messages`;
  return `${clean}/v1/messages`;
}

export function buildOpenAiEndpoint(baseUrl: string, suffix: '/chat/completions' | '/models'): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (clean.endsWith(suffix)) return clean;
  return `${clean}${suffix}`;
}

export interface AnthropicUsagePayload {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

export interface OpenAiUsagePayload {
  prompt_tokens?: number;
  prompt_cache_hit_tokens?: number;
  prompt_cache_miss_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
  completion_tokens?: number;
}

export interface ExtractedAiUsage {
  promptTokens: number;
  cacheHitTokens: number;
  completionTokens: number;
}

/** Normalizes Anthropic token usage and records telemetry unless `skipRecord` is true. */
export function extractAndRecordAnthropicUsage(
  toolId: string,
  model: string,
  usage: AnthropicUsagePayload | undefined,
  skipRecord: boolean
): ExtractedAiUsage | undefined {
  const cacheHitTokens = Math.max(0, usage?.cache_read_input_tokens ?? 0);
  const cacheCreationTokens = Math.max(0, usage?.cache_creation_input_tokens ?? 0);
  const uncachedInput = Math.max(0, (usage?.input_tokens ?? 0) + cacheCreationTokens);
  const promptTokens = uncachedInput + cacheHitTokens;
  const completionTokens = Math.max(0, usage?.output_tokens ?? 0);
  if (!skipRecord) {
    recordAiUsage({
      toolId,
      provider: 'anthropic',
      model,
      promptTokens,
      cacheHitTokens,
      cacheMissTokens: uncachedInput,
      cacheCreationTokens,
      completionTokens
    });
  }
  return usage ? { promptTokens, cacheHitTokens, completionTokens } : undefined;
}

/** Normalizes OpenAI-compatible token usage and records telemetry unless `skipRecord` is true. */
export function extractAndRecordOpenAiUsage(
  toolId: string,
  model: string,
  usage: OpenAiUsagePayload | undefined,
  skipRecord: boolean
): ExtractedAiUsage | undefined {
  const promptTokens = Math.max(0, usage?.prompt_tokens ?? 0);
  const rawCacheHit = usage?.prompt_cache_hit_tokens ?? usage?.prompt_tokens_details?.cached_tokens ?? 0;
  const cacheHitTokens = Math.min(promptTokens, Math.max(0, rawCacheHit));
  const cacheMissTokens =
    usage?.prompt_cache_miss_tokens !== undefined
      ? Math.max(0, usage.prompt_cache_miss_tokens)
      : Math.max(0, promptTokens - cacheHitTokens);
  const completionTokens = Math.max(0, usage?.completion_tokens ?? 0);
  if (!skipRecord) {
    recordAiUsage({
      toolId,
      provider: 'openai',
      model,
      promptTokens,
      cacheHitTokens,
      cacheMissTokens,
      completionTokens
    });
  }
  return usage ? { promptTokens, cacheHitTokens, completionTokens } : undefined;
}
