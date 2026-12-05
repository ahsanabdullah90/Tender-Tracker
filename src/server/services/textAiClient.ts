import { getDeepSeekConfig } from '../db/index.js';
import { asErrorLike } from '../../shared/errors.js';

export type AiPrivacyClass = 'public_tender' | 'firm_private';
export type TextAiProtocol = 'openai' | 'anthropic';

export interface TextAiConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
}

const ANTHROPIC_API_VERSION = '2023-06-01';

/**
 * Detects whether a configured Text AI endpoint uses Anthropic's native `/v1/messages`
 * protocol or an OpenAI-compatible `/chat/completions` endpoint (DeepSeek, OpenRouter, LiteLLM).
 */
export function detectTextAiProtocol(baseUrl: string, model?: string): TextAiProtocol {
  const normalizedUrl = (baseUrl || '').trim().toLowerCase();
  if (normalizedUrl.includes('anthropic.com')) {
    return 'anthropic';
  }
  if (!normalizedUrl && (model || '').trim().toLowerCase().startsWith('claude-')) {
    return 'anthropic';
  }
  return 'openai';
}

function buildAnthropicMessagesEndpoint(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (clean.endsWith('/messages')) return clean;
  if (clean.endsWith('/v1')) return `${clean}/messages`;
  return `${clean}/v1/messages`;
}

export interface TextAiCompletionParams {
  systemPrompt?: string;
  userPrompt: string;
  jsonMode?: boolean;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  privacyClass: AiPrivacyClass;
  fetchFn?: TextAiFetchFn;
}

export type TextAiFetchFn = (url: string, init: RequestInit) => Promise<Response>;

const OVERLOAD_COOLDOWN_MS = 60 * 1000;
const QUOTA_COOLDOWN_MS = 30 * 60 * 1000;
let textAiCooldownUntil = 0;
let customFetchFn: TextAiFetchFn | null = null;

export function setTextAiFetchForTests(fn: TextAiFetchFn | null): void {
  customFetchFn = fn;
}

export function resetTextAiCooldownForTests(): void {
  textAiCooldownUntil = 0;
}

export function isTextAiInCooldown(): boolean {
  return Date.now() < textAiCooldownUntil;
}

/**
 * Provider-agnostic OpenAI-compatible chat completions client (DeepSeek-V3 default).
 * Every call declares its `privacyClass` ('public_tender' | 'firm_private') so future
 * WS5 routing policies can isolate firm-private data without modifying callers.
 * Never logs API keys or firm-private prompt contents (SEC-4).
 */
