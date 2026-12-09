import { v, type ParseResult, type Schema } from './routeUtils.js';
import { parsePktTimeMinutes, type AiProcessingWindow } from '../../shared/aiSchedule.js';
import {
  AI_PROVIDER_IDS,
  AI_TOOL_PROVIDER_MODES,
  isValidAiToolId,
  type AiToolRouteConfig,
  type AiToolRoutingMap
} from '../../shared/aiTools.js';
import { isValidEmailAddress, parseEmailRecipients, validateSmtpHost } from '../services/smtpDigest.js';
import {
  TOAST_MIN_MATCH_SCORE_MAX,
  TOAST_MIN_MATCH_SCORE_MIN,
  USD_TO_PKR_RATE_MAX,
  USD_TO_PKR_RATE_MIN
} from '../db/index.js';

/** Request schemas for the system router (exports, AI config, extraction, retention, digest and SMTP settings). */

export const exportIcsQuerySchema = v.object({
  tenderId: v.optional(v.string({ trim: true })),
  scope: v.optional(v.oneOf(['pipeline', 'inbox', 'all'] as const))
});

/** Upload restores ride on the 15 MB JSON body limit; larger bundles are restored from data/backups. */
export const RESTORE_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;

export const restoreUploadSchema = v.object({
  base64Data: v.string({ minLength: 1, maxLength: Math.ceil((RESTORE_UPLOAD_MAX_BYTES * 4) / 3) + 128 })
});

export const fxRateSchema = v.object({
  usdToPkrRate: v.nullable(v.number({ coerce: true, min: USD_TO_PKR_RATE_MIN, max: USD_TO_PKR_RATE_MAX }))
});

export const toastAlertsSchema = v.object({
  enabled: v.optional(v.boolean()),
  minMatchScore: v.optional(v.number({ integer: true, min: TOAST_MIN_MATCH_SCORE_MIN, max: TOAST_MIN_MATCH_SCORE_MAX }))
});

export const clearTendersSchema = v.object({
  unreviewedOnly: v.optional(v.boolean())
});

export const exportCsvQuerySchema = v.object({
  track: v.optional(v.string()),
  portal: v.optional(v.string()),
  portalId: v.optional(v.string()),
  status: v.optional(v.string()),
  search: v.optional(v.string()),
  bookmarkedOnly: v.optional(v.queryBoolean()),
  corrigendumOnly: v.optional(v.queryBoolean()),
  unreadOnly: v.optional(v.queryBoolean()),
  watchingOnly: v.optional(v.queryBoolean()),
  scope: v.optional(v.oneOf(['all', 'inbox', 'pipeline'] as const))
});

const processingWindowEntrySchema: Schema<AiProcessingWindow> = (input, field = 'processingWindows') => {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, issues: [{ field, message: `${field} entries must be objects` }] };
  }
  const obj = input as Record<string, unknown>;
  const startPkt = typeof obj.startPkt === 'string' ? obj.startPkt.trim() : '';
  const endPkt = typeof obj.endPkt === 'string' ? obj.endPkt.trim() : '';
  const startMins = parsePktTimeMinutes(startPkt);
  const endMins = parsePktTimeMinutes(endPkt);
  if (startMins === null || startMins === 1440) {
    return { ok: false, issues: [{ field: `${field}.startPkt`, message: 'startPkt must be HH:MM (00:00–23:59)' }] };
  }
  if (endMins === null) {
    return { ok: false, issues: [{ field: `${field}.endPkt`, message: 'endPkt must be HH:MM (00:00–24:00)' }] };
  }
  if (!Array.isArray(obj.days) || obj.days.length === 0) {
    return { ok: false, issues: [{ field: `${field}.days`, message: 'days must include at least one day (0–6)' }] };
  }
  const days: number[] = [];
  for (const d of obj.days) {
    if (typeof d !== 'number' || !Number.isInteger(d) || d < 0 || d > 6) {
      return { ok: false, issues: [{ field: `${field}.days`, message: 'each day must be an integer 0–6' }] };
    }
    if (!days.includes(d)) days.push(d);
  }
  days.sort((a, b) => a - b);
  const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim().slice(0, 48) : 'win-1';
  const label = typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim().slice(0, 80) : 'Custom window';
  return { ok: true, value: { id, label, days, startPkt, endPkt } };
};

const processingWindowsArraySchema: Schema<AiProcessingWindow[]> = (input, field = 'processingWindows') => {
  if (!Array.isArray(input) || input.length > 6) {
    return { ok: false, issues: [{ field, message: 'processingWindows must be an array of at most 6 windows' }] };
  }
  const out: AiProcessingWindow[] = [];
  for (let i = 0; i < input.length; i++) {
    const res = processingWindowEntrySchema(input[i], `${field}[${i}]`);
    if (!res.ok) return res;
    out.push(res.value);
  }
  return { ok: true, value: out };
};

