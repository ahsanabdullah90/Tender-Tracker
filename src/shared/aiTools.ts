/** Shared registry of AI tools, provider presets, and per-tool routing configuration. */

export const AI_TOOL_IDS = [
  'proposal_studio',
  'gap_analysis',
  'vault_extract',
  'vault_ocr',
  'auto_brief',
  'tender_summary',
  'keyword_assist',
  'worth_a_look',
  'scraper_heal',
  'vision_ocr'
] as const;

export type AiToolId = (typeof AI_TOOL_IDS)[number];

/** `claude` routes a tool to the dedicated Anthropic Claude key and model, apart from the Text AI engine. */
export type AiToolProviderMode = 'auto' | 'text_ai' | 'claude' | 'gemini';
export const AI_TOOL_PROVIDER_MODES = ['auto', 'text_ai', 'claude', 'gemini'] as const;
export type AiToolProtocolMode = 'auto' | 'openai' | 'anthropic';

/** True when a tool must stay on its own AI engine (Text AI or Claude) and never fall back to Gemini. */
export function isNonGeminiProvider(provider: AiToolProviderMode | undefined): boolean {
  return provider === 'text_ai' || provider === 'claude';
}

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
    id: 'worth_a_look',
    label: 'Daily Worth-a-Look Triage',
    description: 'Flags promising filtered-out tender titles once per day.',
    privacyClass: 'public_tender',
    supportsGeminiOverride: true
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
export const DEFAULT_OPENCODE_GO_BASE_URL = 'https://opencode.ai/zen/go/v1';

/** Anthropic Claude defaults: Sonnet is the default; Haiku is the cheap option, Opus the strongest. */
export const CLAUDE_DEFAULT_MODEL = 'claude-sonnet-5-5';
export const CLAUDE_MODEL_SUGGESTIONS = ['claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5'] as const;

/** Anthropic model IDs all start with `claude-`; anything else (e.g. a DeepSeek model) is not sent to Claude. */
export function isClaudeModelId(model: string | null | undefined): boolean {
  return /^claude-/i.test((model || '').trim());
}

/** DeepSeek's own OpenAI-format endpoint (not its `/anthropic` one), which never accepts the Anthropic format. */
export function isDeepSeekOpenAiEndpoint(baseUrl: string | null | undefined): boolean {
  const url = (baseUrl || '').trim().toLowerCase();
  return url.includes('deepseek.com') && !url.includes('/anthropic');
}

export const DEEPSEEK_V4_RECOMMENDED_TOOL_MODELS: AiToolRoutingMap = {
  proposal_studio: { model: DEEPSEEK_V4_PRO_MODEL, fallbackModel: DEEPSEEK_V4_DEFAULT_MODEL },
  gap_analysis: { model: DEEPSEEK_V4_PRO_MODEL, fallbackModel: DEEPSEEK_V4_DEFAULT_MODEL },
  vault_extract: { model: DEEPSEEK_V4_DEFAULT_MODEL, fallbackModel: DEEPSEEK_V4_PRO_MODEL },
  vault_ocr: { model: DEEPSEEK_V4_DEFAULT_MODEL, provider: 'text_ai' },
  auto_brief: { model: DEEPSEEK_V4_DEFAULT_MODEL, provider: 'text_ai' },
  tender_summary: { model: DEEPSEEK_V4_DEFAULT_MODEL, provider: 'text_ai' },
  keyword_assist: { model: DEEPSEEK_V4_DEFAULT_MODEL, provider: 'text_ai' },
  worth_a_look: { model: DEEPSEEK_V4_DEFAULT_MODEL, provider: 'text_ai' },
  scraper_heal: { model: DEEPSEEK_V4_DEFAULT_MODEL, provider: 'text_ai' },
  vision_ocr: { model: DEEPSEEK_V4_DEFAULT_MODEL, provider: 'text_ai' }
};

const AI_TOOL_ID_SET = new Set<string>(AI_TOOL_IDS);

export function isValidAiToolId(id: string): id is AiToolId {
  return AI_TOOL_ID_SET.has(id);
}
