import { getGeminiApiKey, resolveTextAiConfigForTool } from '../db/index.js';
import { isNonGeminiProvider, type AiToolId } from '../../shared/aiTools.js';
import { asErrorLike } from '../../shared/errors.js';
import { extractMarkdownLinks, resolveAntiHallucinatedUrl } from '../domain/detailDiscovery.js';
import { buildSmartTenderDigest } from './documentFieldExtractor.js';
import {
  callAnthropicVisionExtraction,
  callOpenAiVisionExtraction,
  callTextAiCompletionDetailed,
  isAnthropicVisionAvailable,
  isOpenAiVisionAvailable,
  type AiPrivacyClass
} from './textAiClient.js';
import { tryConsumeDailyVision } from './ingestBudget.js';
import { TENDER_JSON_SCHEMA, TENDER_VISION_PROMPT } from './ocrPrompts.js';
import { parseAiJsonObject, parseAndRepairTenderJson, type OcrExtractedData } from './ocrResponseParser.js';
import { allGeminiModelsCoolingDown, generateWithFallback, getAiClient } from './geminiClient.js';

export { parseAndRepairTenderJson, type OcrExtractedData } from './ocrResponseParser.js';
export { CANDIDATE_MODELS, generateWithFallback, getAiClient, resetModelCooldownsForTests } from './geminiClient.js';
/**
 * True when `toolId` can reach an AI engine: a text route (main or backup) or Gemini when allowed.
 * Callers check this before spending the daily AI text budget.
 */
export function hasTextAiEngine(toolId: AiToolId = 'tender_summary'): boolean {
  const cfg = resolveTextAiConfigForTool(toolId);
  return cfg.hasTextRoute || (Boolean(getGeminiApiKey()) && cfg.geminiAllowed);
}

export interface PublicAiTextParams {
  toolId: AiToolId;
  privacyClass?: AiPrivacyClass;
  preferGemini?: boolean;
  systemPrompt: string;
  userPrompt: string;
  temperature?: number;
  maxTokens?: number;
  geminiSystemInstruction?: string;
  geminiResponseSchema?: Record<string, unknown>;
  geminiModels?: readonly string[];
  geminiDefaultModelLabel?: string;
}

/**
 * Symmetric dispatcher for public-tender AI text tools (`tender_summary`, `auto_brief`,
 * `scraper_heal`, `keyword_assist`). Tries Gemini first when the tool is routed to Gemini (or
 * `preferGemini` is set) and falls back to `callTextAiCompletionDetailed` (including backups);
 * otherwise tries `callTextAiCompletionDetailed` first and falls back to Gemini when allowed.
 */
export async function callPublicAiText(params: PublicAiTextParams): Promise<{ text: string; model: string } | null> {
  const cfg = resolveTextAiConfigForTool(params.toolId);
  if (!cfg.enabled) return null;

  const tryText = async (): Promise<{ text: string; model: string } | null> => {
    if (!cfg.hasTextRoute) return null;
    const res = await callTextAiCompletionDetailed({
      systemPrompt: params.systemPrompt,
      userPrompt: params.userPrompt,
      jsonMode: true,
      temperature: params.temperature ?? 0.1,
      ...(params.maxTokens ? { maxTokens: params.maxTokens } : {}),
      privacyClass: params.privacyClass ?? 'public_tender',
      toolId: params.toolId
    });
    return res ? { text: res.text, model: res.model } : null;
  };

  const tryGemini = async (): Promise<{ text: string; model: string } | null> => {
    const apiKey = cfg.geminiAllowed ? getGeminiApiKey() : null;
    if (!apiKey) return null;
    try {
      const raw = await generateWithFallback(
        getAiClient(apiKey),
        {
          contents: [{ role: 'user', parts: [{ text: params.userPrompt }] }],
          config: {
            ...(params.geminiSystemInstruction ? { systemInstruction: params.geminiSystemInstruction } : {}),
            responseMimeType: 'application/json',
            ...(params.geminiResponseSchema ? { responseSchema: params.geminiResponseSchema } : {}),
            ...(params.temperature !== undefined ? { temperature: params.temperature } : {}),
            ...(params.maxTokens ? { maxOutputTokens: params.maxTokens } : {})
          }
        },
        params.geminiModels,
        undefined,
        { toolId: params.toolId }
      );
      return raw ? { text: raw, model: params.geminiDefaultModelLabel ?? 'gemini' } : null;
    } catch (errCaught) {
      console.warn(
        `[PublicAI:${params.toolId}] Gemini call failed:`,
        asErrorLike(errCaught)?.message || String(errCaught)
      );
      return null;
    }
  };

  const geminiFirst = cfg.connection === 'gemini' || Boolean(params.preferGemini);
  return geminiFirst ? ((await tryGemini()) ?? (await tryText())) : ((await tryText()) ?? (await tryGemini()));
}