export const ingestBudgetsSchema = v.object({
  upfrontTimeBudgetSec: v.optional(v.number({ integer: true, min: 0, max: 3600 })),
  maxFileMb: v.optional(v.number({ integer: true, min: 1, max: 200 })),
  visionCallsPerScan: v.optional(v.number({ integer: true, min: 0, max: 500 })),
  visionCallsPerDay: v.optional(v.number({ integer: true, min: 0, max: 5000 })),
  aiTextCallsPerDay: v.optional(v.number({ integer: true, min: 0, max: 5000 })),
  keywordAssistEnabled: v.optional(v.boolean()),
  keywordCallsPerDay: v.optional(v.number({ integer: true, min: 0, max: 500 })),
  dailySpendCapUsd: v.optional(v.number({ min: 0, max: 1000 })),
  offPeakBatchOnly: v.optional(v.boolean()),
  autoPrepareOnTrack: v.optional(v.boolean()),
  processingWindowMode: v.optional(v.oneOf(['always', 'deepseek_offpeak', 'custom'] as const)),
  processingWindows: v.optional(processingWindowsArraySchema)
});

export const aiUsageQuerySchema = v.object({
  days: v.optional(v.number({ coerce: true, integer: true, min: 1, max: 365 }))
});

const toolRouteEntrySchema = v.object({
  enabled: v.optional(v.boolean()),
  model: v.optional(v.nullish(v.string({ trim: true, maxLength: 160 }))),
  fallbackModel: v.optional(v.nullish(v.string({ trim: true, maxLength: 160 }))),
  provider: v.optional(v.oneOf(AI_TOOL_PROVIDER_MODES)),
  fallbackProvider: v.optional(v.nullish(v.oneOf(AI_PROVIDER_IDS))),
  protocol: v.optional(v.oneOf(['auto', 'openai', 'anthropic'] as const))
});

const toolModelsMapSchema: Schema<AiToolRoutingMap> = (input, field = 'toolModels'): ParseResult<AiToolRoutingMap> => {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, issues: [{ field, message: 'toolModels must be an object keyed by tool ID' }] };
  }
  const out: AiToolRoutingMap = {};
  for (const [key, rawVal] of Object.entries(input as Record<string, unknown>)) {
    if (!isValidAiToolId(key)) {
      return { ok: false, issues: [{ field: `${field}.${key}`, message: `Unknown AI tool ID: ${key}` }] };
    }
    if (rawVal === null || rawVal === undefined) continue;
    const parsed = toolRouteEntrySchema(rawVal, `${field}.${key}`);
    if (!parsed.ok) return parsed;
    const clean: AiToolRouteConfig = {};
    if (parsed.value.enabled === false) clean.enabled = false;
    if (typeof parsed.value.model === 'string' && parsed.value.model) clean.model = parsed.value.model;
    if (typeof parsed.value.fallbackModel === 'string' && parsed.value.fallbackModel) {
      clean.fallbackModel = parsed.value.fallbackModel;
    }
    if (parsed.value.provider) clean.provider = parsed.value.provider;
    if (parsed.value.fallbackProvider) clean.fallbackProvider = parsed.value.fallbackProvider;
    if (parsed.value.protocol && parsed.value.protocol !== 'auto') clean.protocol = parsed.value.protocol;
    if (Object.keys(clean).length > 0) out[key] = clean;
  }
  return { ok: true, value: out };
};

/** Which connection each AI feature uses (`text_ai_tool_models`); `null` clears saved choices (recommended routing applies). */
export const aiToolModelsSchema = v.object({
  toolModels: v.nullable(toolModelsMapSchema)
});

/**
 * One connection's key, model and (OpenAI-compatible only) base URL. An empty `apiKey` removes the key,
 * an empty `model` resets it to the provider default; omitted fields are kept.
 */
export const aiConnectionSchema = v.object({
  provider: v.oneOf(AI_PROVIDER_IDS),
  apiKey: v.optional(v.nullish(v.string({ trim: true, maxLength: 400 }))),
  model: v.optional(v.nullish(v.string({ trim: true, maxLength: 160 }))),
  baseUrl: v.optional(v.externalHttpUrl({ requiredMessage: 'Base URL must be a valid external http(s) URL' })),
  /** Claude only: Anthropic workspace ID (`wrkspc_…`); '' removes it. */
  workspaceId: v.optional(v.nullish(v.string({ trim: true, maxLength: 100 })))
});

export const listAiModelsSchema = v.object({
  provider: v.optional(v.oneOf(['deepseek', 'openai_compat'] as const)),
  baseUrl: v.optional(v.externalHttpUrl({ requiredMessage: 'Base URL must be a valid external http(s) URL' }))
});

