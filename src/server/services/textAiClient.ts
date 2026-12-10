import type { AiToolId, AiToolProtocolMode } from '../../shared/aiTools.js';
import { asErrorLike } from '../../shared/errors.js';
import { isDailySpendCapReached, resolveTextAiConfigForTool } from '../db/index.js';
import {
  anthropicAuthHeaders,
  anthropicReplyText,
  anthropicRequestBase,
  buildAnthropicMessagesEndpoint,
  buildOpenAiEndpoint,
  describeProviderError,
  detectTextAiProtocol,
  extractAndRecordAnthropicUsage,
  extractAndRecordOpenAiUsage,
  getTextAiFetch,
  isTextAiInCooldown,
  isTextAiModelInCooldown,
  markTextAiModelCooldown,
  redactSecrets,
  resetTextAiCooldownForTests,
  setTextAiFetchForTests,
  type AiPrivacyClass,
  type AnthropicEffort,
  type AnthropicUsagePayload,
  type OpenAiUsagePayload,
  type TextAiFetchFn,
  type TextAiProtocol
} from './textAiState.js';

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
  /** Stable prefix cached with `ephemeral` cache_control on Anthropic and prepended to the user message on OpenAI. */
  cachePrefix?: string;
  userPrompt: string;
  jsonMode?: boolean;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  privacyClass: 'public_tender' | 'firm_private';
  toolId?: AiToolId;
  protocolOverride?: AiToolProtocolMode;
  /** Models to use instead of the feature's resolved ones; usage is still recorded. */
  models?: string[];
  /** Skips the feature's backup connection (e.g. the fit check outside DeepSeek's off-peak hours). */
  noFallback?: boolean;
  /** Turns off DeepSeek's thinking mode (on by default and billed as output) for simple scoring. */
  disableThinking?: boolean;
  /** Claude 5-family thinking effort; defaults to low (medium for Proposal Studio and Gap Analysis). */
  effort?: AnthropicEffort;
  /** Receives a short, key-free reason for each failed attempt (used by the connection Test buttons). */
  onError?: (message: string) => void;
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

/** Thinking effort for Claude 5-family models: the firm-private drafting tools think a little harder. */
function anthropicEffortFor(toolId: AiToolId | undefined): AnthropicEffort {
  return toolId === 'proposal_studio' || toolId === 'gap_analysis' ? 'medium' : 'low';
}

