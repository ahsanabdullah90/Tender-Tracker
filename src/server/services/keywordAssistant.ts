import { createHash } from 'crypto';
import {
  getAllDomainTracks,
  getAppSetting,
  getGeminiApiKey,
  getTendersForKeywordStats,
  listAppSettingsWithPrefix,
  resolveTextAiConfigForTool,
  setAppSetting,
  type KeywordStatsTenderRow
} from '../db/index.js';
import { containsKeyword } from '../domain/trackMatcher.js';
import { asErrorLike } from '../../shared/errors.js';
import { isNonGeminiProvider } from '../../shared/aiTools.js';
import { keywordRoot } from '../../shared/keywordUtils.js';
import { generateWithFallback, getAiClient } from './geminiClient.js';
import { callTextAiCompletionDetailed } from './textAiClient.js';
import { getDailyKeywordUsage, isKeywordAssistEnabled, tryConsumeDailyKeywordCall } from './ingestBudget.js';
import {
  KEYWORD_RESPONSE_SCHEMA,
  KEYWORD_SYSTEM_PROMPT,
  STARTER_RESPONSE_SCHEMA,
  buildKeywordPrompt,
  normalizeSuggestedWord,
  parseKeywordSuggestions,
  parseStarterSuggestion,
  type KeywordPromptTitles,
  type KeywordSuggestMode,
  type KeywordSuggestRequest,
  type RawWordSuggestion
} from './keywordAssistantPrompts.js';

export {
  buildKeywordPrompt,
  normalizeSuggestedWord,
  parseKeywordSuggestions,
  parseStarterSuggestion,
  type KeywordPromptTitles,
  type KeywordSuggestMode,
  type KeywordSuggestRequest
};

/**
 * AI keyword suggestions for the Keywords tab (Gemini Flash-Lite).
 *
 * The AI only SUGGESTS words; the operator approves each one, and tender matching stays local
 * and deterministic (`trackMatcher.ts`). One Gemini call per button press, cached for 30 days,
 * capped per day. Only domain names, keywords, optional starter sentence and public tender titles
 * are sent (privacy class `public_tender`); nothing from the Firm Vault, proposals or documents.
 * How many tenders each suggestion would match is counted locally with `containsKeyword`.
 */

/** Cheapest Gemini models only; the call never falls through to pricier Flash models. */
export const KEYWORD_ASSIST_MODELS = ['gemini-3.1-flash-lite', 'gemini-2.5-flash-lite'] as const;
export const KEYWORD_ASSIST_PROMPT_VERSION = 1;
export const KEYWORD_ASSIST_DEFAULTS = {
  cacheDays: 30,
  maxCacheEntries: 200,
  maxSampleTitles: 20,
  maxPassedTitles: 40,
  maxKeptTitles: 15,
  maxMissedTitles: 25,
  maxSuggestions: 20
};

export const KEYWORD_ASSIST_CACHE_PREFIX = 'ai_keyword_cache:';

export interface KeywordSuggestion {
  word: string;
  reason: string;
  /** Words/starter: tenders matching the word. Ignore: Passed tenders covered. Missed: semantic-only tenders caught. */
  matches: number;
  /** Ignore mode only: other (not Passed) tenders in this domain the word would also hide. */
  keptHidden?: number;
}

export type KeywordSuggestStatus =
  'ok' | 'no_key' | 'disabled' | 'limit_reached' | 'unavailable' | 'no_passed' | 'no_missed';

export interface KeywordSuggestResult {
  status: KeywordSuggestStatus;
  message?: string;
  suggestedName?: string | null;
  suggestions: KeywordSuggestion[];
  ignoreSuggestions?: KeywordSuggestion[];
  cached: boolean;
  model: string | null;
  usage: { used: number; limit: number };
}

function usage(): { used: number; limit: number } {
  return getDailyKeywordUsage();
}

function listingText(t: KeywordStatsTenderRow): string {
  return `${t.title || ''} ${t.description || ''} ${t.organization || ''} ${t.reference_no || ''}`.toLowerCase();
}

function parseJsonStringArray(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    /* malformed JSON column: treat as empty list */
    return [];
  }
}

function inDomain(t: KeywordStatsTenderRow, domainName: string): boolean {
  return parseJsonStringArray(t.domain_tracks).includes(domainName);
}

interface DomainSample {
  domainTenders: KeywordStatsTenderRow[];
  passed: KeywordStatsTenderRow[];
  kept: KeywordStatsTenderRow[];
  missed: KeywordStatsTenderRow[];
}