/**
 * Extracts structured tender information from a scanned newspaper clipping, notice image, or PDF buffer
 */
export async function extractTenderFromImage(
  imageBuffer: Buffer,
  mimeType: string = 'image/jpeg',
  opts: { visionBudgetSpent?: boolean } = {}
): Promise<OcrExtractedData | null> {
  if (!imageBuffer || imageBuffer.length === 0) return null;
  if (imageBuffer.length > 20 * 1024 * 1024) {
    console.warn('[Gemini] Document buffer exceeds 20MB limit for OCR parsing');
    return null;
  }

  const visionCfg = resolveTextAiConfigForTool('vision_ocr');
  if (!visionCfg.enabled) return null;

  const apiKey = getGeminiApiKey();
  const geminiReady = Boolean(apiKey) && !allGeminiModelsCoolingDown() && !isNonGeminiProvider(visionCfg.provider);
  const preferTextAiVision = isNonGeminiProvider(visionCfg.provider) || visionCfg.hasExplicitModel;
  const visionPrompt = `${TENDER_VISION_PROMPT}\n\nReturn one JSON object with these keys: ${JSON.stringify(TENDER_JSON_SCHEMA.properties)}`;

  let budgetSpent = Boolean(opts.visionBudgetSpent);
  const consumeVisionBudget = (): boolean => {
    if (budgetSpent) return true;
    const ok = tryConsumeDailyVision();
    if (ok) budgetSpent = true;
    return ok;
  };

  const tryOpenAiVision = async (): Promise<OcrExtractedData | null> => {
    if (!isOpenAiVisionAvailable() || !consumeVisionBudget()) return null;
    const res = await callOpenAiVisionExtraction({ buffer: imageBuffer, mimeType, userPrompt: visionPrompt });
    const parsed = res ? parseAndRepairTenderJson(res.text) : null;
    return parsed ? { ...parsed, visionEngine: 'openai' } : null;
  };

  const tryAnthropicVision = async (): Promise<OcrExtractedData | null> => {
    if (!isAnthropicVisionAvailable() || !consumeVisionBudget()) return null;
    const rawText = await callAnthropicVisionExtraction({
      base64Data: imageBuffer.toString('base64'),
      mimeType,
      userPrompt: visionPrompt
    });
    const parsed = rawText ? parseAndRepairTenderJson(rawText) : null;
    return parsed ? { ...parsed, visionEngine: 'claude' } : null;
  };

  const tryTextAiVision = async (): Promise<OcrExtractedData | null> =>
    (await tryOpenAiVision()) ?? (await tryAnthropicVision());

  if (preferTextAiVision && visionCfg.provider !== 'gemini') {
    const viaText = await tryTextAiVision();
    if (viaText) return viaText;
  }

  const viaGemini =
    geminiReady && consumeVisionBudget() ? await extractTenderWithGeminiVision(apiKey!, imageBuffer, mimeType) : null;
  if (viaGemini) return viaGemini;

  const geminiUnavailable = !apiKey || allGeminiModelsCoolingDown();
  if (!preferTextAiVision && visionCfg.provider !== 'gemini' && geminiUnavailable) {
    const viaText = await tryTextAiVision();
    if (viaText) return viaText;
  }

  if (visionCfg.provider === 'gemini') {
    if (visionCfg.fallback?.connection === 'claude') {
      const viaClaude = await tryAnthropicVision();
      if (viaClaude) return viaClaude;
    }
    if (visionCfg.fallback?.connection === 'deepseek' || visionCfg.fallback?.connection === 'openai_compat') {
      const viaOpenAi = await tryOpenAiVision();
      if (viaOpenAi) return viaOpenAi;
    }
  }
  return null;
}