export async function callTextAiCompletion(
  params: TextAiCompletionParams,
  configOverride?: Partial<TextAiConfig>
): Promise<string | null> {
  const dbCfg = getDeepSeekConfig();
  const apiKey = (configOverride?.apiKey ?? dbCfg.apiKey)?.trim();
  const baseUrl = (configOverride?.baseUrl ?? dbCfg.baseUrl).trim().replace(/\/+$/, '');
  const model = (configOverride?.model ?? dbCfg.model).trim();

  if (!apiKey || !baseUrl || !model) {
    return null;
  }

  if (Date.now() < textAiCooldownUntil) {
    return null;
  }

  const protocol = detectTextAiProtocol(baseUrl, model);
  const endpoint = protocol === 'anthropic' ? buildAnthropicMessagesEndpoint(baseUrl) : `${baseUrl}/chat/completions`;

  let headers: Record<string, string>;
  let body: Record<string, unknown>;

  if (protocol === 'anthropic') {
    headers = {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': ANTHROPIC_API_VERSION
    };
    const userContent = params.jsonMode ? `${params.userPrompt}\n\nRespond ONLY with valid JSON.` : params.userPrompt;
    body = {
      model,
      max_tokens: typeof params.maxTokens === 'number' && params.maxTokens > 0 ? params.maxTokens : 4096,
      temperature: params.temperature ?? 0.1,
      ...(params.systemPrompt && params.systemPrompt.trim() ? { system: params.systemPrompt.trim() } : {}),
      messages: [{ role: 'user', content: userContent }]
    };
  } else {
    headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    };
    const messages: Array<{ role: 'system' | 'user'; content: string }> = [];
    if (params.systemPrompt && params.systemPrompt.trim()) {
      messages.push({ role: 'system', content: params.systemPrompt.trim() });
    }
    messages.push({ role: 'user', content: params.userPrompt });

    body = {
      model,
      messages,
      temperature: params.temperature ?? 0.1
    };
    if (params.jsonMode) {
      body.response_format = { type: 'json_object' };
    }
    if (typeof params.maxTokens === 'number' && params.maxTokens > 0) {
      body.max_tokens = params.maxTokens;
    }
  }

  const doFetch = params.fetchFn ?? customFetchFn ?? fetch;
  try {
    const res = await doFetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(params.timeoutMs ?? 45_000)
    });

    if (!res.ok) {
      await res.body?.cancel?.().catch(() => {});
      if (res.status === 429) {
        textAiCooldownUntil = Date.now() + QUOTA_COOLDOWN_MS;
        console.warn(`[TextAI:${params.privacyClass}] Rate limited (429) by ${model}; cooling down for 30m.`);
      } else if (res.status >= 500) {
        textAiCooldownUntil = Date.now() + OVERLOAD_COOLDOWN_MS;
        console.warn(`[TextAI:${params.privacyClass}] Transient ${res.status} from ${model}; cooling down for 60s.`);
      } else {
        console.warn(`[TextAI:${params.privacyClass}] Request rejected with HTTP ${res.status} by ${model}.`);
      }
      return null;
    }

    if (protocol === 'anthropic') {
      const payload = (await res.json()) as {
        content?: Array<{ type?: string; text?: string }>;
      };
      const text = (payload?.content || [])
        .filter(block => block?.type === 'text' && typeof block.text === 'string')
        .map(block => block.text!)
        .join('\n')
        .trim();
      return text || null;
    }

    const payload = (await res.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
    };
    const content = payload?.choices?.[0]?.message?.content;
    return typeof content === 'string' && content.trim() ? content.trim() : null;
  } catch (errCaught) {
    const err = asErrorLike(errCaught);
    console.warn(`[TextAI:${params.privacyClass}] Completion error:`, err?.message || String(err));
    return null;
  }
}

// ---------------------------------------------------------------------------
// Anthropic Claude Vision (Upgrade 5.3)
// ---------------------------------------------------------------------------

/** Media types Claude accepts as `image` (PNG/JPEG/WebP) or `document` (PDF) content blocks. */
export const ANTHROPIC_VISION_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'] as const;
export type AnthropicVisionMimeType = (typeof ANTHROPIC_VISION_MIME_TYPES)[number];

/** Anthropic caps a request at 32 MB; leave headroom for the prompt and JSON envelope. */
const ANTHROPIC_VISION_MAX_BASE64_CHARS = 30 * 1024 * 1024;

export function normalizeAnthropicVisionMimeType(mimeType: string): AnthropicVisionMimeType | null {
  const clean = (mimeType || '').split(';')[0].trim().toLowerCase();
  const mapped = clean === 'image/jpg' || clean === 'image/pjpeg' ? 'image/jpeg' : clean;
  return (ANTHROPIC_VISION_MIME_TYPES as readonly string[]).includes(mapped)
    ? (mapped as AnthropicVisionMimeType)
    : null;
}

/** True when the configured Text AI engine is native Anthropic (`/v1/messages`) with a key. */
export function isAnthropicVisionConfigured(): boolean {
  const cfg = getDeepSeekConfig();
  return Boolean(cfg.apiKey?.trim()) && detectTextAiProtocol(cfg.baseUrl, cfg.model) === 'anthropic';
}

