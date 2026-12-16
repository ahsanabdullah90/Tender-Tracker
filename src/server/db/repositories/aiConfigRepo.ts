import {
  isAiConnectionAllowedNow,
  isValidAiProcessingWindowMode,
  sanitizeAiProcessingWindows,
  type AiProcessingWindowConfig
} from '../../../shared/aiSchedule.js';
import {
  AI_TOOL_IDS,
  AI_TOOL_PROVIDER_MODES,
  AUTO_TEXT_PROVIDERS,
  DEFAULT_AI_DAILY_SPEND_CAP_USD,
  RECOMMENDED_TOOL_ROUTING,
  isAiProviderId,
  isClaudeModelId,
  breaksClaudeOnlyRule,
  isFallbackAllowed,
  isFirmPrivateTool,
  isNonGeminiProvider,
  isValidAiToolId,
  LEGACY_TEXT_AI_PROVIDER,
  type AiProviderId,
  type AiToolId,
  type AiToolProtocolMode,
  type AiToolProviderMode,
  type AiToolRouteConfig,
  type AiToolRoutingMap
} from '../../../shared/aiTools.js';
import { getAppSetting, memoizeUntilWrite, setAppSetting } from './appSettingsRepo.js';
import { getAiConnectionConfig, type AiConnectionConfig } from './aiConnectionsRepo.js';

const TEXT_AI_TOOL_MODELS_KEY = 'text_ai_tool_models';
const AI_DAILY_SPEND_CAP_USD_KEY = 'ai_daily_spend_cap_usd';
const AI_OFFPEAK_BATCH_ONLY_KEY = 'ai_offpeak_batch_only';
const AI_PROCESSING_WINDOW_MODE_KEY = 'ai_processing_window_mode';
const AI_PROCESSING_WINDOWS_KEY = 'ai_processing_windows';
const AI_AUTO_PREPARE_ON_TRACK_KEY = 'ai_auto_prepare_on_track';

const VALID_PROVIDER_MODES = new Set<AiToolProviderMode>(AI_TOOL_PROVIDER_MODES);
const VALID_PROTOCOL_MODES = new Set<AiToolProtocolMode>(['auto', 'openai', 'anthropic']);

function sanitizeToolRouteConfig(raw: unknown): AiToolRouteConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const clean: AiToolRouteConfig = {};

  if (obj.enabled === false) {
    clean.enabled = false;
  }
  if (typeof obj.model === 'string' && obj.model.trim()) {
    clean.model = obj.model.trim().slice(0, 160);
  }
  if (typeof obj.fallbackModel === 'string' && obj.fallbackModel.trim()) {
    clean.fallbackModel = obj.fallbackModel.trim().slice(0, 160);
  }
  // "Text AI engine only" from before the connection split reads as DeepSeek (startup migration
  // already moved it to the engine's new connection where that was not DeepSeek).
  const rawProvider = obj.provider === LEGACY_TEXT_AI_PROVIDER ? 'deepseek' : obj.provider;
  if (typeof rawProvider === 'string' && VALID_PROVIDER_MODES.has(rawProvider as AiToolProviderMode)) {
    // An explicit "auto" is kept: it marks the feature as set by hand (RECOMMENDED_TOOL_ROUTING skips it).
    clean.provider = rawProvider as AiToolProviderMode;
  }
  if (isAiProviderId(obj.fallbackProvider)) {
    clean.fallbackProvider = obj.fallbackProvider;
  }
  if (typeof obj.protocol === 'string' && VALID_PROTOCOL_MODES.has(obj.protocol as AiToolProtocolMode)) {
    const protocol = obj.protocol as AiToolProtocolMode;
    if (protocol !== 'auto') clean.protocol = protocol;
  }

  return Object.keys(clean).length > 0 ? clean : null;
}

function normalizeToolModelsMap(raw: unknown): AiToolRoutingMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: AiToolRoutingMap = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isValidAiToolId(key)) continue;
    const sanitized = sanitizeToolRouteConfig(value);
    if (!sanitized) continue;
    // A firm-private feature saved on another engine (older settings) reads as Claude, with no other backup.
    if (breaksClaudeOnlyRule(key, sanitized)) {
      sanitized.provider = 'claude';
      delete sanitized.fallbackProvider;
      delete sanitized.fallbackModel;
      if (sanitized.model && !modelFitsConnection('claude', sanitized.model)) delete sanitized.model;
    }
    out[key] = sanitized;
  }
  return out;
}