async function extractTenderWithGeminiVision(
  apiKey: string,
  imageBuffer: Buffer,
  mimeType: string
): Promise<OcrExtractedData | null> {
  try {
    const rawText = await generateWithFallback(
      getAiClient(apiKey),
      {
        contents: [
          {
            role: 'user',
            parts: [{ text: TENDER_VISION_PROMPT }, { inlineData: { data: imageBuffer.toString('base64'), mimeType } }]
          }
        ],
        config: { responseMimeType: 'application/json', responseSchema: TENDER_JSON_SCHEMA }
      },
      undefined,
      undefined,
      { toolId: 'vision_ocr' }
    );
    return rawText ? parseAndRepairTenderJson(rawText) : null;
  } catch (err) {
    console.warn(
      'Gemini Vision/Document extraction encountered an error:',
      err instanceof Error ? err.message : String(err)
    );
    return null;
  }
}

/**
 * Summarizes raw portal detail-page text, OCR output, or pasted tender text into a structured
 * First-Look brief and BidBrief. Prefers DeepSeek (`deepseek-chat`) when configured and falls
 * back to Gemini text models.
 */
export async function summarizeTenderTextWithAI(params: {
  title: string;
  organization: string;
  rawText: string;
  privacyClass?: AiPrivacyClass;
  preferProvider?: 'deepseek' | 'gemini';
  toolId?: 'tender_summary' | 'auto_brief';
}): Promise<OcrExtractedData | null> {
  const toolId = params.toolId ?? 'tender_summary';
  const summaryCfg = resolveTextAiConfigForTool(toolId);
  if (!summaryCfg.enabled || !hasTextAiEngine(toolId) || !params.rawText || !params.rawText.trim()) {
    return null;
  }

  // Pre-process and sanitize raw portal text: preserve head, scope/eligibility, and tail up to 40k chars
  const cleanText = buildSmartTenderDigest(params.rawText, 40_000);

  if (!cleanText) {
    return null;
  }

  const prompt = `You are a procurement specialist analyzing a tender listing from Pakistan.
Title: ${params.title}
Organization: ${params.organization}
Raw Page / Notice Text:
${cleanText}

Extract the official tender details into a valid JSON object with these exact keys:
- "referenceNo": string or null
- "organization": string
- "title": string
- "closingDateISO": ISO 8601 date string with +05:00 PKT offset if stated, or null
- "closingDateFormatted": human-readable closing date or "Not Available"
- "estimatedValue": string or null
- "isCorrigendum": boolean (true if Extension Notice, Corrigendum, Addendum, or Amendment)
- "summaryScope": clean, high-signal "First Look" summary (4 to 6 bullet points using "• ") explaining:
  • What is being procured (core scope, quantities, or objectives)
  • Eligibility / qualification requirements (if mentioned)
  • Bid security / earnest money / tender fee / submission instructions (if mentioned)
  Do NOT repeat raw table headers or navigation menu text. If the raw text only contains a title and dates with no detailed scope, state: "• Detailed scope and eligibility criteria are not stated in the portal listing text; please refer to the attached bidding document or portal page."
- "bidBrief": object (or null if no structured terms present) with keys:
  - "bidSecurityAmount": string or null
  - "tenderFee": string or null
  - "requiredRegistrations": string[] (e.g. ["PEC C5", "NTN", "GST"])
  - "requiredExperience": string or null
  - "deliverablesSummary": string[] (3-5 short items)
  - "bidMethod": string or null`;

  const out = await callPublicAiText({
    toolId,
    privacyClass: params.privacyClass ?? 'public_tender',
    preferGemini: params.preferProvider === 'gemini',
    systemPrompt: 'Return strictly valid JSON matching the requested schema. Do not include markdown fences.',
    userPrompt: prompt,
    temperature: 0.1,
    geminiResponseSchema: TENDER_JSON_SCHEMA
  });
  return out ? parseAndRepairTenderJson(out.text, { title: params.title, organization: params.organization }) : null;
}