export const testAiModelSchema = v.object({
  provider: v.oneOf(AI_PROVIDER_IDS),
  model: v.optional(v.string({ trim: true, maxLength: 160 })),
  protocol: v.optional(v.oneOf(['auto', 'openai', 'anthropic'] as const)),
  mode: v.optional(v.oneOf(['text', 'vision'] as const))
});

export const extractFileSchema = v.object(
  {
    base64Data: v.optional(v.nonEmptyString()),
    dataBase64: v.optional(v.nonEmptyString()),
    mimeType: v.optional(v.string({ trim: true }))
  },
  {
    refine: val =>
      !val.base64Data && !val.dataBase64 ? [{ field: 'base64Data', message: 'base64Data is required' }] : null
  }
);

export const logFileQuerySchema = v.object({
  download: v.optional(v.queryBoolean())
});

export const dryRunQuerySchema = v.object({
  dryRun: v.optional(v.queryBoolean())
});

export const dryRunBodySchema = v.object({
  dryRun: v.optional(v.boolean())
});

export const retentionSettingsSchema = v.object({
  autoClean: v.optional(v.boolean()),
  graceDays: v.optional(v.number({ integer: true, min: 1, max: 365 })),
  passedDays: v.optional(v.number({ integer: true, min: 1, max: 365 }))
});

export const digestQuerySchema = v.object({
  hours: v.optional(v.number({ coerce: true, min: 1, max: 336 }))
});

export const optionalWebhookUrlSchema: Schema<string | undefined> = (input, field = 'webhookUrl') => {
  if (input === undefined) return { ok: true, value: undefined };
  if (typeof input !== 'string') {
    return { ok: false, issues: [{ field, message: `${field} must be a string` }] };
  }
  if (!input.trim()) {
    return { ok: true, value: '' };
  }
  return v.externalHttpUrl()(input, field);
};

export const optionalSmtpHostSchema: Schema<string | undefined> = (input, field = 'smtp.host') => {
  if (input === undefined) return { ok: true, value: undefined };
  if (typeof input !== 'string') {
    return { ok: false, issues: [{ field, message: `${field} must be a string` }] };
  }
  const trimmed = input.trim();
  if (!trimmed) return { ok: true, value: '' };
  const verdict = validateSmtpHost(trimmed);
  if (!verdict.valid) {
    return { ok: false, issues: [{ field, message: verdict.reason }] };
  }
  return { ok: true, value: trimmed };
};

export const optionalEmailSchema: Schema<string | undefined> = (input, field = 'smtp.from') => {
  if (input === undefined) return { ok: true, value: undefined };
  if (typeof input !== 'string') {
    return { ok: false, issues: [{ field, message: `${field} must be a string` }] };
  }
  const trimmed = input.trim();
  if (!trimmed) return { ok: true, value: '' };
  if (!isValidEmailAddress(trimmed)) {
    return { ok: false, issues: [{ field, message: `${field} must be a valid email address` }] };
  }
  return { ok: true, value: trimmed };
};

export const optionalRecipientListSchema: Schema<string | undefined> = (input, field = 'smtp.to') => {
  if (input === undefined) return { ok: true, value: undefined };
  if (typeof input !== 'string') {
    return { ok: false, issues: [{ field, message: `${field} must be a string` }] };
  }
  const trimmed = input.trim();
  if (!trimmed) return { ok: true, value: '' };
  const parsed = parseEmailRecipients(trimmed);
  if (parsed.length === 0 || parsed.length > 10) {
    return { ok: false, issues: [{ field, message: `${field} must list 1 to 10 valid email addresses` }] };
  }
  const bad = parsed.find(addr => !isValidEmailAddress(addr));
  if (bad) {
    return { ok: false, issues: [{ field, message: `Invalid recipient email address: ${bad}` }] };
  }
  return { ok: true, value: parsed.join(', ') };
};

export const digestSmtpSettingsSchema = v.object({
  enabled: v.optional(v.boolean()),
  host: optionalSmtpHostSchema,
  port: v.optional(v.number({ integer: true, min: 1, max: 65535 })),
  secure: v.optional(v.boolean()),
  user: v.optional(v.string({ trim: true })),
  pass: v.nullish(v.string()),
  clearPassword: v.optional(v.boolean()),
  from: optionalEmailSchema,
  to: optionalRecipientListSchema
});

export const digestSettingsSchema = v.object({
  enabled: v.optional(v.boolean()),
  webhookUrl: optionalWebhookUrlSchema,
  withinHours: v.optional(v.number({ min: 1, max: 336 })),
  smtp: v.optional(digestSmtpSettingsSchema)
});

export const digestTestSchema = v.object({
  channel: v.optional(v.oneOf(['webhook', 'email', 'all'] as const))
});