/** Feature choices exactly as saved by the operator. */
export function getSavedTextAiToolModels(): AiToolRoutingMap {
  const raw = getAppSetting(TEXT_AI_TOOL_MODELS_KEY);
  if (!raw) return {};
  try {
    return normalizeToolModelsMap(JSON.parse(raw));
  } catch {
    /* malformed JSON setting: ignore and fall back to empty map */
    return {};
  }
}

/**
 * Feature choices in effect: the saved choice for each feature, else `RECOMMENDED_TOOL_ROUTING` when
 * that preset's main connection has a key (so a missing Claude key leaves the feature on Auto as before).
 */
export function getTextAiToolModels(): AiToolRoutingMap {
  // A copy of the memoized map, so a caller that edits it never changes the cached one (AI-14).
  return Object.fromEntries(
    Object.entries(memoizedToolModels()).map(([toolId, route]) => [toolId, { ...route }])
  ) as AiToolRoutingMap;
}

const memoizedToolModels = memoizeUntilWrite(() => {
  const out: AiToolRoutingMap = { ...getSavedTextAiToolModels() };
  for (const toolId of AI_TOOL_IDS) {
    const recommended = RECOMMENDED_TOOL_ROUTING[toolId];
    if (out[toolId] || !recommended?.provider || recommended.provider === 'auto') continue;
    if (isAiConnectionConfigured(recommended.provider)) out[toolId] = { ...recommended };
  }
  return out;
}, ['DEEPSEEK_BASE_URL', 'DEEPSEEK_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY']);

export function setTextAiToolModels(map: AiToolRoutingMap | null): AiToolRoutingMap {
  if (!map) {
    setAppSetting(TEXT_AI_TOOL_MODELS_KEY, null);
    return {};
  }
  const normalized = normalizeToolModelsMap(map);
  if (normalized.keyword_assist?.enabled !== false && getAppSetting('ai_keyword_assist_enabled') === 'false') {
    setAppSetting('ai_keyword_assist_enabled', null);
  }
  if (Object.keys(normalized).length === 0) {
    setAppSetting(TEXT_AI_TOOL_MODELS_KEY, null);
    return {};
  }
  setAppSetting(TEXT_AI_TOOL_MODELS_KEY, JSON.stringify(normalized));
  return normalized;
}

export interface ResolvedToolAiConfig {
  enabled: boolean;
  apiKey: string | null;
  baseUrl: string;
  model: string;
  candidateModels: string[];
  /** The Engine chosen for the tool (`auto` or a connection). */
  provider: AiToolProviderMode;
  /** The connection the tool's text requests go to (`auto` resolved). */
  connection: AiProviderId;
  protocol: AiToolProtocolMode;
  hasExplicitModel: boolean;
  /** Backup on another connection (`fallbackProvider`), or null. Gemini backups carry no text key. */
  fallback: ResolvedFallbackRoute | null;
  /** A text connection with a key is reachable: the main one or the backup. */
  hasTextRoute: boolean;
  /** Gemini may be used: the Engine allows it (Auto/Gemini) or Gemini is the backup. */
  geminiAllowed: boolean;
}

interface ResolvedFallbackRoute {
  connection: AiProviderId;
  apiKey: string | null;
  baseUrl: string;
  candidateModels: string[];
  protocol: AiToolProtocolMode;
}

function connectionProtocol(connection: AiProviderId, toolCfg: AiToolRouteConfig | undefined): AiToolProtocolMode {
  // DeepSeek's /v1 only speaks the OpenAI format and api.anthropic.com only its own; the API format
  // choice applies to OpenAI-compatible gateways.
  if (connection === 'claude') return 'anthropic';
  if (connection === 'openai_compat') return toolCfg?.protocol ?? 'auto';
  return connection === 'deepseek' ? 'openai' : 'auto';
}

/** True when a connection has a usable key (the OpenAI-compatible one also needs its base URL). */
function isAiConnectionConfigured(provider: AiProviderId): boolean {
  return Boolean(getAiConnectionConfig(provider).apiKey);
}

/** Connection a feature on Engine "Auto" sends text to: DeepSeek, else OpenAI-compatible. Never Claude or Gemini. */
function resolveAutoTextConnection(): AiProviderId {
  return AUTO_TEXT_PROVIDERS.find(p => isAiConnectionConfigured(p)) ?? 'deepseek';
}