export interface AiScrapedTenderItem {
  referenceNo?: string;
  title: string;
  organization: string;
  directUrl: string;
  publishDate?: string;
  closingDate?: string | null;
  estimatedValue?: string;
  description?: string;
  attachmentUrls?: string[];
}

const TENDER_LIST_JSON_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          referenceNo: { type: 'string', nullable: true },
          title: { type: 'string' },
          organization: { type: 'string' },
          directUrl: { type: 'string', nullable: true },
          publishDate: { type: 'string', nullable: true },
          closingDate: { type: 'string', nullable: true },
          estimatedValue: { type: 'string', nullable: true },
          description: { type: 'string', nullable: true },
          attachmentUrls: { type: 'array', items: { type: 'string' } }
        },
        required: ['title']
      }
    }
  },
  required: ['items']
};

function resolveCandidateUrl(u: unknown, baseUrl: string, fallback: string): string {
  if (!u || typeof u !== 'string') return fallback;
  try {
    return u.startsWith('http') ? u : new URL(u, baseUrl).toString();
  } catch {
    /* malformed candidate URL: fall back to listing URL */
    return fallback;
  }
}

/**
 * Self-Healing Phase 2: Adaptive AI HTML Layout Extractor.
 * When a portal redesigns its HTML or uses custom components that bypass standard CSS selectors,
 * extracts structured tender listings from link-annotated compacted text.
 */
export async function extractTenderListFromHtmlWithAI(params: {
  compactedHtml: string;
  portalName: string;
  baseUrl: string;
  tendersUrl: string;
}): Promise<AiScrapedTenderItem[]> {
  if (!hasTextAiEngine('scraper_heal') || !params.compactedHtml || params.compactedHtml.trim().length < 40) {
    return [];
  }

  const cleanDigest = params.compactedHtml
    // oxlint-disable-next-line no-control-regex -- stripping control characters is the intent
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .trim()
    .slice(0, 25000);

  try {
    const prompt = `You are a self-healing procurement web scraper for ${params.portalName} (${params.baseUrl}).
Analyze the following compacted webpage content from ${params.tendersUrl} (where links appear as [Label](URL)) and extract all genuine tender, RFP, RFQ, NIT, or procurement notices into strict JSON matching the schema.

Rules:
- Only extract actual procurement/tender notices. Do NOT extract navigation menus, footer links, dropdown options, search form values, "About Us", "Rules & Regulations", or general news.
- If the page contains no active tender listings, return {"items": []}.
- For each tender:
  - title: The clean descriptive title of the tender (must be > 5 chars, not a generic label like "Download" or "Click Here").
  - referenceNo: Tender number / TSE / PID / RFP code if present, else null.
  - organization: Procuring agency or department if stated, else "${params.portalName}".
  - directUrl: Best URL for the tender detail or primary document. If no dedicated detail page exists, use the document/attachment URL.
  - publishDate / closingDate: Normalize to YYYY-MM-DD if possible, else null.
  - attachmentUrls: Array of any PDF/DOC/image URLs associated with that tender.

Page Content:
${cleanDigest}`;

    const out = await callPublicAiText({
      toolId: 'scraper_heal',
      systemPrompt: 'Return strictly valid JSON: {"items": [...]}. Do not include markdown fences.',
      userPrompt: prompt,
      temperature: 0.1,
      geminiResponseSchema: TENDER_LIST_JSON_SCHEMA
    });

    if (!out) return [];
    const parsed = parseAiJsonObject<{ items?: Array<Record<string, unknown> | null> }>(out.text);
    if (!parsed || !Array.isArray(parsed.items)) return [];

    const candidateLinks = extractMarkdownLinks(params.compactedHtml);
    const validItems: AiScrapedTenderItem[] = [];
    for (const rawItem of parsed.items) {
      if (!rawItem || typeof rawItem.title !== 'string') continue;
      const title = rawItem.title.replace(/\s+/g, ' ').trim();
      if (title.length <= 5 || /^(download|view|details|tenders?|home|contact|login|click here)$/i.test(title)) {
        continue;
      }

      let directUrl = resolveAntiHallucinatedUrl(
        title,
        resolveCandidateUrl(rawItem.directUrl, params.baseUrl, params.tendersUrl),
        candidateLinks,
        0.3
      );

      const attachmentUrls = Array.isArray(rawItem.attachmentUrls)
        ? rawItem.attachmentUrls
            .filter((u: unknown): u is string => typeof u === 'string' && u.trim().length > 0)
            .map(u => resolveCandidateUrl(u, params.baseUrl, ''))
            .filter(Boolean)
        : [];

      // If directUrl is generic portal root/tendersUrl, promote the first attachmentUrl to directUrl
      const normDirect = directUrl.replace(/\/+$/, '');
      const normTenders = params.tendersUrl.replace(/\/+$/, '');
      const normBase = params.baseUrl.replace(/\/+$/, '');
      if ((normDirect === normTenders || normDirect === normBase) && attachmentUrls.length > 0) {
        directUrl = attachmentUrls[0];
      }

      // Reject false-positive category routes, search results, or newspaper aggregators
      if (
        /\/(category|tag|searchresults?|search|login)(\/|$)/i.test(directUrl) ||
        /^(all newspapers|newspapers?|canteen|all categories)$/i.test(title)
      ) {
        continue;
      }

      // An item without a specific URL and without dates is likely a form dropdown or nav label
      const hasSpecificLink = normDirect !== normTenders && normDirect !== normBase;
      const hasValidDate = Boolean(rawItem.publishDate || rawItem.closingDate);
      if (!hasSpecificLink && !hasValidDate) {
        continue;
      }

      validItems.push({
        referenceNo: rawItem.referenceNo ? String(rawItem.referenceNo).trim() : undefined,
        title,
        organization: rawItem.organization ? String(rawItem.organization).trim() : params.portalName,
        directUrl,
        publishDate: rawItem.publishDate ? String(rawItem.publishDate).trim() : undefined,
        closingDate: rawItem.closingDate ? String(rawItem.closingDate).trim() : null,
        estimatedValue: rawItem.estimatedValue ? String(rawItem.estimatedValue).trim() : undefined,
        description: rawItem.description ? String(rawItem.description).trim() : '',
        attachmentUrls
      });
    }

    return validItems;
  } catch (err) {
    console.warn(
      '[Gemini] Adaptive HTML tender list extraction failed:',
      err instanceof Error ? err.message : String(err)
    );
    return [];
  }
}