function isSemanticOnlyInDomain(t: KeywordStatsTenderRow, positive: string[]): boolean {
  const kws = parseJsonStringArray(t.matched_keywords);
  if (kws.length > 0 && kws.every(k => k.startsWith('✨ Semantic'))) return true;
  if (positive.length === 0) return false;
  const text = listingText(t);
  const posLower = new Set(positive.map(w => w.trim().toLowerCase()).filter(Boolean));
  const hasRecordedExact = kws.some(k => posLower.has(k.toLowerCase()));
  const hasListingExact = positive.some(w => containsKeyword(text, w));
  return !hasRecordedExact && !hasListingExact;
}

function sampleDomain(
  allTenders: KeywordStatsTenderRow[],
  domainName: string | null,
  positive: string[]
): DomainSample {
  if (!domainName) return { domainTenders: [], passed: [], kept: [], missed: [] };
  const domainTenders = allTenders.filter(t => inDomain(t, domainName));
  const passed = domainTenders.filter(t => t.pipeline_status === 'Passed');
  const kept = domainTenders.filter(t => t.pipeline_status !== 'Passed');
  const missed = kept.filter(t => isSemanticOnlyInDomain(t, positive));
  return { domainTenders, passed, kept, missed };
}

function uniqueTitles(rows: KeywordStatsTenderRow[], max: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of rows) {
    const title = (r.title || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    const key = title.toLowerCase();
    if (!title || seen.has(key)) continue;
    seen.add(key);
    out.push(title);
    if (out.length >= max) break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Cache (app_settings rows under KEYWORD_ASSIST_CACHE_PREFIX)
// ---------------------------------------------------------------------------

interface CacheEntry {
  createdAt: number;
  model: string | null;
  suggestedName?: string | null;
  suggestions: RawWordSuggestion[];
  ignoreSuggestions?: RawWordSuggestion[];
}

export function buildKeywordCacheKey(
  req: KeywordSuggestRequest,
  titles: KeywordPromptTitles,
  providerTag?: string
): string {
  const norm = (list: string[]) => [...new Set(list.map(w => w.trim().toLowerCase()).filter(Boolean))].sort();
  const description = (req.description || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const material = JSON.stringify({
    v: KEYWORD_ASSIST_PROMPT_VERSION,
    ...(providerTag ? { provider: providerTag } : {}),
    mode: req.mode,
    name: req.name.trim().toLowerCase(),
    ...(description ? { description } : {}),
    positive: norm(req.positive),
    negative: norm(req.negative),
    titles: {
      sample: titles.sample,
      passed: titles.passed,
      kept: titles.kept,
      ...(titles.missed && titles.missed.length > 0 ? { missed: titles.missed } : {})
    }
  });
  return KEYWORD_ASSIST_CACHE_PREFIX + createHash('sha256').update(material).digest('hex').slice(0, 32);
}

const cacheTtlMs = () => KEYWORD_ASSIST_DEFAULTS.cacheDays * 24 * 60 * 60 * 1000;

function readCache(key: string): CacheEntry | null {
  const raw = getAppSetting(key);
  if (!raw) return null;
  try {
    const entry = JSON.parse(raw) as CacheEntry;
    if (!entry || !Array.isArray(entry.suggestions) || typeof entry.createdAt !== 'number') return null;
    if (Date.now() - entry.createdAt > cacheTtlMs()) return null;
    return entry;
  } catch {
    /* corrupt cache row: treat as a miss */
    return null;
  }
}

function writeCache(key: string, entry: CacheEntry): void {
  setAppSetting(key, JSON.stringify(entry));
  pruneKeywordCache();
}

/** Drops cache rows older than the TTL, then the oldest rows beyond `maxCacheEntries`. */
export function pruneKeywordCache(now = Date.now()): number {
  const rows = listAppSettingsWithPrefix(KEYWORD_ASSIST_CACHE_PREFIX).map(r => {
    let createdAt = 0;
    try {
      createdAt = Number((JSON.parse(r.value) as { createdAt?: unknown }).createdAt) || 0;
    } catch {
      /* corrupt row: createdAt 0 so it is pruned */
    }
    return { key: r.key, createdAt };
  });
  const expired = rows.filter(r => now - r.createdAt > cacheTtlMs());
  const fresh = rows.filter(r => now - r.createdAt <= cacheTtlMs()).sort((a, b) => b.createdAt - a.createdAt);
  const overflow = fresh.slice(KEYWORD_ASSIST_DEFAULTS.maxCacheEntries);
  for (const r of [...expired, ...overflow]) setAppSetting(r.key, null);
  return expired.length + overflow.length;
}

// ---------------------------------------------------------------------------
// Main entry
// ---------------------------------------------------------------------------

function result(
  status: KeywordSuggestStatus,
  extra: Partial<Omit<KeywordSuggestResult, 'status' | 'usage'>> = {}
): KeywordSuggestResult {
  return { status, suggestions: [], cached: false, model: null, ...extra, usage: usage() };
}

function sortMatchesFirst(items: KeywordSuggestion[]): KeywordSuggestion[] {
  return items
    .map((s, i) => ({ s, i }))
    .sort((a, b) => Number(a.s.matches === 0) - Number(b.s.matches === 0) || a.i - b.i)
    .map(x => x.s);
}

function scoreWordList(
  raw: RawWordSuggestion[],
  texts: string[],
  existingRoots: Set<string>,
  extraExcludeRoots?: Set<string>
): KeywordSuggestion[] {
  const seen = new Set<string>();
  const out: KeywordSuggestion[] = [];
  for (const { word, reason } of raw) {
    const root = keywordRoot(word);
    if (existingRoots.has(root) || extraExcludeRoots?.has(root) || seen.has(root)) continue;
    seen.add(root);
    out.push({ word, reason, matches: texts.filter(t => containsKeyword(t, word)).length });
    if (out.length >= KEYWORD_ASSIST_DEFAULTS.maxSuggestions) break;
  }
  return sortMatchesFirst(out);
}

function scoreSuggestions(
  req: KeywordSuggestRequest,
  raw: RawWordSuggestion[],
  allTenders: KeywordStatsTenderRow[],
  sample: DomainSample
): KeywordSuggestion[] {
  const existing = new Set([...req.positive, ...req.negative].map(keywordRoot));

  if (req.mode === 'words' || req.mode === 'starter') {
    return scoreWordList(raw, allTenders.map(listingText), existing);
  }
  if (req.mode === 'missed') {
    return scoreWordList(raw, sample.missed.map(listingText), existing);
  }

  const passedTexts = sample.passed.map(listingText);
  const keptTexts = sample.kept.map(listingText);
  const seen = new Set<string>();
  const out: KeywordSuggestion[] = [];
  for (const { word, reason } of raw) {
    const root = keywordRoot(word);
    if (existing.has(root) || seen.has(root)) continue;
    seen.add(root);
    out.push({
      word,
      reason,
      matches: passedTexts.filter(t => containsKeyword(t, word)).length,
      keptHidden: keptTexts.filter(t => containsKeyword(t, word)).length
    });
    if (out.length >= KEYWORD_ASSIST_DEFAULTS.maxSuggestions) break;
  }
  return sortMatchesFirst(out);
}

function buildStarterResult(
  req: KeywordSuggestRequest,
  entry: Pick<CacheEntry, 'suggestedName' | 'suggestions' | 'ignoreSuggestions' | 'model'>,
  allTenders: KeywordStatsTenderRow[],
  sample: DomainSample,
  cached: boolean
): KeywordSuggestResult {
  const existing = new Set([...req.positive, ...req.negative].map(keywordRoot));
  const allTexts = allTenders.map(listingText);
  const positiveScored = scoreSuggestions(req, entry.suggestions, allTenders, sample);
  const posRoots = new Set(positiveScored.map(s => keywordRoot(s.word)));
  const ignoreScored = scoreWordList(entry.ignoreSuggestions || [], allTexts, existing, posRoots);
  return result('ok', {
    suggestedName: entry.suggestedName ?? null,
    suggestions: positiveScored,
    ignoreSuggestions: ignoreScored,
    cached,
    model: entry.model
  });
}

export async function suggestKeywords(req: KeywordSuggestRequest): Promise<KeywordSuggestResult> {
  const kwCfg = resolveTextAiConfigForTool('keyword_assist');
  if (!isKeywordAssistEnabled() || !kwCfg.enabled) {
    return result('disabled', { message: 'AI keyword suggestions are turned off in Settings → AI.' });
  }
  const hasTextAi = Boolean(kwCfg.apiKey) && kwCfg.provider !== 'gemini';
  const apiKey = isNonGeminiProvider(kwCfg.provider) ? null : getGeminiApiKey();
  if (!hasTextAi && !apiKey) {
    const message =
      kwCfg.provider === 'claude'
        ? 'Keyword suggestions run on Claude: add a Claude API key in Settings → AI → Anthropic Claude.'
        : 'Add a Text AI or Gemini API key in Settings → AI to get suggestions.';
    return result('no_key', { message });
  }

  const storedName = req.trackId ? (getAllDomainTracks().find(t => t.id === req.trackId)?.name ?? null) : null;
  const allTenders = getTendersForKeywordStats();
  const sample =
    req.mode === 'starter'
      ? { domainTenders: [], passed: [], kept: [], missed: [] }
      : sampleDomain(allTenders, storedName ?? req.name.trim(), req.positive);

  if (req.mode === 'ignore' && sample.passed.length === 0) {
    return result('no_passed', {
      message: 'Mark a few tenders in this domain as Passed first. Ignore words are suggested from what you passed on.'
    });
  }
  if (req.mode === 'missed' && sample.missed.length === 0) {
    return result('no_missed', {
      message:
        'No semantic-only matches in this domain yet. Words here are suggested from tenders caught by AI meaning rather than an exact keyword.'
    });
  }

  const titles: KeywordPromptTitles = {
    sample:
      req.mode === 'words'
        ? uniqueTitles(sample.kept.concat(sample.passed), KEYWORD_ASSIST_DEFAULTS.maxSampleTitles)
        : [],
    passed: req.mode === 'ignore' ? uniqueTitles(sample.passed, KEYWORD_ASSIST_DEFAULTS.maxPassedTitles) : [],
    kept: req.mode === 'ignore' ? uniqueTitles(sample.kept, KEYWORD_ASSIST_DEFAULTS.maxKeptTitles) : [],
    missed: req.mode === 'missed' ? uniqueTitles(sample.missed, KEYWORD_ASSIST_DEFAULTS.maxMissedTitles) : []
  };

  const cacheProviderTag = hasTextAi ? `text_ai:${kwCfg.model}` : undefined;
  const cacheKey = buildKeywordCacheKey(req, titles, cacheProviderTag);
  const hit = readCache(cacheKey);
  if (hit) {
    if (req.mode === 'starter') {
      return buildStarterResult(req, hit, allTenders, sample, true);
    }
    return result('ok', {
      suggestions: scoreSuggestions(req, hit.suggestions, allTenders, sample),
      cached: true,
      model: hit.model
    });
  }

  if (!tryConsumeDailyKeywordCall()) {
    return result('limit_reached', {
      message:
        "Today's AI suggestion limit is used up. It resets at midnight (Pakistan time), or raise it in Settings → AI."
    });
  }

  let raw: string | null = null;
  let model = 'Gemini Flash-Lite';
  const promptText = buildKeywordPrompt(req, titles);

  if (hasTextAi) {
    const textRes = await callTextAiCompletionDetailed({
      systemPrompt: `${KEYWORD_SYSTEM_PROMPT} Return strictly valid JSON only.`,
      userPrompt: promptText,
      jsonMode: true,
      temperature: 0.2,
      maxTokens: 2048,
      privacyClass: 'public_tender',
      toolId: 'keyword_assist'
    });
    if (textRes) {
      raw = textRes.text;
      model = textRes.model;
    }
  }

  if (!raw && apiKey) {
    try {
      const ai = getAiClient(apiKey);
      raw = await generateWithFallback(
        ai,
        {
          contents: [{ role: 'user', parts: [{ text: promptText }] }],
          config: {
            systemInstruction: KEYWORD_SYSTEM_PROMPT,
            responseMimeType: 'application/json',
            responseSchema: req.mode === 'starter' ? STARTER_RESPONSE_SCHEMA : KEYWORD_RESPONSE_SCHEMA,
            temperature: 0.2,
            maxOutputTokens: 2048
          }
        },
        KEYWORD_ASSIST_MODELS
      );
      model = 'Gemini Flash-Lite';
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      console.warn('[KeywordAssist:public_tender] Gemini call failed:', err?.message || String(err));
    }
  }

  if (req.mode === 'starter') {
    const parsed = parseStarterSuggestion(raw);
    if (!raw || (parsed.suggestions.length === 0 && parsed.ignoreSuggestions.length === 0 && !parsed.name)) {
      return result('unavailable', {
        message: 'AI did not return suggestions just now. Try again in a minute.'
      });
    }
    const entry: CacheEntry = {
      createdAt: Date.now(),
      model,
      suggestedName: parsed.name,
      suggestions: parsed.suggestions,
      ignoreSuggestions: parsed.ignoreSuggestions
    };
    writeCache(cacheKey, entry);
    return buildStarterResult(req, entry, allTenders, sample, false);
  }

  const parsed = parseKeywordSuggestions(raw);
  if (!raw || parsed.length === 0) {
    return result('unavailable', {
      message: 'AI did not return suggestions just now. Try again in a minute.'
    });
  }

  writeCache(cacheKey, { createdAt: Date.now(), model, suggestions: parsed });
  return result('ok', { suggestions: scoreSuggestions(req, parsed, allTenders, sample), model });
}
