/**
 * Settings > AI Tools connection helpers: live status, model listing and the Test buttons.
 * Every probe uses the saved key server-side and reports the provider's own reason on failure,
 * never the key (SEC-4).
 */
import type { AiConnectionSummary, AiProviderId, AiToolProtocolMode } from '../../shared/aiTools.js';
import { asErrorLike } from '../../shared/errors.js';
import { getAiConnectionConfig } from '../db/index.js';
import {
  getAiClient,
  generateWithFallback,
  getGeminiCandidateModels,
  isGeminiModelCoolingDown
} from './geminiClient.js';
import { callTextAiCompletionDetailed } from './textAiClient.js';
import {
  anthropicAuthHeaders,
  buildOpenAiEndpoint,
  describeProviderError,
  detectTextAiProtocol,
  getTextAiFetch,
  isTextAiModelInCooldown,
  redactSecrets,
  type TextAiProtocol
} from './textAiState.js';
import { validateExternalHttpUrl } from './urlSafety.js';
import { callAnthropicVisionExtraction, callOpenAiVisionExtraction } from './visionAiClient.js';

/** Valid 16x16 white PNG used when probing Vision OCR endpoints. */
const TEST_PROBE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFElEQVR4nGP8//8/AymAiYpgVAAAjTgBAX3rP5EAAAAASUVORK5CYII=',
  'base64'
);

/** Probe replies are tiny, but Claude 5-family models think first, so the probe allows room for that. */
const PROBE_MAX_TOKENS = 1024;

/** Connected, not connected, or resting after a rate limit / server error on its saved model. */
export function getAiConnectionStatus(provider: AiProviderId): AiConnectionSummary['status'] {
  const cfg = getAiConnectionConfig(provider);
  if (!cfg.apiKey) return 'not_connected';
  if (provider === 'gemini') {
    return getGeminiCandidateModels().every(isGeminiModelCoolingDown) ? 'cooling_down' : 'connected';
  }
  return cfg.model && isTextAiModelInCooldown(cfg.model) ? 'cooling_down' : 'connected';
}

/**
 * Lists model IDs from a DeepSeek or OpenAI-compatible connection (`GET <baseUrl>/models`) with its saved key.
 * `baseUrlOverride` (OpenAI-compatible only) must pass the SSRF check (SEC-5).
 */
export async function listAiModels(
  provider: 'deepseek' | 'openai_compat',
  baseUrlOverride?: string
): Promise<{ ok: true; models: string[]; baseUrl: string } | { ok: false; error: string }> {
  const cfg = getAiConnectionConfig(provider);
  if (!cfg.apiKey) return { ok: false, error: 'Save an API key for this connection first.' };

  const rawBaseUrl = ((provider === 'openai_compat' ? baseUrlOverride : undefined) ?? cfg.baseUrl)
    .trim()
    .replace(/\/+$/, '');
  const urlCheck = validateExternalHttpUrl(rawBaseUrl);
  if (!urlCheck.valid) return { ok: false, error: urlCheck.reason };

  const isAnthropic = rawBaseUrl.toLowerCase().includes('anthropic.com');
  const headers: Record<string, string> = isAnthropic
    ? anthropicAuthHeaders(cfg.apiKey, rawBaseUrl)
    : { Authorization: `Bearer ${cfg.apiKey}` };

  try {
    const res = await getTextAiFetch()(buildOpenAiEndpoint(rawBaseUrl, '/models'), {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(10_000)
    });
    if (!res.ok)
      return { ok: false, error: `Could not list models (${await describeProviderError(res, cfg.apiKey)}).` };

    const payload = (await res.json()) as {
      data?: Array<{ id?: unknown }>;
      models?: Array<{ id?: unknown; name?: unknown } | string>;
    };
    const ids = new Set<string>();
    for (const item of payload?.data ?? []) {
      if (typeof item?.id === 'string' && item.id.trim()) ids.add(item.id.trim());
    }
    for (const item of payload?.models ?? []) {
      if (typeof item === 'string' && item.trim()) ids.add(item.trim());
      else if (item && typeof item === 'object') {
        const candidate = typeof item.id === 'string' ? item.id : typeof item.name === 'string' ? item.name : '';
        if (candidate.trim()) ids.add(candidate.trim());
      }
    }
    return { ok: true, models: [...ids].sort((a, b) => a.localeCompare(b)), baseUrl: rawBaseUrl };
  } catch (errCaught) {
    const err = asErrorLike(errCaught);
    return { ok: false, error: redactSecrets(err?.message || 'Could not reach the /models endpoint.', cfg.apiKey) };
  }
}

