import {
  isValidAiProcessingWindowMode,
  sanitizeAiProcessingWindows,
  type AiProcessingWindowConfig
} from '../../../shared/aiSchedule.js';
import {
  AI_TOOL_PROVIDER_MODES,
  isClaudeModelId,
  isDeepSeekOpenAiEndpoint,
  isValidAiToolId,
  type AiToolId,
  type AiToolProtocolMode,
  type AiToolProviderMode,
  type AiToolRouteConfig,
  type AiToolRoutingMap
} from '../../../shared/aiTools.js';
import { getAppSetting, setAppSetting } from './appSettingsRepo.js';
import { getAnthropicConfig, getDeepSeekConfig } from './systemRepo.js';

export const TEXT_AI_FALLBACK_MODEL_KEY = 'text_ai_fallback_model';
export const TEXT_AI_TOOL_MODELS_KEY = 'text_ai_tool_models';
export const AI_DAILY_SPEND_CAP_USD_KEY = 'ai_daily_spend_cap_usd';
export const AI_OFFPEAK_BATCH_ONLY_KEY = 'ai_offpeak_batch_only';
export const AI_PROCESSING_WINDOW_MODE_KEY = 'ai_processing_window_mode';
export const AI_PROCESSING_WINDOWS_KEY = 'ai_processing_windows';
export const AI_AUTO_PREPARE_ON_TRACK_KEY = 'ai_auto_prepare_on_track';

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
  if (typeof obj.provider === 'string' && VALID_PROVIDER_MODES.has(obj.provider as AiToolProviderMode)) {
    const provider = obj.provider as AiToolProviderMode;
    if (provider !== 'auto') clean.provider = provider;
  }
  if (typeof obj.protocol === 'string' && VALID_PROTOCOL_MODES.has(obj.protocol as AiToolProtocolMode)) {
    const protocol = obj.protocol as AiToolProtocolMode;
    if (protocol !== 'auto') clean.protocol = protocol;
  }

  return Object.keys(clean).length > 0 ? clean : null;
}

export function normalizeToolModelsMap(raw: unknown): AiToolRoutingMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: AiToolRoutingMap = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isValidAiToolId(key)) continue;
    const sanitized = sanitizeToolRouteConfig(value);
    if (sanitized) out[key] = sanitized;
  }
  return out;
}

export function getTextAiFallbackModel(): string | null {
  const raw = getAppSetting(TEXT_AI_FALLBACK_MODEL_KEY);
  return raw && raw.trim() ? raw.trim() : null;
}

export function setTextAiFallbackModel(model: string | null): void {
  const trimmed = typeof model === 'string' ? model.trim().slice(0, 160) : '';
  setAppSetting(TEXT_AI_FALLBACK_MODEL_KEY, trimmed || null);
}

export function getTextAiToolModels(): AiToolRoutingMap {
  const raw = getAppSetting(TEXT_AI_TOOL_MODELS_KEY);
  if (!raw) return {};
  try {
    return normalizeToolModelsMap(JSON.parse(raw));
  } catch {
    /* malformed JSON setting: ignore and fall back to empty map */
    return {};
  }
}

export function setTextAiToolModels(map: AiToolRoutingMap | null): AiToolRoutingMap {
  if (!map) {
    setAppSetting(TEXT_AI_TOOL_MODELS_KEY, null);
    return {};
  }
  const normalized = normalizeToolModelsMap(map);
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
  provider: AiToolProviderMode;
  protocol: AiToolProtocolMode;
  hasExplicitModel: boolean;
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
 * Resolves the effective Text AI enabled flag, provider, model chain, protocol, and override flags
 * for a given `toolId` (or the default engine when `toolId` is omitted). A tool routed to `claude`
 * gets the dedicated Anthropic key, base URL and model, never the Text AI engine's key.
 */
export function resolveTextAiConfigForTool(toolId?: AiToolId): ResolvedToolAiConfig {
  const toolCfg = toolId ? getTextAiToolModels()[toolId] : undefined;
  const explicitModel = toolCfg?.model?.trim() || '';
  const provider = toolCfg?.provider ?? 'auto';

  if (provider === 'claude') {
    const claude = getAnthropicConfig();
    // Models picked for another engine (e.g. deepseek-v4-pro left over from the DeepSeek split) are skipped.
    const claudeModel = isClaudeModelId(explicitModel) ? explicitModel : '';
    const claudeFallback = isClaudeModelId(toolCfg?.fallbackModel) ? toolCfg?.fallbackModel : undefined;
    const primaryModel = claudeModel || claude.model;
    return {
      enabled: toolCfg?.enabled !== false,
      apiKey: claude.apiKey,
      baseUrl: claude.baseUrl,
      model: primaryModel,
      candidateModels: dedupeModels([primaryModel, claudeFallback, claude.model]),
      provider,
      protocol: 'anthropic',
      hasExplicitModel: Boolean(claudeModel)
    };
  }

  const baseCfg = getDeepSeekConfig();
  const primaryModel = explicitModel || baseCfg.model;
  // DeepSeek's /v1 endpoint only speaks the OpenAI format: never send its key there in Anthropic format.
  const protocol =
    toolCfg?.protocol === 'anthropic' && isDeepSeekOpenAiEndpoint(baseCfg.baseUrl)
      ? 'auto'
      : (toolCfg?.protocol ?? 'auto');

  return {
    enabled: toolCfg?.enabled !== false,
    apiKey: baseCfg.apiKey,
    baseUrl: baseCfg.baseUrl,
    model: primaryModel,
    candidateModels: dedupeModels([primaryModel, toolCfg?.fallbackModel, getTextAiFallbackModel(), baseCfg.model]),
    provider,
    protocol,
    hasExplicitModel: Boolean(explicitModel)
  };
}

/** True when `toolId` resolves to an AI key (Text AI engine or, for Claude-routed tools, the Claude key). */
export function hasTextAiKeyForTool(toolId?: AiToolId): boolean {
  return Boolean(resolveTextAiConfigForTool(toolId).apiKey);
}

export function getAiDailySpendCapUsd(): number {
  const raw = getAppSetting(AI_DAILY_SPEND_CAP_USD_KEY);
  const parsed = raw ? parseFloat(raw) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function setAiDailySpendCapUsd(usd: number | null): number {
  if (usd === null || !Number.isFinite(usd) || usd <= 0) {
    setAppSetting(AI_DAILY_SPEND_CAP_USD_KEY, null);
    return 0;
  }
  const clamped = Math.min(1000, Math.round(usd * 100) / 100);
  if (clamped <= 0) {
    setAppSetting(AI_DAILY_SPEND_CAP_USD_KEY, null);
    return 0;
  }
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
