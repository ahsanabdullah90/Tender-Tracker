import { getDeepSeekConfig } from '../db/index.js';

export type AiPrivacyClass = 'public_tender' | 'firm_private';

export interface TextAiConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
}

export interface TextAiCompletionParams {
  systemPrompt?: string;
  userPrompt: string;
  jsonMode?: boolean;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  privacyClass: AiPrivacyClass;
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

  const endpoint = `${baseUrl}/chat/completions`;
  const messages: Array<{ role: 'system' | 'user'; content: string }> = [];
  if (params.systemPrompt && params.systemPrompt.trim()) {
    messages.push({ role: 'system', content: params.systemPrompt.trim() });
  }
  messages.push({ role: 'user', content: params.userPrompt });

  const body: Record<string, unknown> = {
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

  const doFetch = customFetchFn ?? fetch;
  try {
    const res = await doFetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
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

    const payload = (await res.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
    };
    const content = payload?.choices?.[0]?.message?.content;
    return typeof content === 'string' && content.trim() ? content.trim() : null;
  } catch (err: any) {
    console.warn(`[TextAI:${params.privacyClass}] Completion error:`, err?.message || String(err));
    return null;
  }
}