export interface AiTestResult {
  ok: boolean;
  provider: AiProviderId;
  model: string;
  protocol: TextAiProtocol | 'gemini';
  latencyMs: number;
  message: string;
}

/**
 * Sends a tiny request to one connection with its saved key: text ("Reply with OK.") or, for
 * `mode: 'vision'`, a 16x16 image. On failure the message carries the provider's reason.
 */
export async function testAiConnection(params: {
  provider: AiProviderId;
  model?: string;
  mode?: 'text' | 'vision';
  /** OpenAI-compatible only: the feature's API format. */
  protocol?: AiToolProtocolMode;
}): Promise<AiTestResult> {
  const { provider } = params;
  const cfg = getAiConnectionConfig(provider);
  const model = (params.model || cfg.model || (provider === 'gemini' ? getGeminiCandidateModels()[0] : '')).trim();
  const protocolMode: AiToolProtocolMode =
    provider === 'claude' ? 'anthropic' : provider === 'deepseek' ? 'openai' : (params.protocol ?? 'auto');
  const protocol: AiTestResult['protocol'] =
    provider === 'gemini' ? 'gemini' : detectTextAiProtocol(cfg.baseUrl, model, protocolMode);
  const result = (ok: boolean, latencyMs: number, message: string): AiTestResult => ({
    ok,
    provider,
    model,
    protocol,
    latencyMs,
    message
  });

  if (!cfg.apiKey) {
    return result(
      false,
      0,
      provider === 'openai_compat' && !cfg.baseUrl ? 'Save a base URL and key first.' : 'Save an API key first.'
    );
  }
  if (!model) return result(false, 0, 'Choose a model to test.');
  if (provider !== 'gemini') {
    const urlCheck = validateExternalHttpUrl(cfg.baseUrl);
    if (!urlCheck.valid) return result(false, 0, urlCheck.reason);
  }

  const errors: string[] = [];
  const onError = (message: string) => errors.push(message);
  const failed = (latencyMs: number, fallback: string) =>
    result(false, latencyMs, errors.length > 0 ? `Test failed: ${errors[errors.length - 1]}` : fallback);
  const startedAt = Date.now();
  const elapsed = () => Date.now() - startedAt;

  if (provider === 'gemini') {
    try {
      const text = await generateWithFallback(
        getAiClient(cfg.apiKey),
        { contents: [{ role: 'user', parts: [{ text: 'Reply with OK.' }] }] },
        [model],
        onError,
        { isTestProbe: true }
      );
      return text ? result(true, elapsed(), `OK · ${elapsed()}ms`) : failed(elapsed(), `${model} did not respond.`);
    } catch (errCaught) {
      onError(redactSecrets(asErrorLike(errCaught)?.message || String(errCaught), cfg.apiKey));
      return failed(elapsed(), `${model} did not respond.`);
    }
  }

  const override = { apiKey: cfg.apiKey, baseUrl: cfg.baseUrl, model, protocol: protocolMode, onError };
  if (params.mode === 'vision') {
    const probe = {
      mimeType: 'image/png',
      userPrompt: 'Reply with JSON {"ok":true}.',
      maxTokens: PROBE_MAX_TOKENS,
      timeoutMs: 30_000
    };
    const ok =
      protocol === 'anthropic'
        ? Boolean(
            await callAnthropicVisionExtraction({ ...probe, base64Data: TEST_PROBE_PNG.toString('base64') }, override)
          )
        : Boolean(await callOpenAiVisionExtraction({ ...probe, buffer: TEST_PROBE_PNG }, override));
    return ok
      ? result(true, elapsed(), `Vision OK · ${elapsed()}ms`)
      : failed(elapsed(), `${model} did not accept image input (or timed out).`);
  }

  const out = await callTextAiCompletionDetailed(
    {
      userPrompt: 'Reply with OK.',
      temperature: 0,
      maxTokens: PROBE_MAX_TOKENS,
      effort: 'low',
      timeoutMs: 30_000,
      privacyClass: 'public_tender',
      protocolOverride: protocolMode,
      onError
    },
    override
  );
  return out ? result(true, elapsed(), `OK · ${elapsed()}ms`) : failed(elapsed(), `${model} did not respond.`);
}
