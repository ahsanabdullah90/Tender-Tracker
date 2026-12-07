import type { AiToolProtocolMode } from '../../shared/aiTools.js';
import { getDeepSeekConfig } from '../db/index.js';

export type AiPrivacyClass = 'public_tender' | 'firm_private';
export type TextAiProtocol = 'openai' | 'anthropic';
export type TextAiFetchFn = (url: string, init: RequestInit) => Promise<Response>;

export const ANTHROPIC_API_VERSION = '2023-06-01';
export const OVERLOAD_COOLDOWN_MS = 60 * 1000;
export const QUOTA_COOLDOWN_MS = 30 * 60 * 1000;

const modelCooldowns = new Map<string, number>();
let customFetchFn: TextAiFetchFn | null = null;

function cooldownKey(model: string): string {
  return model.trim().toLowerCase();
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

export function markTextAiModelCooldown(model: string, status: number): void {
  const key = cooldownKey(model);
  if (!key) return;
  const duration = status === 429 ? QUOTA_COOLDOWN_MS : OVERLOAD_COOLDOWN_MS;
  modelCooldowns.set(key, Date.now() + duration);
}

export function isTextAiModelInCooldown(model: string): boolean {
  const key = cooldownKey(model);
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
