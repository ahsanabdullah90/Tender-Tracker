/**
 * AI connections: one key (sealed, `SECRET_SETTING_KEYS`) and model per provider, plus the base URL of the
 * OpenAI-compatible connection. DeepSeek and Anthropic endpoints are fixed. Which feature uses which
 * connection is `text_ai_tool_models` (aiConfigRepo).
 */
import type Database from 'better-sqlite3';
import {
  AI_PROVIDER_IDS,
  AI_TOOL_IDS,
  ANTHROPIC_BASE_URL,
  CLAUDE_DEFAULT_MODEL,
  DEEPSEEK_BASE_URL,
  DEEPSEEK_V4_DEFAULT_MODEL,
  LEGACY_TEXT_AI_PROVIDER,
  type AiProviderId
} from '../../../shared/aiTools.js';
import { db } from '../connection.js';
import { getAppSetting, memoizeUntilWrite, setAppSetting } from './appSettingsRepo.js';

export const DEFAULT_DEEPSEEK_BASE_URL = DEEPSEEK_BASE_URL;
export const DEFAULT_DEEPSEEK_MODEL = DEEPSEEK_V4_DEFAULT_MODEL;
export const DEFAULT_ANTHROPIC_BASE_URL = ANTHROPIC_BASE_URL;
export const DEFAULT_ANTHROPIC_MODEL = CLAUDE_DEFAULT_MODEL;

/** Where a connection's key comes from: saved in the app, or the `.env` fallback. */
export type AiKeySource = 'own' | 'env' | null;

export interface AiConnectionConfig {
  provider: AiProviderId;
  apiKey: string | null;
  keySource: AiKeySource;
  baseUrl: string;
  /** '' means "no model chosen" (Gemini then tries its own list; OpenAI-compatible needs one). */
  model: string;
  /** Claude only: Anthropic workspace ID, sent as `anthropic-workspace-id` (keys not scoped to a workspace need it). */
  workspaceId?: string;
}

/** Keys and settings per connection. */
const SETTING_KEYS = {
  deepseek: { key: 'deepseek_api_key', model: 'deepseek_model', env: 'DEEPSEEK_API_KEY', envModel: 'DEEPSEEK_MODEL' },
  claude: { key: 'anthropic_api_key', model: 'anthropic_model', env: 'ANTHROPIC_API_KEY', envModel: undefined },
  gemini: { key: 'gemini_api_key', model: 'gemini_model', env: 'GEMINI_API_KEY', envModel: undefined },
  openai_compat: { key: 'openai_compat_api_key', model: 'openai_compat_model', env: undefined, envModel: undefined }
} as const;
export const OPENAI_COMPAT_BASE_URL_KEY = 'openai_compat_base_url';
export const ANTHROPIC_WORKSPACE_ID_KEY = 'anthropic_workspace_id';

/** Saved Anthropic workspace ID ('' when none). */
export function getAnthropicWorkspaceId(): string {
  return (getAppSetting(ANTHROPIC_WORKSPACE_ID_KEY) || '').trim();
}

const PLACEHOLDER_KEYS = new Set(['MY_DEEPSEEK_API_KEY', 'MY_ANTHROPIC_API_KEY', 'MY_GEMINI_API_KEY']);

function usableKey(value: string | null | undefined): string | null {
  const v = value?.trim();
  return v && !PLACEHOLDER_KEYS.has(v) ? v : null;
}

function resolveKey(provider: AiProviderId): { apiKey: string | null; keySource: AiKeySource } {
  const names = SETTING_KEYS[provider];
  const own = usableKey(getAppSetting(names.key));
  if (own) return { apiKey: own, keySource: 'own' };
  // A retired DEEPSEEK_BASE_URL pointing elsewhere means DEEPSEEK_API_KEY is not a DeepSeek key: never send it there.
  const legacyEnvUrl = process.env.DEEPSEEK_BASE_URL?.trim().toLowerCase();
  const foreignEnvKey = provider === 'deepseek' && Boolean(legacyEnvUrl) && !legacyEnvUrl!.includes('deepseek.com');
  const env = names.env && !foreignEnvKey ? usableKey(process.env[names.env]) : null;
  return { apiKey: env, keySource: env ? 'env' : null };
}

function savedModel(provider: AiProviderId): string {
  const names = SETTING_KEYS[provider];
  const raw = getAppSetting(names.model) || (names.envModel ? process.env[names.envModel] : '') || '';
  return raw.trim();
}

