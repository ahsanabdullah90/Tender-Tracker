import {
  getAnthropicConfig,
  getGeminiApiKey,
  isAiToolEnabled,
  isDailySpendCapReached,
  recordAiUsage,
  resolveTextAiConfigForTool
} from '../db/index.js';
import type { AiToolProtocolMode } from '../../shared/aiTools.js';
import { asErrorLike } from '../../shared/errors.js';
import { rasterizePdfDefault } from './localOcrService.js';
import {
  anthropicAuthHeaders,
  anthropicReplyText,
  anthropicRequestBase,
  buildAnthropicMessagesEndpoint,
  buildOpenAiEndpoint,
  describeProviderError,
  detectTextAiProtocol,
  getTextAiFetch,
  isTextAiModelInCooldown,
  markTextAiModelCooldown,
  redactSecrets
} from './textAiState.js';

export interface VisionConfigOverride {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  protocol?: AiToolProtocolMode;
  /** Receives a short, key-free reason for each failed attempt (connection Test buttons). */
  onError?: (message: string) => void;
}

// ---------------------------------------------------------------------------
// Anthropic Claude Vision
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

export type VisionToolId = 'vision_ocr' | 'vault_ocr';

interface ClaudeVisionConfig {
  apiKey: string;
  baseUrl: string;
  candidateModels: string[];
  protocol: AiToolProtocolMode;
}

/**
 * Claude Vision settings for a Vision tool: the tool's own route when it already resolves to Anthropic
 * (Engine set to Claude, or an OpenAI-compatible gateway speaking the Anthropic format). Otherwise only
 * public-tender `vision_ocr` on Engine "Auto" borrows the Claude connection, after Gemini; firm-private
 * `vault_ocr` and features pinned to another connection never go to Claude unless chosen. A Claude
 * backup (`fallbackProvider: 'claude'`) is used when the main engine is not Claude.
 */
function resolveClaudeVisionConfig(toolId: VisionToolId): ClaudeVisionConfig | null {
  const cfg = resolveTextAiConfigForTool(toolId);
  if (!cfg.enabled) return null;
  const fb = cfg.fallback;
  const claudeBackup: ClaudeVisionConfig | null =
    fb?.connection === 'claude' && fb.apiKey?.trim()
      ? { apiKey: fb.apiKey, baseUrl: fb.baseUrl, candidateModels: fb.candidateModels, protocol: 'anthropic' }
      : null;
  if (cfg.connection === 'gemini') return claudeBackup;
  if (cfg.apiKey?.trim() && detectTextAiProtocol(cfg.baseUrl, cfg.model, cfg.protocol) === 'anthropic') {
    return { apiKey: cfg.apiKey, baseUrl: cfg.baseUrl, candidateModels: cfg.candidateModels, protocol: cfg.protocol };
  }
  if (claudeBackup) return claudeBackup;
  if (toolId !== 'vision_ocr' || cfg.provider !== 'auto') return null;
  const claude = getAnthropicConfig();
  if (!claude.apiKey) return null;
  return { apiKey: claude.apiKey, baseUrl: claude.baseUrl, candidateModels: [claude.model], protocol: 'anthropic' };
}

/** True when a Claude key can read scans for this Vision tool (`/v1/messages`). */
export function isAnthropicVisionConfigured(toolId: VisionToolId = 'vision_ocr'): boolean {
  return resolveClaudeVisionConfig(toolId) !== null;
}

/** Configured and at least one candidate model is not cooling down. */
export function isAnthropicVisionAvailable(toolId: VisionToolId = 'vision_ocr'): boolean {
  const cfg = resolveClaudeVisionConfig(toolId);
  return Boolean(cfg?.candidateModels.some(m => !isTextAiModelInCooldown(m)));
}

export interface AnthropicVisionParams {
  toolId?: VisionToolId;
  base64Data: string;
  mimeType: string;
  systemPrompt?: string;
  userPrompt: string;
  maxTokens?: number;
  timeoutMs?: number;
}

/**
 * Sends one scanned notice (image or PDF) to Claude over `/v1/messages` and returns the text
 * reply (expected JSON). Shares per-model cooldowns: `429` cools down for 30 minutes and `5xx`
 * for 60 seconds. Returns `null` on any failure; never logs the key or document content (SEC-4).
 */
