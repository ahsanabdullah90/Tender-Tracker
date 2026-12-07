import type { AiToolId, AiToolProtocolMode, AiToolProviderMode } from '../../shared/aiTools.js';
import { asErrorLike } from '../../shared/errors.js';
import {
  getAnthropicConfig,
  getDeepSeekConfig,
  isDailySpendCapReached,
  recordAiUsage,
  resolveTextAiConfigForTool
} from '../db/index.js';
import { validateExternalHttpUrl } from './urlSafety.js';
import {
  ANTHROPIC_API_VERSION,
  buildAnthropicMessagesEndpoint,
  buildOpenAiEndpoint,
  detectTextAiProtocol,
  getTextAiFetch,
  isTextAiInCooldown,
  isTextAiModelInCooldown,
  markTextAiModelCooldown,
  resetTextAiCooldownForTests,
  setTextAiFetchForTests,
  type AiPrivacyClass,
  type TextAiFetchFn,
  type TextAiProtocol
} from './textAiState.js';
import { callAnthropicVisionExtraction, callOpenAiVisionExtraction } from './visionAiClient.js';

export type { AiPrivacyClass, TextAiProtocol, TextAiFetchFn };
export {
  detectTextAiProtocol,
  setTextAiFetchForTests,
  resetTextAiCooldownForTests,
  isTextAiInCooldown,
  isTextAiModelInCooldown
};
export {
  ANTHROPIC_VISION_MIME_TYPES,
  type AnthropicVisionMimeType,
  type AnthropicVisionParams,
  normalizeAnthropicVisionMimeType,
  isAnthropicVisionConfigured,
  isAnthropicVisionAvailable,
  callAnthropicVisionExtraction,
  OPENAI_VISION_IMAGE_MIME_TYPES,
  type OpenAiVisionImageMimeType,
  type OpenAiVisionParams,
  normalizeOpenAiVisionImageMime,
  isOpenAiVisionConfigured,
  isOpenAiVisionAvailable,
  hasAnyVisionEngineConfigured,
  callOpenAiVisionExtraction
} from './visionAiClient.js';

export interface TextAiConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  protocol?: AiToolProtocolMode;
}

export interface TextAiCompletionParams {
  systemPrompt?: string;
  userPrompt: string;
  jsonMode?: boolean;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  privacyClass: 'public_tender' | 'firm_private';
  toolId?: AiToolId;
  protocolOverride?: AiToolProtocolMode;
}

export interface TextAiCompletionResult {
  text: string;
  model: string;
  protocol: TextAiProtocol;
  usage?: {
    promptTokens?: number;
    cacheHitTokens?: number;
    completionTokens?: number;
  };
}

/** Valid 16x16 white PNG used by `testAiModel` when probing Vision OCR endpoints. */
const TEST_PROBE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFElEQVR4nGP8//8/AymAiYpgVAAAjTgBAX3rP5EAAAAASUVORK5CYII=',
  'base64'
);

/**
 * Multi-model, per-tool Text AI completion client supporting OpenAI-compatible (`/chat/completions`)
 * and Anthropic native (`/v1/messages`) gateways with per-model cooldowns and automatic failover.
 * Never logs API keys or firm-private prompt contents (SEC-4).
 */