export function getDeepSeekConfig(): AiConnectionConfig {
  return {
    provider: 'deepseek',
    ...resolveKey('deepseek'),
    baseUrl: DEFAULT_DEEPSEEK_BASE_URL,
    model: savedModel('deepseek') || DEFAULT_DEEPSEEK_MODEL
  };
}

export function getAnthropicConfig(): AiConnectionConfig {
  return {
    provider: 'claude',
    ...resolveKey('claude'),
    baseUrl: DEFAULT_ANTHROPIC_BASE_URL,
    model: savedModel('claude') || DEFAULT_ANTHROPIC_MODEL,
    workspaceId: getAnthropicWorkspaceId()
  };
}

export function getOpenAiCompatConfig(): AiConnectionConfig {
  const baseUrl = (getAppSetting(OPENAI_COMPAT_BASE_URL_KEY) || '').trim().replace(/\/+$/, '');
  const key = resolveKey('openai_compat');
  // A key without an endpoint has nowhere to go, so the connection counts as not connected.
  return {
    provider: 'openai_compat',
    ...(baseUrl ? key : { apiKey: null, keySource: null }),
    baseUrl,
    model: savedModel('openai_compat')
  };
}

export function getGeminiConfig(): AiConnectionConfig {
  return {
    provider: 'gemini',
    ...resolveKey('gemini'),
    baseUrl: 'https://generativelanguage.googleapis.com',
    model: savedModel('gemini')
  };
}

export function getGeminiApiKey(): string | null {
  return resolveKey('gemini').apiKey;
}

export function getDeepSeekApiKey(): string | null {
  return resolveKey('deepseek').apiKey;
}

function readAiConnectionConfig(provider: AiProviderId): AiConnectionConfig {
  switch (provider) {
    case 'deepseek':
      return getDeepSeekConfig();
    case 'claude':
      return getAnthropicConfig();
    case 'gemini':
      return getGeminiConfig();
    case 'openai_compat':
      return getOpenAiCompatConfig();
  }
}

const CONNECTION_ENV_NAMES = [
  'DEEPSEEK_BASE_URL',
  'DEEPSEEK_API_KEY',
  'DEEPSEEK_MODEL',
  'ANTHROPIC_API_KEY',
  'GEMINI_API_KEY'
];
const memoizedConnectionConfigs = memoizeUntilWrite(
  () => new Map(AI_PROVIDER_IDS.map(p => [p, readAiConnectionConfig(p)] as const)),
  CONNECTION_ENV_NAMES
);

/**
 * A connection's key, model and base URL. Every AI call resolves this several times, so the four
 * configs (each a sealed-key open) are read once and reused until the database is written (AI-14).
 */
export function getAiConnectionConfig(provider: AiProviderId): AiConnectionConfig {
  const cfg = memoizedConnectionConfigs().get(provider);
  return cfg ? { ...cfg } : readAiConnectionConfig(provider);
}

export interface AiConnectionInput {
  /** New key; '' or null removes the saved key. Omit to keep it. */
  apiKey?: string | null;
  /** New model; '' or null resets to the provider default. Omit to keep it. */
  model?: string | null;
  /** OpenAI-compatible only. */
  baseUrl?: string | null;
  /** Claude only: workspace ID; '' or null removes it. Omit to keep it. */
  workspaceId?: string | null;
}

export function setAiConnection(provider: AiProviderId, input: AiConnectionInput): AiConnectionConfig {
  const names = SETTING_KEYS[provider];
  if (input.apiKey !== undefined) setAppSetting(names.key, input.apiKey?.trim() || null);
  if (input.model !== undefined) setAppSetting(names.model, input.model?.trim().slice(0, 160) || null);
  if (provider === 'openai_compat' && input.baseUrl !== undefined) {
    setAppSetting(OPENAI_COMPAT_BASE_URL_KEY, input.baseUrl?.trim().replace(/\/+$/, '') || null);
  }
  if (provider === 'claude' && input.workspaceId !== undefined) {
    setAppSetting(ANTHROPIC_WORKSPACE_ID_KEY, input.workspaceId?.trim() || null);
  }
  return getAiConnectionConfig(provider);
}

/** Legacy shared "Text AI engine" settings from before connections were split. */
const LEGACY_BASE_URL_KEY = 'deepseek_base_url';
const LEGACY_FALLBACK_MODEL_KEY = 'text_ai_fallback_model';
const TOOL_MODELS_KEY = 'text_ai_tool_models';