export async function callAnthropicVisionExtraction(
  params: AnthropicVisionParams,
  configOverride?: VisionConfigOverride
): Promise<string | null> {
  const resolved = resolveClaudeVisionConfig(params.toolId ?? 'vision_ocr');
  if (!resolved && !configOverride?.model) return null;
  const isTestProbe = Boolean(configOverride?.model);
  if (!isTestProbe && isDailySpendCapReached()) {
    console.warn('[ClaudeVision] Daily AI spend cap reached; skipping.');
    return null;
  }
  const apiKey = (configOverride?.apiKey ?? resolved?.apiKey)?.trim();
  const baseUrl = (configOverride?.baseUrl ?? resolved?.baseUrl ?? '').trim().replace(/\/+$/, '');
  const models = configOverride?.model?.trim() ? [configOverride.model.trim()] : (resolved?.candidateModels ?? []);
  const protocolOverride = configOverride?.protocol ?? resolved?.protocol;
  if (!apiKey || models.length === 0) return null;

  const mediaType = normalizeAnthropicVisionMimeType(params.mimeType);
  if (!mediaType) {
    console.warn(`[ClaudeVision] Unsupported media type ${params.mimeType || '(none)'}; skipping.`);
    return null;
  }
  if (!params.base64Data || params.base64Data.length > ANTHROPIC_VISION_MAX_BASE64_CHARS) {
    console.warn('[ClaudeVision] Document is empty or larger than the request limit; skipping.');
    return null;
  }

  const doFetch = getTextAiFetch();
  const source = { type: 'base64', media_type: mediaType, data: params.base64Data };
  const fileBlock = mediaType === 'application/pdf' ? { type: 'document', source } : { type: 'image', source };

  for (const model of models) {
    if (detectTextAiProtocol(baseUrl, model, protocolOverride) !== 'anthropic') continue;
    if (isTextAiModelInCooldown(model)) continue;

    // No temperature: Claude 5-family models reject non-default sampling settings with HTTP 400.
    const body = {
      ...anthropicRequestBase(model, params.maxTokens),
      ...(params.systemPrompt?.trim() ? { system: params.systemPrompt.trim() } : {}),
      messages: [
        {
          role: 'user',
          content: [fileBlock, { type: 'text', text: `${params.userPrompt}\n\nRespond ONLY with valid JSON.` }]
        }
      ]
    };

    try {
      const res = await doFetch(buildAnthropicMessagesEndpoint(baseUrl || 'https://api.anthropic.com'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...anthropicAuthHeaders(apiKey, baseUrl || 'https://api.anthropic.com')
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(params.timeoutMs ?? 90_000)
      });

      if (!res.ok) {
        configOverride?.onError?.(`${model}: ${await describeProviderError(res, apiKey)}`);
        if (res.status === 429 || res.status >= 500) {
          markTextAiModelCooldown(model, res.status);
          console.warn(`[ClaudeVision] HTTP ${res.status} from ${model}; cooling down.`);
        } else {
          console.warn(`[ClaudeVision] Request rejected with HTTP ${res.status} by ${model}.`);
        }
        continue;
      }

      const payload = (await res.json()) as {
        content?: Array<{ type?: string; text?: string }>;
        stop_reason?: string;
        usage?: {
          input_tokens?: number;
          output_tokens?: number;
          cache_read_input_tokens?: number;
          cache_creation_input_tokens?: number;
        };
      };
      const text = anthropicReplyText(payload);
      if (!text) {
        configOverride?.onError?.(
          `${model}: the reply had no text (stop reason: ${payload?.stop_reason || 'unknown'}).`
        );
      }
      if (text) {
        if (!isTestProbe) {
          const cacheHitTokens = Math.max(0, payload?.usage?.cache_read_input_tokens ?? 0);
          const uncachedInput = Math.max(
            0,
            (payload?.usage?.input_tokens ?? 0) + (payload?.usage?.cache_creation_input_tokens ?? 0)
          );
          recordAiUsage({
            toolId: params.toolId ?? 'vision_ocr',
            provider: 'anthropic',
            model,
            promptTokens: uncachedInput + cacheHitTokens,
            cacheHitTokens,
            cacheMissTokens: uncachedInput,
            completionTokens: Math.max(0, payload?.usage?.output_tokens ?? 0)
          });
        }
        return text;
      }
    } catch (errCaught) {
      const message = redactSecrets(asErrorLike(errCaught)?.message || String(errCaught), apiKey);
      configOverride?.onError?.(`${model}: ${message}`);
      console.warn('[ClaudeVision] Request error:', message);
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// OpenAI-Compatible Vision (DeepSeek Flash, OpenCode Go MiMo, OpenAI, OpenRouter)
// ---------------------------------------------------------------------------

export const OPENAI_VISION_IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export type OpenAiVisionImageMimeType = (typeof OPENAI_VISION_IMAGE_MIME_TYPES)[number];

const OPENAI_VISION_MAX_BYTES = 20 * 1024 * 1024;
const KNOWN_OPENAI_VISION_MODEL_RX = /^(?:deepseek-flash|deepseek-v4\.1-flash|gpt-4o|gpt-4\.1|gpt-5|mimo|.*vision)/i;

export function normalizeOpenAiVisionImageMime(mimeType: string): OpenAiVisionImageMimeType | null {
  const clean = (mimeType || '').split(';')[0].trim().toLowerCase();
  const mapped = clean === 'image/jpg' || clean === 'image/pjpeg' ? 'image/jpeg' : clean;
  return (OPENAI_VISION_IMAGE_MIME_TYPES as readonly string[]).includes(mapped)
    ? (mapped as OpenAiVisionImageMimeType)
    : null;
}

/**
 * True when an OpenAI-compatible Vision model (e.g. `deepseek-flash` or an explicitly assigned
 * multimodal model on `vision_ocr` / `vault_ocr`) can read scanned images and rasterized PDFs.
 */
export function isOpenAiVisionConfigured(toolId: VisionToolId = 'vision_ocr'): boolean {
  const cfg = resolveTextAiConfigForTool(toolId);
  if (!cfg.enabled || !cfg.apiKey?.trim() || cfg.connection === 'gemini' || !cfg.baseUrl) return false;
  if (detectTextAiProtocol(cfg.baseUrl, cfg.model, cfg.protocol) !== 'openai') return false;
  const pinned = cfg.provider === 'deepseek' || cfg.provider === 'openai_compat';
  return cfg.hasExplicitModel || pinned || KNOWN_OPENAI_VISION_MODEL_RX.test(cfg.model);
}

export function isOpenAiVisionAvailable(toolId: VisionToolId = 'vision_ocr'): boolean {
  if (!isOpenAiVisionConfigured(toolId)) return false;
  const cfg = resolveTextAiConfigForTool(toolId);
  return cfg.candidateModels.some(m => !isTextAiModelInCooldown(m));
}

/** True when any Vision OCR engine (Gemini, Anthropic Claude, or OpenAI-compatible Vision) is ready. */
export function hasAnyVisionEngineConfigured(): boolean {
  const geminiReady = Boolean(getGeminiApiKey()) && isAiToolEnabled('vision_ocr');
  return geminiReady || isAnthropicVisionConfigured('vision_ocr') || isOpenAiVisionConfigured('vision_ocr');
}

export interface OpenAiVisionParams {
  toolId?: VisionToolId;
  buffer: Buffer;
  mimeType: string;
  systemPrompt?: string;
  userPrompt: string;
  maxTokens?: number;
  timeoutMs?: number;
  maxPdfPages?: number;
  rasterizePdf?: (buf: Buffer, maxPages?: number) => Promise<Buffer[]>;
}

/**
 * Sends a notice image (or rasterized PDF pages) to an OpenAI-compatible `/chat/completions`
 * multimodal model using `image_url` base64 data URIs. Never logs keys or document text (SEC-4).
 */
export async function callOpenAiVisionExtraction(
  params: OpenAiVisionParams,
  configOverride?: VisionConfigOverride
): Promise<{ text: string; model: string } | null> {
  const resolved = resolveTextAiConfigForTool(params.toolId ?? 'vision_ocr');
  if (!resolved.enabled && !configOverride?.model) return null;
  const isTestProbe = Boolean(configOverride?.model);
  if (!isTestProbe && isDailySpendCapReached()) {
    console.warn('[OpenAIVision] Daily AI spend cap reached; skipping.');
    return null;
  }
  const apiKey = (configOverride?.apiKey ?? resolved.apiKey)?.trim();
  const baseUrl = (configOverride?.baseUrl ?? resolved.baseUrl).trim().replace(/\/+$/, '');
  const models = configOverride?.model?.trim() ? [configOverride.model.trim()] : resolved.candidateModels;
  const protocolOverride = configOverride?.protocol ?? resolved.protocol;
  if (!apiKey || !baseUrl || models.length === 0) return null;

  if (!params.buffer || params.buffer.length === 0 || params.buffer.length > OPENAI_VISION_MAX_BYTES) {
    return null;
  }

  const cleanMime = (params.mimeType || '').split(';')[0].trim().toLowerCase();
  let pageImages: Array<{ mime: OpenAiVisionImageMimeType; base64: string }> = [];

  if (cleanMime === 'application/pdf') {
    try {
      const rasterize = params.rasterizePdf ?? rasterizePdfDefault;
      const pages = await rasterize(params.buffer, params.maxPdfPages ?? 3);
      pageImages = pages.filter(p => p && p.length > 0).map(p => ({ mime: 'image/png', base64: p.toString('base64') }));
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      console.warn('[OpenAIVision] PDF rasterization failed:', err?.message || String(err));
      return null;
    }
    if (pageImages.length === 0) return null;
  } else {
    const imgMime = normalizeOpenAiVisionImageMime(cleanMime);
    if (!imgMime) return null;
    pageImages = [{ mime: imgMime, base64: params.buffer.toString('base64') }];
  }

  const contentParts: Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }> = [
    { type: 'text', text: `${params.userPrompt}\n\nRespond ONLY with valid JSON.` },
    ...pageImages.map(img => ({
      type: 'image_url' as const,
      image_url: { url: `data:${img.mime};base64,${img.base64}` }
    }))
  ];

  const messages: Array<{ role: 'system' | 'user'; content: string | typeof contentParts }> = [];
  if (params.systemPrompt?.trim()) {
    messages.push({ role: 'system', content: params.systemPrompt.trim() });
  }
  messages.push({ role: 'user', content: contentParts });

  const endpoint = buildOpenAiEndpoint(baseUrl, '/chat/completions');
  const doFetch = getTextAiFetch();

  for (const model of models) {
    if (detectTextAiProtocol(baseUrl, model, protocolOverride) !== 'openai') continue;
    if (isTextAiModelInCooldown(model)) continue;

    try {
      const res = await doFetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model,
          messages,
          ...(/claude/i.test(model) ? {} : { temperature: 0 }),
          response_format: { type: 'json_object' },
          ...(typeof params.maxTokens === 'number' && params.maxTokens > 0 ? { max_tokens: params.maxTokens } : {})
        }),
        signal: AbortSignal.timeout(params.timeoutMs ?? 90_000)
      });

      if (!res.ok) {
        configOverride?.onError?.(`${model}: ${await describeProviderError(res, apiKey)}`);
        if (res.status === 429 || res.status >= 500) {
          markTextAiModelCooldown(model, res.status);
          console.warn(`[OpenAIVision] HTTP ${res.status} from ${model}; cooling down.`);
        } else {
          console.warn(`[OpenAIVision] Request rejected with HTTP ${res.status} by ${model}.`);
        }
        continue;
      }

      const payload = (await res.json()) as {
        choices?: Array<{ message?: { content?: string | null } }>;
        usage?: {
          prompt_tokens?: number;
          prompt_cache_hit_tokens?: number;
          prompt_cache_miss_tokens?: number;
          prompt_tokens_details?: { cached_tokens?: number };
          completion_tokens?: number;
        };
      };
      const text = payload?.choices?.[0]?.message?.content;
      if (typeof text === 'string' && text.trim()) {
        if (!isTestProbe) {
          const promptTokens = Math.max(0, payload?.usage?.prompt_tokens ?? 0);
          const rawCacheHit =
            payload?.usage?.prompt_cache_hit_tokens ?? payload?.usage?.prompt_tokens_details?.cached_tokens ?? 0;
          const cacheHitTokens = Math.min(promptTokens, Math.max(0, rawCacheHit));
          const cacheMissTokens =
            payload?.usage?.prompt_cache_miss_tokens !== undefined
              ? Math.max(0, payload.usage.prompt_cache_miss_tokens)
              : Math.max(0, promptTokens - cacheHitTokens);
          recordAiUsage({
            toolId: params.toolId ?? 'vision_ocr',
            provider: 'openai',
            model,
            promptTokens,
            cacheHitTokens,
            cacheMissTokens,
            completionTokens: Math.max(0, payload?.usage?.completion_tokens ?? 0)
          });
        }
        return { text: text.trim(), model };
      }
      configOverride?.onError?.(`${model}: the reply had no text.`);
    } catch (errCaught) {
      const message = redactSecrets(asErrorLike(errCaught)?.message || String(errCaught), apiKey);
      configOverride?.onError?.(`${model}: ${message}`);
      console.warn('[OpenAIVision] Request error:', message);
    }
  }

  return null;
}
