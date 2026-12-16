/** Shared registry of AI tools, provider presets, and per-tool routing configuration. */

export const AI_TOOL_IDS = [
  'proposal_studio',
  'gap_analysis',
  'vault_extract',
  'vault_ocr',
  'auto_brief',
  'tender_summary',
  'keyword_assist',
  'tender_fit',
  'scraper_heal',
  'vision_ocr',
  'tender_chat',
  'eligibility_check'
] as const;

export type AiToolId = (typeof AI_TOOL_IDS)[number];

/** The AI services the operator can connect, each with its own key (Settings & data > AI Tools > Connections). */
export const AI_PROVIDER_IDS = ['deepseek', 'claude', 'gemini', 'openai_compat'] as const;
export type AiProviderId = (typeof AI_PROVIDER_IDS)[number];

export const AI_PROVIDER_LABELS: Record<AiProviderId, string> = {
  deepseek: 'DeepSeek',
  claude: 'Anthropic Claude',
  gemini: 'Google Gemini',
  openai_compat: 'OpenRouter / other OpenAI-compatible'
};

/** Text providers a feature on Auto may use, in order. Claude and Gemini are only used where chosen. */
export const AUTO_TEXT_PROVIDERS = ['deepseek', 'openai_compat'] as const;

export function isAiProviderId(value: unknown): value is AiProviderId {
  return typeof value === 'string' && (AI_PROVIDER_IDS as readonly string[]).includes(value);
}

/** A feature's Engine: Auto or one connection. */
export type AiToolProviderMode = 'auto' | AiProviderId;
export const AI_TOOL_PROVIDER_MODES = ['auto', ...AI_PROVIDER_IDS] as const;
/** Engine value saved before connections were split; it meant "the one Text AI engine" and now reads as DeepSeek. */
export const LEGACY_TEXT_AI_PROVIDER = 'text_ai';
export type AiToolProtocolMode = 'auto' | 'openai' | 'anthropic';

/** True when a tool is pinned to a text connection (DeepSeek, OpenAI-compatible or Claude) and never falls back to Gemini. */
export function isNonGeminiProvider(provider: AiToolProviderMode | undefined): boolean {
  return provider === 'deepseek' || provider === 'openai_compat' || provider === 'claude';
}

/** Status of one connection, as `GET /api/storage` (`ai_connections`) and `GET /api/ai/status` report it. */
export interface AiConnectionSummary {
  provider: AiProviderId;
  configured: boolean;
  maskedKey: string | null;
  /** `own` = saved in the app (sealed); `env` = from `.env`. */
  keySource: 'own' | 'env' | null;
  /** Saved model; '' means the provider's automatic choice (Gemini only). */
  model: string;
  /** Endpoint the key is sent to (fixed except for `openai_compat`). */
  baseUrl: string;
  /** Claude only: saved Anthropic workspace ID ('' when none). */
  workspaceId?: string;
  status: 'connected' | 'not_connected' | 'cooling_down';
}

export type AiConnectionsMap = Record<AiProviderId, AiConnectionSummary>;

export interface AiToolRouteConfig {
  enabled?: boolean;
  model?: string;
  fallbackModel?: string;
  /**
   * Backup connection tried when the main one fails, cools down or has no key; `fallbackModel` then
   * belongs to it. Unset = backup model on the same connection. Firm-private features accept only Claude.
   */
  fallbackProvider?: AiProviderId;
  /** `auto` is kept when chosen by hand so the recommended routing does not replace it. */
  provider?: AiToolProviderMode;
  protocol?: AiToolProtocolMode;
}

export type AiToolRoutingMap = Partial<Record<AiToolId, AiToolRouteConfig>>;

export interface AiToolDefinition {
  id: AiToolId;
  label: string;
  description: string;
  privacyClass: 'firm_private' | 'public_tender';
  supportsGeminiOverride: boolean;
  isVision?: boolean;
}