/** Whether a model ID set on a feature can be sent to this connection (models are per connection). */
function modelFitsConnection(connection: AiProviderId, model: string | null | undefined): boolean {
  const m = (model || '').trim();
  if (!m) return false;
  if (connection === 'claude') return isClaudeModelId(m);
  if (connection === 'deepseek') return /^deepseek/i.test(m);
  return connection === 'openai_compat';
}

export function isAiToolEnabled(toolId: AiToolId): boolean {
  return getTextAiToolModels()[toolId]?.enabled !== false;
}

function dedupeModels(models: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of models) {
    const candidate = raw?.trim();
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    out.push(candidate);
  }
  return out;
}

/**
 * Resolves a feature's enabled flag, connection, key, model chain and API format. Engine "Auto" sends text
 * to DeepSeek, else the OpenAI-compatible connection (never Claude or Gemini); firm-private features on
 * "Auto" use Claude instead and stay off without a Claude key. A feature on Gemini gets no text key: its callers use the Gemini key.
 * A model set for another connection (e.g. `deepseek-v4-pro` on a Claude feature) is skipped.
 * A `fallbackProvider` on another connection becomes `fallback`; firm-private features keep only a
 * Claude backup (`isFallbackAllowed`), so their work never leaves Claude through a backup.
 */
export function resolveTextAiConfigForTool(toolId?: AiToolId): ResolvedToolAiConfig {
  const toolCfg = toolId ? getTextAiToolModels()[toolId] : undefined;
  // Firm-private features run on Claude only, whatever was saved; with no Claude key they stay off (D5-1, D5-3b).
  const provider: AiToolProviderMode = isFirmPrivateTool(toolId) ? 'claude' : (toolCfg?.provider ?? 'auto');
  const connection: AiProviderId = provider === 'auto' ? resolveAutoTextConnection() : provider;
  const cfg: AiConnectionConfig = getAiConnectionConfig(connection);
  const fbProvider = toolCfg?.fallbackProvider;
  const crossFallback =
    fbProvider && fbProvider !== connection && isFallbackAllowed(toolId, fbProvider) ? fbProvider : null;
  const explicitModel = modelFitsConnection(connection, toolCfg?.model) ? toolCfg!.model!.trim() : '';
  const sameConnFallback =
    (!fbProvider || fbProvider === connection) && modelFitsConnection(connection, toolCfg?.fallbackModel)
      ? toolCfg!.fallbackModel
      : undefined;
  const primaryModel = explicitModel || cfg.model;
  const apiKey = connection === 'gemini' ? null : cfg.apiKey;

  let fallback: ResolvedFallbackRoute | null = null;
  if (crossFallback) {
    const fbCfg = getAiConnectionConfig(crossFallback);
    const fbModel = modelFitsConnection(crossFallback, toolCfg?.fallbackModel) ? toolCfg!.fallbackModel : undefined;
    fallback = {
      connection: crossFallback,
      apiKey: crossFallback === 'gemini' ? null : fbCfg.apiKey,
      baseUrl: fbCfg.baseUrl,
      candidateModels: crossFallback === 'gemini' ? [] : dedupeModels([fbModel, fbCfg.model]),
      protocol: connectionProtocol(crossFallback, toolCfg)
    };
  }

  return {
    enabled: toolCfg?.enabled !== false,
    apiKey,
    baseUrl: cfg.baseUrl,
    model: primaryModel,
    candidateModels: connection === 'gemini' ? [] : dedupeModels([primaryModel, sameConnFallback, cfg.model]),
    provider,
    connection,
    protocol: connectionProtocol(connection, toolCfg),
    hasExplicitModel: Boolean(explicitModel),
    fallback,
    hasTextRoute: Boolean(apiKey) || Boolean(fallback?.apiKey),
    geminiAllowed: !isNonGeminiProvider(provider) || fallback?.connection === 'gemini'
  };
}

/** True when `toolId` reaches a text connection with a key (DeepSeek, OpenAI-compatible or Claude), main or backup. */
export function hasTextAiKeyForTool(toolId?: AiToolId): boolean {
  return resolveTextAiConfigForTool(toolId).hasTextRoute;
}

/**
 * Daily AI spend ceiling in USD: the saved number, or `DEFAULT_AI_DAILY_SPEND_CAP_USD` until one is saved
 * (D5-2). A saved 0 means the operator turned the ceiling off.
 */