/**
 * Multi-model, per-tool Text AI completion client supporting OpenAI-compatible (`/chat/completions`)
 * and Anthropic native (`/v1/messages`) gateways with per-model cooldowns and automatic failover.
 * `params.onError` receives a short reason for each failed attempt (provider message, never the key).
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
  const routes: AttemptRoute[] = [
    {
      apiKey: (configOverride?.apiKey ?? resolved.apiKey)?.trim(),
      baseUrl: (configOverride?.baseUrl ?? resolved.baseUrl).trim().replace(/\/+$/, ''),
      models: configOverride?.model?.trim()
        ? [configOverride.model.trim()]
        : (params.models ?? resolved.candidateModels),
      protocolOverride: configOverride?.protocol ?? params.protocolOverride ?? resolved.protocol
    }
  ];
  // Backup on another connection (e.g. Claude -> DeepSeek) when the main one fails, cools down or has no key.
  const fb = resolved.fallback;
  if (!isTestProbe && !params.noFallback && fb && fb.connection !== 'gemini' && fb.apiKey) {
    routes.push({
      apiKey: fb.apiKey.trim(),
      baseUrl: fb.baseUrl.trim().replace(/\/+$/, ''),
      models: fb.candidateModels,
      protocolOverride: fb.protocol
    });
  }

  for (const route of routes) {
    if (!route.apiKey || !route.baseUrl || route.models.length === 0) continue;
    const res = await attemptModels(params, route, isTestProbe);
    if (res) return res;
  }
  return null;
}

interface AttemptRoute {
  apiKey: string | undefined;
  baseUrl: string;
  models: string[];
  protocolOverride: AiToolProtocolMode;
}

/** Tries each model of one connection in order; `null` when all fail or cool down. */
async function attemptModels(
  params: TextAiCompletionParams,
  route: AttemptRoute,
  isTestProbe: boolean
): Promise<TextAiCompletionResult | null> {
  const { baseUrl, models, protocolOverride } = route;
  const apiKey = route.apiKey ?? '';
  const reportError = (message: string) => params.onError?.(message);
  const doFetch = getTextAiFetch();

  for (const model of models) {
    if (isTextAiModelInCooldown(model)) {
      reportError(`${model} is resting after a rate limit or server error; try again shortly.`);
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
        ...anthropicAuthHeaders(apiKey, baseUrl)
      };
      const userContent = params.jsonMode ? `${params.userPrompt}\n\nRespond ONLY with valid JSON.` : params.userPrompt;
      const cachePrefix = params.cachePrefix?.trim();
      const messageContent = cachePrefix
        ? [
            { type: 'text', text: cachePrefix, cache_control: { type: 'ephemeral' } },
            { type: 'text', text: userContent }
          ]
        : userContent;
      // No temperature: Claude 5-family models reject non-default sampling settings with HTTP 400.
      body = {
        ...anthropicRequestBase(model, params.maxTokens, params.effort ?? anthropicEffortFor(params.toolId)),
        ...(params.systemPrompt && params.systemPrompt.trim()
          ? {
              system: cachePrefix
                ? [{ type: 'text', text: params.systemPrompt.trim(), cache_control: { type: 'ephemeral' } }]
                : params.systemPrompt.trim()
            }
          : {}),
        messages: [{ role: 'user', content: messageContent }]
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
      const cachePrefix = params.cachePrefix?.trim();
      messages.push({
        role: 'user',
        content: cachePrefix ? `${cachePrefix}\n\n${params.userPrompt}` : params.userPrompt
      });

      body = {
        model,
        messages,
        // Gateways pass sampling settings through, and Claude 5-family models reject them.
        ...(/claude/i.test(model) ? {} : { temperature: params.temperature ?? 0.1 })
      };
      if (params.jsonMode) {
        body.response_format = { type: 'json_object' };
      }
      if (typeof params.maxTokens === 'number' && params.maxTokens > 0) {
        body.max_tokens = params.maxTokens;
      }
      // Only DeepSeek's own API is sent the field; other gateways may reject unknown ones.
      if (params.disableThinking && /deepseek\.com/i.test(baseUrl)) {
        body.thinking = { type: 'disabled' };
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
        const errorText = await describeProviderError(res, apiKey);
        reportError(`${model}: ${errorText}`);
        if (res.status === 429) {
          const ms = markTextAiModelCooldown(model, res.status, {
            retryAfter: res.headers?.get?.('retry-after'),
            errorText
          });
          console.warn(
            `[TextAI:${params.privacyClass}] Rate limited (429) by ${model}; cooling down for ${Math.round(ms / 1000)}s.`
          );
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
          stop_reason?: string;
          usage?: AnthropicUsagePayload;
        };
        const text = anthropicReplyText(payload);
        if (!text) reportError(`${model}: the reply had no text (stop reason: ${payload?.stop_reason || 'unknown'}).`);
        if (text) {
          const usage = extractAndRecordAnthropicUsage(params.toolId ?? 'text_ai', model, payload?.usage, isTestProbe);
          return {
            text,
            model,
            protocol,
            ...(usage ? { usage } : {})
          };
        }
        continue;
      }

      const payload = (await res.json()) as {
        choices?: Array<{ message?: { content?: string | null } }>;
        usage?: OpenAiUsagePayload;
      };
      const content = payload?.choices?.[0]?.message?.content;
      if (typeof content === 'string' && content.trim()) {
        const usage = extractAndRecordOpenAiUsage(params.toolId ?? 'text_ai', model, payload?.usage, isTestProbe);
        return {
          text: content.trim(),
          model,
          protocol,
          ...(usage ? { usage } : {})
        };
      }
      reportError(`${model}: the reply had no text.`);
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      const message = redactSecrets(err?.message || String(err), apiKey);
      reportError(`${model}: ${message}`);
      console.warn(`[TextAI:${params.privacyClass}] Completion error on ${model}:`, message);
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