export const AI_TOOL_DEFINITIONS: readonly AiToolDefinition[] = [
  {
    id: 'proposal_studio',
    label: 'Proposal Studio',
    description: 'Drafts technical packs, custom outlines, and section redrafts.',
    privacyClass: 'firm_private',
    supportsGeminiOverride: false
  },
  {
    id: 'gap_analysis',
    label: 'Compliance Gap Analyzer',
    description: 'Cross-checks RFP eligibility requirements against your Firm Vault.',
    privacyClass: 'firm_private',
    supportsGeminiOverride: false
  },
  {
    id: 'vault_extract',
    label: 'Firm Vault Card Extraction',
    description: 'Extracts project credentials, CVs, and statutory cards from uploaded docs.',
    privacyClass: 'firm_private',
    supportsGeminiOverride: false
  },
  {
    id: 'vault_ocr',
    label: 'Firm Vault Scan OCR',
    description: 'Reads scanned PDFs and certificate images (PEC, SECP, NTN, completion certs) uploaded to Firm Vault.',
    privacyClass: 'firm_private',
    supportsGeminiOverride: false,
    isVision: true
  },
  {
    id: 'auto_brief',
    label: 'Background Tender Summary',
    description:
      'Automatically builds the structured Summary and bid quick-facts from tender documents and notices in the background.',
    privacyClass: 'public_tender',
    supportsGeminiOverride: true
  },
  {
    id: 'tender_summary',
    label: 'Tender Summary & BidBrief',
    description: 'Summarizes digital PDFs, DOCX, local OCR cleanup, and Paste-URL listings.',
    privacyClass: 'public_tender',
    supportsGeminiOverride: true
  },
  {
    id: 'keyword_assist',
    label: 'AI Keyword Suggestions',
    description: 'Suggests positive words, ignore words, and starter groups in Keywords.',
    privacyClass: 'public_tender',
    supportsGeminiOverride: true
  },
  {
    id: 'tender_fit',
    label: 'Tender Fit Check',
    description:
      'Scores open and filtered-out tenders against your line of work; DeepSeek calls wait for off-peak hours.',
    privacyClass: 'public_tender',
    supportsGeminiOverride: false
  },
  {
    id: 'scraper_heal',
    label: 'Scraper Self-Healing',
    description: 'Extracts tender lists and discovers tender links when a portal redesigns.',
    privacyClass: 'public_tender',
    supportsGeminiOverride: true
  },
  {
    id: 'vision_ocr',
    label: 'Scanned Document Vision OCR',
    description: 'Reads scanned PDFs, newspaper clippings, and uploaded notice images.',
    privacyClass: 'public_tender',
    supportsGeminiOverride: true,
    isVision: true
  },
  {
    id: 'tender_chat',
    label: 'Tender Document Chat',
    description: "Answers your questions from one tender's documents, citing file and page.",
    privacyClass: 'public_tender',
    supportsGeminiOverride: false
  },
  {
    id: 'eligibility_check',
    label: 'RFP Eligibility Gate',
    description:
      'Reads the knockout clauses of a tender (registrations, PEC category, turnover, similar projects, JV rules) with their page numbers. Only the public tender text is sent; matching against your Firm Vault runs on this PC.',
    privacyClass: 'public_tender',
    supportsGeminiOverride: false
  }
] as const;

export const DEEPSEEK_V4_DEFAULT_MODEL = 'deepseek-flash';
const DEEPSEEK_V4_PRO_MODEL = 'deepseek-v4-pro';
/** DeepSeek's OpenAI-format endpoint; the DeepSeek connection always uses it. */
export const DEEPSEEK_BASE_URL = 'https://api.deepseek.com/v1';
export const DEEPSEEK_MODEL_SUGGESTIONS = [DEEPSEEK_V4_DEFAULT_MODEL, DEEPSEEK_V4_PRO_MODEL] as const;
export const ANTHROPIC_BASE_URL = 'https://api.anthropic.com/v1';
const DEFAULT_OPENCODE_GO_BASE_URL = 'https://opencode.ai/zen/go/v1';
const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
/** Base URL presets offered on the OpenAI-compatible connection. */
export const OPENAI_COMPAT_BASE_URL_SUGGESTIONS = [OPENROUTER_BASE_URL, DEFAULT_OPENCODE_GO_BASE_URL] as const;

/** Anthropic Claude defaults: Sonnet is the default; Haiku is the cheap option, Opus the strongest. */
export const CLAUDE_DEFAULT_MODEL = 'claude-sonnet-5-5';
export const CLAUDE_MODEL_SUGGESTIONS = ['claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5'] as const;

/** Gemini models tried in order (fastest first) when no model is chosen on the Gemini connection. */
export const GEMINI_CANDIDATE_MODELS = [
  'gemini-flash-lite-latest',
  'gemini-3.1-flash-lite',
  'gemini-3.5-flash'
] as const;

/** Anthropic model IDs all start with `claude-`; anything else (e.g. a DeepSeek model) is not sent to Claude. */
export function isClaudeModelId(model: string | null | undefined): boolean {
  return /^claude-/i.test((model || '').trim());
}