/** Configured and not in the shared Text AI 429/5xx cooldown. */
export function isAnthropicVisionAvailable(): boolean {
  return isAnthropicVisionConfigured() && !isTextAiInCooldown();
}

export interface AnthropicVisionParams {
  base64Data: string;
  mimeType: string;
  systemPrompt?: string;
  userPrompt: string;
  maxTokens?: number;
  timeoutMs?: number;
  fetchFn?: TextAiFetchFn;
}

/**
 * Sends one scanned notice (image or PDF) to Claude over `/v1/messages` and returns the text
 * reply (expected JSON). Shares the Text AI cooldown: `429` cools down for 30 minutes and `5xx`
 * for 60 seconds. Returns `null` on any failure; never logs the key or document content (SEC-4).
 */
export async function callAnthropicVisionExtraction(
  params: AnthropicVisionParams,
  configOverride?: Partial<TextAiConfig>
): Promise<string | null> {
  const dbCfg = getDeepSeekConfig();
  const apiKey = (configOverride?.apiKey ?? dbCfg.apiKey)?.trim();
  const baseUrl = (configOverride?.baseUrl ?? dbCfg.baseUrl).trim().replace(/\/+$/, '');
  const model = (configOverride?.model ?? dbCfg.model).trim();
  if (!apiKey || !model || detectTextAiProtocol(baseUrl, model) !== 'anthropic') return null;
  if (Date.now() < textAiCooldownUntil) return null;

  const mediaType = normalizeAnthropicVisionMimeType(params.mimeType);
  if (!mediaType) {
    console.warn(`[ClaudeVision] Unsupported media type ${params.mimeType || '(none)'}; skipping.`);
    return null;
  }
  if (!params.base64Data || params.base64Data.length > ANTHROPIC_VISION_MAX_BASE64_CHARS) {
    console.warn('[ClaudeVision] Document is empty or larger than the request limit; skipping.');
    return null;
  }

  const source = { type: 'base64', media_type: mediaType, data: params.base64Data };
  const fileBlock = mediaType === 'application/pdf' ? { type: 'document', source } : { type: 'image', source };
  const body = {
    model,
    max_tokens: typeof params.maxTokens === 'number' && params.maxTokens > 0 ? params.maxTokens : 4096,
    temperature: 0,
    ...(params.systemPrompt?.trim() ? { system: params.systemPrompt.trim() } : {}),
    messages: [
      {
        role: 'user',
        content: [fileBlock, { type: 'text', text: `${params.userPrompt}\n\nRespond ONLY with valid JSON.` }]
      }
    ]
  };

  const doFetch = params.fetchFn ?? customFetchFn ?? fetch;
  try {
    const res = await doFetch(buildAnthropicMessagesEndpoint(baseUrl || 'https://api.anthropic.com'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': ANTHROPIC_API_VERSION
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(params.timeoutMs ?? 90_000)
    });

    if (!res.ok) {
      await res.body?.cancel?.().catch(() => {});
      if (res.status === 429) {
        textAiCooldownUntil = Date.now() + QUOTA_COOLDOWN_MS;
        console.warn(`[ClaudeVision] Rate limited (429) by ${model}; cooling down for 30m.`);
      } else if (res.status >= 500) {
        textAiCooldownUntil = Date.now() + OVERLOAD_COOLDOWN_MS;
        console.warn(`[ClaudeVision] Transient ${res.status} from ${model}; cooling down for 60s.`);
      } else {
        console.warn(`[ClaudeVision] Request rejected with HTTP ${res.status} by ${model}.`);
      }
      return null;
    }

    const payload = (await res.json()) as { content?: Array<{ type?: string; text?: string }> };
    const text = (payload?.content || [])
      .filter(block => block?.type === 'text' && typeof block.text === 'string')
      .map(block => block.text!)
      .join('\n')
      .trim();
    return text || null;
  } catch (errCaught) {
    const err = asErrorLike(errCaught);
    console.warn('[ClaudeVision] Request error:', err?.message || String(err));
    return null;
  }
}