export async function callTextAiCompletionDetailed(
  params: TextAiCompletionParams,
  configOverride?: Partial<TextAiConfig>
): Promise<TextAiCompletionResult | null> {
  const resolved = resolveTextAiConfigForTool(params.toolId);
  if (params.toolId && !resolved.enabled && !configOverride?.model) {
    return null;
  }
  const isTestProbe = Boolean(configOverride?.model);
  if (!isTestProbe && isDailySpendCapReached()) {
    console.warn(`[TextAI:${params.privacyClass}] Daily AI spend cap reached; skipping call.`);
    return null;
  }
  const apiKey = (configOverride?.apiKey ?? resolved.apiKey)?.trim();
  const baseUrl = (configOverride?.baseUrl ?? resolved.baseUrl).trim().replace(/\/+$/, '');
  const models = configOverride?.model?.trim() ? [configOverride.model.trim()] : resolved.candidateModels;
  const protocolOverride = configOverride?.protocol ?? params.protocolOverride ?? resolved.protocol;

  if (!apiKey || !baseUrl || models.length === 0) {
    return null;
  }

  const doFetch = getTextAiFetch();

  for (const model of models) {
    if (isTextAiModelInCooldown(model)) {
      continue;
    }

    const protocol = detectTextAiProtocol(baseUrl, model, protocolOverride);
    const endpoint =
      protocol === 'anthropic'
        ? buildAnthropicMessagesEndpoint(baseUrl)
        : buildOpenAiEndpoint(baseUrl, '/chat/completions');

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
          markTextAiModelCooldown(model, res.status);
          console.warn(`[TextAI:${params.privacyClass}] Rate limited (429) by ${model}; cooling down for 30m.`);
        } else if (res.status >= 500) {
          markTextAiModelCooldown(model, res.status);
          console.warn(`[TextAI:${params.privacyClass}] Transient ${res.status} from ${model}; cooling down for 60s.`);
        } else {
          console.warn(`[TextAI:${params.privacyClass}] Request rejected with HTTP ${res.status} by ${model}.`);
        }
        continue;
      }

      if (protocol === 'anthropic') {
        const payload = (await res.json()) as {
          content?: Array<{ type?: string; text?: string }>;
          usage?: {
            input_tokens?: number;
            output_tokens?: number;
            cache_read_input_tokens?: number;
            cache_creation_input_tokens?: number;
          };
        };
        const text = (payload?.content || [])
          .filter(block => block?.type === 'text' && typeof block.text === 'string')
          .map(block => block.text!)
          .join('\n')
          .trim();
        if (text) {
          const cacheHitTokens = Math.max(0, payload?.usage?.cache_read_input_tokens ?? 0);
          const uncachedInput = Math.max(
            0,
            (payload?.usage?.input_tokens ?? 0) + (payload?.usage?.cache_creation_input_tokens ?? 0)
          );
          const promptTokens = uncachedInput + cacheHitTokens;
          const completionTokens = Math.max(0, payload?.usage?.output_tokens ?? 0);
          if (!isTestProbe) {
            recordAiUsage({
              toolId: params.toolId ?? 'text_ai',
              provider: protocol,
              model,
              promptTokens,
              cacheHitTokens,
              cacheMissTokens: uncachedInput,
              completionTokens
            });
          }
          return {
            text,
            model,
            protocol,
            ...(payload?.usage
              ? {
                  usage: {
                    promptTokens,
                    cacheHitTokens,
                    completionTokens
                  }
                }
              : {})
          };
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
      const content = payload?.choices?.[0]?.message?.content;
      if (typeof content === 'string' && content.trim()) {
        const promptTokens = Math.max(0, payload?.usage?.prompt_tokens ?? 0);
        const rawCacheHit =
          payload?.usage?.prompt_cache_hit_tokens ?? payload?.usage?.prompt_tokens_details?.cached_tokens ?? 0;
        const cacheHitTokens = Math.min(promptTokens, Math.max(0, rawCacheHit));
        const cacheMissTokens =
          payload?.usage?.prompt_cache_miss_tokens !== undefined
            ? Math.max(0, payload.usage.prompt_cache_miss_tokens)
            : Math.max(0, promptTokens - cacheHitTokens);
        const completionTokens = Math.max(0, payload?.usage?.completion_tokens ?? 0);
        if (!isTestProbe) {
          recordAiUsage({
            toolId: params.toolId ?? 'text_ai',
            provider: protocol,
            model,
            promptTokens,
            cacheHitTokens,
            cacheMissTokens,
            completionTokens
          });
        }
        return {
          text: content.trim(),
          model,
          protocol,
          ...(payload?.usage
            ? {
                usage: {
                  promptTokens,
                  cacheHitTokens,
                  completionTokens
                }
              }
            : {})
        };
      }
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      console.warn(`[TextAI:${params.privacyClass}] Completion error on ${model}:`, err?.message || String(err));
    }
  }

  return null;
}

/**
 * Convenience wrapper returning only the completion text string (or `null`).
 */
export async function callTextAiCompletion(
  params: TextAiCompletionParams,
  configOverride?: Partial<TextAiConfig>
): Promise<string | null> {
  const res = await callTextAiCompletionDetailed(params, configOverride);
  return res?.text ?? null;
}

/**
 * Lists available model IDs from the configured Text AI gateway (`GET <baseUrl>/models`).
 * Uses the stored API key server-side and checks SSRF bounds on any overridden URL (SEC-5).
 */