export const CLAUDE_HAIKU_MODEL = 'claude-haiku-5-5';

/** Claude Haiku first, DeepSeek Flash as the backup (every public-tender text feature, 2026-12-10). */
const HAIKU_WITH_DEEPSEEK_BACKUP: AiToolRouteConfig = {
  provider: 'claude',
  model: CLAUDE_HAIKU_MODEL,
  fallbackProvider: 'deepseek',
  fallbackModel: DEEPSEEK_V4_DEFAULT_MODEL
};

/**
 * Recommended AI per feature (owner-approved plans, 2026-12-09 and 2026-12-10: Haiku replaces DeepSeek
 * Flash as the main AI everywhere, DeepSeek stays as backup). It is the default for every feature with
 * no saved choice whose main connection has a key; saved choices are never replaced.
 * Claude runs any hour; a DeepSeek backup on a background feature waits for off-peak hours.
 */
export const RECOMMENDED_TOOL_ROUTING: AiToolRoutingMap = {
  proposal_studio: { provider: 'claude', model: CLAUDE_DEFAULT_MODEL, fallbackModel: CLAUDE_HAIKU_MODEL },
  gap_analysis: { provider: 'claude', model: CLAUDE_DEFAULT_MODEL, fallbackModel: CLAUDE_HAIKU_MODEL },
  vault_extract: { provider: 'claude', model: CLAUDE_HAIKU_MODEL },
  vault_ocr: { provider: 'claude', model: CLAUDE_HAIKU_MODEL },
  tender_summary: HAIKU_WITH_DEEPSEEK_BACKUP,
  keyword_assist: HAIKU_WITH_DEEPSEEK_BACKUP,
  tender_fit: HAIKU_WITH_DEEPSEEK_BACKUP,
  auto_brief: HAIKU_WITH_DEEPSEEK_BACKUP,
  scraper_heal: HAIKU_WITH_DEEPSEEK_BACKUP,
  tender_chat: HAIKU_WITH_DEEPSEEK_BACKUP,
  eligibility_check: HAIKU_WITH_DEEPSEEK_BACKUP,
  vision_ocr: { provider: 'gemini', fallbackProvider: 'claude', fallbackModel: CLAUDE_HAIKU_MODEL }
};

/**
 * Recommended routing before 2026-12-10, when Auto-Brief and Scraper Self-Healing ran on DeepSeek Flash
 * first. A saved choice equal to one of these is moved to the new recommendation once (schema v18);
 * a choice the operator changed by hand is kept.
 */
export const PREVIOUS_RECOMMENDED_ROUTING: AiToolRoutingMap = {
  auto_brief: {
    provider: 'deepseek',
    model: DEEPSEEK_V4_DEFAULT_MODEL,
    fallbackProvider: 'claude',
    fallbackModel: CLAUDE_HAIKU_MODEL
  },
  scraper_heal: {
    provider: 'deepseek',
    model: DEEPSEEK_V4_DEFAULT_MODEL,
    fallbackProvider: 'claude',
    fallbackModel: CLAUDE_HAIKU_MODEL
  }
};

/** USD per 1M tokens. `cacheWriteUsd` is the 5-minute prompt-cache write price (Claude only). */
export interface ModelPricingPerMillion {
  inputUsd: number;
  cacheHitUsd: number;
  cacheWriteUsd?: number;
  outputUsd: number;
  /** DeepSeek: prices above are peak; off-peak (see `isWithinDeepSeekOffPeakUtc`) is half. */
  offPeakHalfPrice?: boolean;
  /** Price used for the whole request once all input tokens (incl. cache reads/writes) exceed `minInputTokens`. */
  longContext?: { minInputTokens: number } & Omit<ModelPricingPerMillion, 'longContext' | 'offPeakHalfPrice'>;
}

/**
 * Official list prices, checked 2026-12-10 (Claude, DeepSeek and Gemini pricing pages).
 * Gemini is $0 on the free tier; `geminiPaid` applies only when the `gemini_paid_tier` setting is `true`.
 * Opus keeps the last known price until it is checked again.
 */