export type LegacyTextAiTarget = 'deepseek' | 'claude' | 'openai_compat' | null;

/**
 * One-time move of the old shared Text AI engine (`deepseek_api_key` + `deepseek_base_url` + `deepseek_model`)
 * into the connection its base URL points at, so no saved key is lost or sent to the wrong provider:
 * - deepseek.com (or no base URL): stays the DeepSeek connection;
 * - api.anthropic.com with no own Claude key: becomes the Claude key, and features that used the engine
 *   (Engine Auto or "Text AI engine only") are set to Claude so they keep the same AI;
 * - anything else (OpenRouter, OpenCode Go, custom, or Anthropic when a Claude key already exists):
 *   becomes the OpenAI-compatible connection.
 * Sealed values are copied as they are (sealing does not depend on the setting name). Engine
 * "Text AI engine only" becomes the connection the engine moved to. Idempotent: does nothing once
 * `deepseek_base_url` and `text_ai_fallback_model` are gone. Returns where the engine went.
 */
export function migrateLegacyTextAiSettings(database: Database.Database = db): LegacyTextAiTarget {
  const read = (key: string) =>
    (database.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string | null } | undefined)
      ?.value ?? null;
  const write = (key: string, value: string | null) => {
    if (value === null) database.prepare('DELETE FROM app_settings WHERE key = ?').run(key);
    else
      database
        .prepare(
          'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
        )
        .run(key, value);
  };

  const legacyUrl = read(LEGACY_BASE_URL_KEY)?.trim() ?? '';
  const hasFallback = read(LEGACY_FALLBACK_MODEL_KEY) !== null;
  if (!legacyUrl && !hasFallback) return null;

  let target: LegacyTextAiTarget = 'deepseek';
  const lower = legacyUrl.toLowerCase();
  const tx = database.transaction(() => {
    if (legacyUrl && !lower.includes('deepseek.com')) {
      const key = read('deepseek_api_key');
      const model = read('deepseek_model');
      const toClaude = lower.includes('anthropic.com') && !read('anthropic_api_key');
      if (toClaude) {
        target = 'claude';
        if (key) write('anthropic_api_key', key);
        if (model && /^claude-/i.test(model.trim()) && !read('anthropic_model')) write('anthropic_model', model);
      } else if (!read('openai_compat_api_key')) {
        target = 'openai_compat';
        if (key) write('openai_compat_api_key', key);
        write(OPENAI_COMPAT_BASE_URL_KEY, legacyUrl.replace(/\/+$/, ''));
        if (model) write('openai_compat_model', model);
      } else {
        target = null; // An OpenAI-compatible connection already exists: leave the old settings untouched.
      }
      if (target) {
        write('deepseek_api_key', null);
        write('deepseek_model', null);
      }
    }
    if (target) {
      rewriteLegacyRoutes(read, write, target);
      write(LEGACY_BASE_URL_KEY, null);
      write(LEGACY_FALLBACK_MODEL_KEY, null);
    }
  });
  tx();
  return target;
}

function rewriteLegacyRoutes(
  read: (key: string) => string | null,
  write: (key: string, value: string | null) => void,
  target: Exclude<LegacyTextAiTarget, null>
): void {
  const raw = read(TOOL_MODELS_KEY);
  let map: Record<string, Record<string, unknown>> = {};
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) map = parsed as typeof map;
    } catch {
      /* malformed JSON setting: nothing to rewrite */
      return;
    }
  }
  const toolIds = target === 'claude' ? [...new Set([...Object.keys(map), ...AI_TOOL_IDS])] : Object.keys(map);
  let changed = false;
  for (const toolId of toolIds) {
    const route = map[toolId] && typeof map[toolId] === 'object' ? { ...map[toolId] } : {};
    const provider = route.provider;
    // Scanned-document OCR on Auto already reads with the Claude key after Gemini, so it stays on Auto.
    const autoUsedEngine = target === 'claude' && provider === undefined && toolId !== 'vision_ocr';
    const usedEngine = provider === LEGACY_TEXT_AI_PROVIDER || autoUsedEngine;
    if (!usedEngine) continue;
    route.provider = target;
    if (target === 'claude') delete route.protocol;
    map[toolId] = route;
    changed = true;
  }
  if (changed) write(TOOL_MODELS_KEY, JSON.stringify(map));
}
