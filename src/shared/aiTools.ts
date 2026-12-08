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
  'vision_ocr'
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
    label: 'Auto-Brief Inbox Documents',
    description:
      'Automatically extracts BidBrief and First-Look summary when Inbox documents download in the background.',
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
    description: 'Scores open and filtered-out tenders against your line of work, in DeepSeek off-peak hours.',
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
  }
] as const;

export const DEEPSEEK_V4_DEFAULT_MODEL = 'deepseek-flash';
export const DEEPSEEK_V4_PRO_MODEL = 'deepseek-v4-pro';
/** DeepSeek's OpenAI-format endpoint; the DeepSeek connection always uses it. */
export const DEEPSEEK_BASE_URL = 'https://api.deepseek.com/v1';
export const DEEPSEEK_MODEL_SUGGESTIONS = [DEEPSEEK_V4_DEFAULT_MODEL, DEEPSEEK_V4_PRO_MODEL] as const;
export const ANTHROPIC_BASE_URL = 'https://api.anthropic.com/v1';
export const DEFAULT_OPENCODE_GO_BASE_URL = 'https://opencode.ai/zen/go/v1';
export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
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

export const DEEPSEEK_V4_RECOMMENDED_TOOL_MODELS: AiToolRoutingMap = {
  proposal_studio: { model: DEEPSEEK_V4_PRO_MODEL, fallbackModel: DEEPSEEK_V4_DEFAULT_MODEL },
  gap_analysis: { model: DEEPSEEK_V4_PRO_MODEL, fallbackModel: DEEPSEEK_V4_DEFAULT_MODEL },
  vault_extract: { model: DEEPSEEK_V4_DEFAULT_MODEL, fallbackModel: DEEPSEEK_V4_PRO_MODEL },
  vault_ocr: { model: DEEPSEEK_V4_DEFAULT_MODEL, provider: 'deepseek' },
  auto_brief: { model: DEEPSEEK_V4_DEFAULT_MODEL, provider: 'deepseek' },
  tender_summary: { model: DEEPSEEK_V4_DEFAULT_MODEL, provider: 'deepseek' },
  keyword_assist: { model: DEEPSEEK_V4_DEFAULT_MODEL, provider: 'deepseek' },
  tender_fit: { model: DEEPSEEK_V4_DEFAULT_MODEL, provider: 'deepseek' },
  scraper_heal: { model: DEEPSEEK_V4_DEFAULT_MODEL, provider: 'deepseek' },
  vision_ocr: { model: DEEPSEEK_V4_DEFAULT_MODEL, provider: 'deepseek' }
};

const AI_TOOL_ID_SET = new Set<string>(AI_TOOL_IDS);

export function isValidAiToolId(id: string): id is AiToolId {
  return AI_TOOL_ID_SET.has(id);
}