/**
 * Self-Healing Phase 3 (Step 3B): AI Navigation Link Discovery Fallback.
 * Given candidate links from an organization's homepage, selects up to 2 most likely tender portal URLs.
 */
export async function discoverTenderLinkWithAI(params: {
  links: Array<{ text: string; href: string }>;
  portalName: string;
  baseUrl: string;
}): Promise<string[]> {
  if (!hasTextAiEngine('scraper_heal') || !params.links || params.links.length === 0) {
    return [];
  }

  try {
    const linkListText = params.links
      .slice(0, 80)
      .map((l, idx) => `${idx + 1}. "${l.text}" -> ${l.href}`)
      .join('\n');

    const prompt = `You are a web navigation agent locating the official Tenders / Procurement / RFPs listing page for "${params.portalName}" (${params.baseUrl}).
Review the following navigation links extracted from the organization's homepage and return up to 2 URLs most likely to contain active tender notices or procurement listings.
Do NOT select login pages, rules/regulations, archive/awarded pages, or social media links.

Links:
${linkListText}`;

    const out = await callPublicAiText({
      toolId: 'scraper_heal',
      systemPrompt: 'Return strictly valid JSON: {"candidateUrls": ["https://..."]}. Do not include markdown fences.',
      userPrompt: prompt,
      temperature: 0.1,
      geminiResponseSchema: {
        type: 'object',
        properties: { candidateUrls: { type: 'array', items: { type: 'string' } } },
        required: ['candidateUrls']
      }
    });

    if (!out) return [];
    const parsed = parseAiJsonObject<{ candidateUrls?: unknown[] }>(out.text);
    if (!parsed || !Array.isArray(parsed.candidateUrls)) return [];

    return parsed.candidateUrls
      .filter((u: unknown): u is string => typeof u === 'string' && u.trim().length > 0)
      .slice(0, 2);
  } catch {
    /* link discovery is best-effort */
    return [];
  }
}