export function getAiDailySpendCapUsd(): number {
  const raw = getAppSetting(AI_DAILY_SPEND_CAP_USD_KEY);
  if (raw === null || raw === undefined || raw === '') return DEFAULT_AI_DAILY_SPEND_CAP_USD;
  const parsed = parseFloat(raw);
  if (!Number.isFinite(parsed)) return DEFAULT_AI_DAILY_SPEND_CAP_USD;
  return parsed > 0 ? parsed : 0;
}

/** Saves the ceiling: a number above 0 sets it, 0 turns it off, `null` goes back to the default. */
export function setAiDailySpendCapUsd(usd: number | null): number {
  if (usd === null || !Number.isFinite(usd)) {
    setAppSetting(AI_DAILY_SPEND_CAP_USD_KEY, null);
    return DEFAULT_AI_DAILY_SPEND_CAP_USD;
  }
  const clamped = Math.min(1000, Math.max(0, Math.round(usd * 100) / 100));
  setAppSetting(AI_DAILY_SPEND_CAP_USD_KEY, clamped.toFixed(2));
  return clamped;
}

export function getAiProcessingWindowConfig(): AiProcessingWindowConfig {
  const rawMode = getAppSetting(AI_PROCESSING_WINDOW_MODE_KEY);
  const mode = isValidAiProcessingWindowMode(rawMode)
    ? rawMode
    : getAppSetting(AI_OFFPEAK_BATCH_ONLY_KEY) === 'false'
      ? 'always'
      : 'deepseek_offpeak';
  const rawWindows = getAppSetting(AI_PROCESSING_WINDOWS_KEY);
  let windows = [] as AiProcessingWindowConfig['windows'];
  if (rawWindows) {
    try {
      windows = sanitizeAiProcessingWindows(JSON.parse(rawWindows));
    } catch {
      /* malformed JSON setting: ignore and fall back to empty schedule list */
      windows = [];
    }
  }
  return { mode, windows };
}

export function setAiProcessingWindowConfig(input: Partial<AiProcessingWindowConfig>): AiProcessingWindowConfig {
  const current = getAiProcessingWindowConfig();
  const nextMode = input.mode && isValidAiProcessingWindowMode(input.mode) ? input.mode : current.mode;
  const nextWindows = input.windows !== undefined ? sanitizeAiProcessingWindows(input.windows) : current.windows;

  setAppSetting(AI_PROCESSING_WINDOW_MODE_KEY, nextMode);
  setAppSetting(AI_PROCESSING_WINDOWS_KEY, nextWindows.length > 0 ? JSON.stringify(nextWindows) : null);
  setAppSetting(AI_OFFPEAK_BATCH_ONLY_KEY, nextMode !== 'always' ? 'true' : 'false');

  return { mode: nextMode, windows: nextWindows };
}

/**
 * Whether a background AI call for `toolId` may run now (AI-13): judged on the connection the call
 * goes to first (the main one, or the backup when the main has no key), with the same rule as the
 * fit check, so Auto-Brief on Claude is never held for DeepSeek's peak hours.
 */
export function isAiToolCallAllowedNow(toolId: AiToolId, nowMs: number = Date.now()): boolean {
  const route = resolveTextAiConfigForTool(toolId);
  const firstConnection = route.apiKey || !route.fallback ? route.connection : route.fallback.connection;
  return isAiConnectionAllowedNow(firstConnection, getAiProcessingWindowConfig(), nowMs);
}

/**
 * Whether a background call for `toolId` may use its backup connection now: a DeepSeek backup behind
 * Claude stays inside the AI window (off-peak by default) even though Claude itself runs any hour.
 */
export function isAiToolFallbackAllowedNow(toolId: AiToolId, nowMs: number = Date.now()): boolean {
  const fallback = resolveTextAiConfigForTool(toolId).fallback;
  return !fallback || isAiConnectionAllowedNow(fallback.connection, getAiProcessingWindowConfig(), nowMs);
}

export function isAiOffPeakBatchOnly(): boolean {
  return getAiProcessingWindowConfig().mode !== 'always';
}

export function setAiOffPeakBatchOnly(enabled: boolean): void {
  setAiProcessingWindowConfig({ mode: enabled ? 'deepseek_offpeak' : 'always' });
}

export function isAutoPrepareOnTrackEnabled(): boolean {
  return getAppSetting(AI_AUTO_PREPARE_ON_TRACK_KEY) === 'true';
}

export function setAutoPrepareOnTrackEnabled(enabled: boolean): void {
  setAppSetting(AI_AUTO_PREPARE_ON_TRACK_KEY, enabled ? 'true' : 'false');
}