export async function listTextAiModels(
  baseUrlOverride?: string
): Promise<{ ok: true; models: string[]; baseUrl: string } | { ok: false; error: string }> {
  const cfg = getDeepSeekConfig();
  if (!cfg.apiKey) {
    return { ok: false, error: 'Save a Text AI API key first before fetching models.' };
  }

  const rawBaseUrl = (baseUrlOverride ?? cfg.baseUrl).trim().replace(/\/+$/, '');
  const urlCheck = validateExternalHttpUrl(rawBaseUrl);
  if (!urlCheck.valid) {
    return { ok: false, error: urlCheck.reason };
  }

  const isAnthropic = rawBaseUrl.toLowerCase().includes('anthropic.com');
  const endpoint = buildOpenAiEndpoint(rawBaseUrl, '/models');
  const headers: Record<string, string> = isAnthropic
    ? { 'x-api-key': cfg.apiKey, 'anthropic-version': ANTHROPIC_API_VERSION }
    : { Authorization: `Bearer ${cfg.apiKey}` };

  const doFetch = getTextAiFetch();
  try {
    const res = await doFetch(endpoint, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(10_000)
    });
    if (!res.ok) {
      await res.body?.cancel?.().catch(() => {});
      return { ok: false, error: `Provider returned HTTP ${res.status} for /models.` };
    }

    const payload = (await res.json()) as {
      data?: Array<{ id?: unknown }>;
      models?: Array<{ id?: unknown; name?: unknown } | string>;
    };

    const ids = new Set<string>();
    if (Array.isArray(payload?.data)) {
      for (const item of payload.data) {
        if (typeof item?.id === 'string' && item.id.trim()) ids.add(item.id.trim());
      }
    }
    if (Array.isArray(payload?.models)) {
      for (const item of payload.models) {
        if (typeof item === 'string' && item.trim()) ids.add(item.trim());
        else if (item && typeof item === 'object') {
          const candidate = typeof item.id === 'string' ? item.id : typeof item.name === 'string' ? item.name : '';
          if (candidate.trim()) ids.add(candidate.trim());
        }
      }
    }

    return { ok: true, models: [...ids].sort((a, b) => a.localeCompare(b)), baseUrl: rawBaseUrl };
  } catch (errCaught) {
    const err = asErrorLike(errCaught);
    return { ok: false, error: err?.message || 'Could not reach /models endpoint.' };
  }
}

/**
 * Probes a Text AI or Vision model with a tiny request so operators can verify connectivity
 * and multimodal support directly from Settings.
 */
export async function testAiModel(params: {
  model?: string;
  baseUrl?: string;
  protocol?: AiToolProtocolMode;
  mode?: 'text' | 'vision';
  /** `claude` probes with the dedicated Claude key and api.anthropic.com; anything else uses the Text AI engine. */
  provider?: AiToolProviderMode;
}): Promise<{ ok: boolean; model: string; protocol: TextAiProtocol; latencyMs: number; message: string }> {
  const isClaude = params.provider === 'claude';
  const cfg = isClaude ? getAnthropicConfig() : getDeepSeekConfig();
  const baseUrl = ((isClaude ? undefined : params.baseUrl) ?? cfg.baseUrl).trim().replace(/\/+$/, '');
  const model = (params.model || cfg.model).trim();
  const protocolMode: AiToolProtocolMode | undefined = isClaude ? 'anthropic' : params.protocol;
  const protocol = detectTextAiProtocol(baseUrl, model, protocolMode);

  if (!cfg.apiKey) {
    const message = isClaude ? 'Save a Claude API key first.' : 'Save a Text AI API key first.';
    return { ok: false, model, protocol, latencyMs: 0, message };
  }
  const urlCheck = validateExternalHttpUrl(baseUrl);
  if (!urlCheck.valid) {
    return { ok: false, model, protocol, latencyMs: 0, message: urlCheck.reason };
  }
  if (!model) {
    return { ok: false, model, protocol, latencyMs: 0, message: 'Specify a model name to test.' };
  }

  const startedAt = Date.now();
  if (params.mode === 'vision') {
    if (protocol === 'anthropic') {
      const out = await callAnthropicVisionExtraction(
        {
          base64Data: TEST_PROBE_PNG.toString('base64'),
          mimeType: 'image/png',
          userPrompt: 'Reply with JSON {"ok":true}.',
          maxTokens: 32,
          timeoutMs: 20_000
        },
        { apiKey: cfg.apiKey, baseUrl, model, protocol }
      );
      const latencyMs = Date.now() - startedAt;
      return out
        ? { ok: true, model, protocol, latencyMs, message: `Vision OK · ${latencyMs}ms` }
        : { ok: false, model, protocol, latencyMs, message: `${model} failed the Anthropic vision check.` };
    }

    const out = await callOpenAiVisionExtraction(
      {
        buffer: TEST_PROBE_PNG,
        mimeType: 'image/png',
        userPrompt: 'Reply with JSON {"ok":true}.',
        maxTokens: 32,
        timeoutMs: 20_000
      },
      { apiKey: cfg.apiKey, baseUrl, model, protocol }
    );
    const latencyMs = Date.now() - startedAt;
    return out
      ? { ok: true, model: out.model, protocol, latencyMs, message: `Vision OK · ${latencyMs}ms` }
      : {
          ok: false,
          model,
          protocol,
          latencyMs,
          message: `${model} did not accept image_url vision input (or timed out).`
        };
  }

  const out = await callTextAiCompletionDetailed(
    {
      userPrompt: 'Reply with OK.',
      temperature: 0,
      maxTokens: 16,
      timeoutMs: 20_000,
      privacyClass: 'public_tender',
      protocolOverride: protocolMode
    },
    { apiKey: cfg.apiKey, baseUrl, model, protocol: protocolMode }
  );
  const latencyMs = Date.now() - startedAt;
  return out
    ? { ok: true, model: out.model, protocol: out.protocol, latencyMs, message: `OK · ${latencyMs}ms` }
    : { ok: false, model, protocol, latencyMs, message: `${model} did not respond (check model ID, key, or quota).` };
}
