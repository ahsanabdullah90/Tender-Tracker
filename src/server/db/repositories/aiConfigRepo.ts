import {
  isValidAiToolId,
  type AiToolId,
  type AiToolProtocolMode,
  type AiToolProviderMode,
  type AiToolRouteConfig,
  type AiToolRoutingMap
} from '../../../shared/aiTools.js';
import { getAppSetting, setAppSetting } from './appSettingsRepo.js';
import { getDeepSeekConfig } from './systemRepo.js';

export const TEXT_AI_FALLBACK_MODEL_KEY = 'text_ai_fallback_model';
export const TEXT_AI_TOOL_MODELS_KEY = 'text_ai_tool_models';

const VALID_PROVIDER_MODES = new Set<AiToolProviderMode>(['auto', 'text_ai', 'gemini']);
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

/**
 * Resolves the effective Text AI enabled flag, provider, model chain, protocol, and override flags
 * for a given `toolId` (or the default engine when `toolId` is omitted).
 */
export function resolveTextAiConfigForTool(toolId?: AiToolId): ResolvedToolAiConfig {
  const baseCfg = getDeepSeekConfig();
  const globalFallback = getTextAiFallbackModel();
  const toolCfg = toolId ? getTextAiToolModels()[toolId] : undefined;

  const explicitModel = toolCfg?.model?.trim() || '';
  const primaryModel = explicitModel || baseCfg.model;

  const seen = new Set<string>();
  const candidateModels: string[] = [];
  for (const candidate of [primaryModel, toolCfg?.fallbackModel?.trim(), globalFallback, baseCfg.model]) {
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    candidateModels.push(candidate);
  }

  return {
    enabled: toolCfg?.enabled !== false,
    apiKey: baseCfg.apiKey,
    baseUrl: baseCfg.baseUrl,
    model: primaryModel,
    candidateModels,
    provider: toolCfg?.provider ?? 'auto',
    protocol: toolCfg?.protocol ?? 'auto',
    hasExplicitModel: Boolean(explicitModel)
  };
}