const AI_MODEL_PRICING = {
  claudeHaiku: {
    inputUsd: 0.1,
    cacheWriteUsd: 0.125,
    cacheHitUsd: 0.01,
    outputUsd: 0.5,
    longContext: { minInputTokens: 100_000, inputUsd: 0.5, cacheWriteUsd: 0.625, cacheHitUsd: 0.05, outputUsd: 2.5 }
  },
  claudeSonnet: { inputUsd: 2.0, cacheWriteUsd: 2.5, cacheHitUsd: 0.1, outputUsd: 10.0 },
  claudeOpus: { inputUsd: 15.0, cacheWriteUsd: 18.75, cacheHitUsd: 1.5, outputUsd: 75.0 },
  deepseekPro: { inputUsd: 1.32, cacheHitUsd: 0.044, outputUsd: 3.96, offPeakHalfPrice: true },
  deepseekFlash: { inputUsd: 0.3, cacheHitUsd: 0.006, outputUsd: 1.2, offPeakHalfPrice: true },
  geminiFree: { inputUsd: 0, cacheHitUsd: 0, outputUsd: 0 },
  // Paid Flash-Lite; cache reads priced as plain input (conservative, no checked cache price).
  geminiPaid: { inputUsd: 0.3, cacheHitUsd: 0.3, outputUsd: 2.5 },
  other: { inputUsd: 0.25, cacheHitUsd: 0.05, outputUsd: 0.75 }
} satisfies Record<string, ModelPricingPerMillion>;

/** Picks the price list for a model id; unknown `claude-*` ids are priced as Sonnet. */
export function getModelPricing(model: string, opts: { geminiPaidTier?: boolean } = {}): ModelPricingPerMillion {
  const m = (model || '').toLowerCase();
  if (m.includes('deepseek-v4-pro') || m.includes('deepseek-reasoner')) return AI_MODEL_PRICING.deepseekPro;
  if (m.includes('deepseek')) return AI_MODEL_PRICING.deepseekFlash;
  if (m.includes('claude') && m.includes('haiku')) return AI_MODEL_PRICING.claudeHaiku;
  if (m.includes('claude') && m.includes('opus')) return AI_MODEL_PRICING.claudeOpus;
  if (m.includes('claude')) return AI_MODEL_PRICING.claudeSonnet;
  if (m.includes('gemini')) return opts.geminiPaidTier ? AI_MODEL_PRICING.geminiPaid : AI_MODEL_PRICING.geminiFree;
  return AI_MODEL_PRICING.other;
}

/** A model in plain words, e.g. "Claude Haiku" or "DeepSeek Flash"; a blank model names the connection. */
export function describeAiModel(connection: AiProviderId, model: string | null | undefined): string {
  const m = (model || '').trim().toLowerCase();
  if (connection === 'claude') {
    const family = ['haiku', 'sonnet', 'opus'].find(f => m.includes(f));
    return family ? `Claude ${family[0].toUpperCase()}${family.slice(1)}` : 'Claude';
  }
  if (connection === 'deepseek') return m.includes('pro') ? 'DeepSeek Pro' : m ? 'DeepSeek Flash' : 'DeepSeek';
  if (connection === 'gemini') return 'Gemini Flash-Lite';
  return model?.trim() || 'OpenAI-compatible';
}

/** True for features that handle the firm's own documents (financials, CVs, proposal drafts). */
export function isFirmPrivateTool(toolId: AiToolId | undefined): boolean {
  return AI_TOOL_DEFINITIONS.find(t => t.id === toolId)?.privacyClass === 'firm_private';
}

/**
 * True when a saved choice would send a firm-private feature somewhere other than Claude (a main engine or a
 * backup on DeepSeek, Gemini or an OpenAI-compatible service). Auto counts as Claude for these features.
 */
export function breaksClaudeOnlyRule(
  toolId: AiToolId | undefined,
  route: { provider?: string; fallbackProvider?: string } | undefined
): boolean {
  if (!isFirmPrivateTool(toolId) || !route) return false;
  const mainOk = !route.provider || route.provider === 'auto' || route.provider === 'claude';
  const backupOk = !route.fallbackProvider || route.fallbackProvider === 'claude';
  return !(mainOk && backupOk);
}

/** Daily AI spend ceiling in USD that applies until the operator saves a number (0 saved = no ceiling). */
export const DEFAULT_AI_DAILY_SPEND_CAP_USD = 3;

/** Firm-private features never send work outside Claude through a backup (enforced in routing). */
export function isFallbackAllowed(toolId: AiToolId | undefined, fallback: AiProviderId): boolean {
  const def = AI_TOOL_DEFINITIONS.find(t => t.id === toolId);
  return def?.privacyClass !== 'firm_private' || fallback === 'claude';
}

const AI_TOOL_ID_SET = new Set<string>(AI_TOOL_IDS);

export function isValidAiToolId(id: string): id is AiToolId {
  return AI_TOOL_ID_SET.has(id);
}
