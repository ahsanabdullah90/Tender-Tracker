import { createHash } from 'crypto';
import {
  getAllDomainTracks,
  getAppSetting,
  getGeminiApiKey,
  getTendersForKeywordStats,
  listAppSettingsWithPrefix,
  setAppSetting,
  type KeywordStatsTenderRow
} from '../db/index.js';
import { containsKeyword } from '../domain/trackMatcher.js';
import { asErrorLike } from '../../shared/errors.js';
import { generateWithFallback, getAiClient } from './geminiClient.js';
import { getDailyKeywordUsage, isKeywordAssistEnabled, tryConsumeDailyKeywordCall } from './ingestBudget.js';

/**
 * AI keyword suggestions for the Keywords tab (Gemini Flash-Lite).
 *
 * The AI only SUGGESTS words; the operator approves each one, and tender matching stays local
 * and deterministic (`trackMatcher.ts`). One Gemini call per button press, cached for 30 days,
 * capped per day. Only domain names, keywords and public tender titles are sent
 * (privacy class `public_tender`); nothing from the Firm Vault, proposals or documents.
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
  maxSuggestions: 20
};

export const KEYWORD_ASSIST_CACHE_PREFIX = 'ai_keyword_cache:';

export type KeywordSuggestMode = 'words' | 'ignore';

export interface KeywordSuggestion {
  word: string;
  reason: string;
  /** Words mode: tenders whose listing contains the word. Ignore mode: Passed tenders in this domain it covers. */
  matches: number;
  /** Ignore mode only: other (not Passed) tenders in this domain the word would also hide. */
  keptHidden?: number;
}

export type KeywordSuggestStatus = 'ok' | 'no_key' | 'disabled' | 'limit_reached' | 'unavailable' | 'no_passed';

export interface KeywordSuggestResult {
  status: KeywordSuggestStatus;
  message?: string;
  suggestions: KeywordSuggestion[];
  cached: boolean;
  model: string | null;
  usage: { used: number; limit: number };
}

export interface KeywordSuggestRequest {
  mode: KeywordSuggestMode;
  name: string;
  positive: string[];
  negative: string[];
  /** Saved domain id, so tenders already tagged with the stored name can be sampled. */
  trackId?: string;
}

function usage(): { used: number; limit: number } {
  return getDailyKeywordUsage();
}

// ---------------------------------------------------------------------------
// Word normalisation and local hit counts
// ---------------------------------------------------------------------------

export function normalizeSuggestedWord(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const word = raw
    .replace(/[“”"'`]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,.;:()-]+|[\s,.;:()-]+$/g, '')
    .trim();
  if (word.length < 2 || word.length > 60) return null;
  if (word.split(' ').length > 5) return null;
  if (!/[\p{L}\p{N}]/u.test(word)) return null;
  return word;
}

/** Lower-cased form with a trailing plural removed, so "panels" counts as a repeat of "panel". */
function wordRoot(word: string): string {
  const w = word.toLowerCase();
  if (w.length > 4 && w.endsWith('es')) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s')) return w.slice(0, -1);
  return w;
}

function listingText(t: KeywordStatsTenderRow): string {
  return `${t.title || ''} ${t.description || ''} ${t.organization || ''} ${t.reference_no || ''}`.toLowerCase();
}

function inDomain(t: KeywordStatsTenderRow, domainName: string): boolean {
  if (!t.domain_tracks) return false;
  try {
    const tracks = JSON.parse(t.domain_tracks) as unknown;
    return Array.isArray(tracks) && tracks.includes(domainName);
  } catch {
    /* malformed JSON column: treat as untagged */
    return false;
  }
}

interface DomainSample {
  domainTenders: KeywordStatsTenderRow[];
  passed: KeywordStatsTenderRow[];
  kept: KeywordStatsTenderRow[];
}

function sampleDomain(allTenders: KeywordStatsTenderRow[], domainName: string | null): DomainSample {
  if (!domainName) return { domainTenders: [], passed: [], kept: [] };
  const domainTenders = allTenders.filter(t => inDomain(t, domainName));
  return {
    domainTenders,
    passed: domainTenders.filter(t => t.pipeline_status === 'Passed'),
    kept: domainTenders.filter(t => t.pipeline_status !== 'Passed')
  };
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
// Prompt, schema and parsing
// ---------------------------------------------------------------------------

const SYSTEM_PROMPT =
  'You help a procurement analyst in Pakistan maintain keyword lists that tag public tenders by business domain. ' +
  'Matching is whole-word and case-insensitive, and a trailing "s"/"es" plural is matched automatically. ' +
  'Suggest English words and short phrases only. Reply only with JSON matching the schema.';

const RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    suggestions: {
      type: 'array',
      items: {
        type: 'object',
        properties: { word: { type: 'string' }, reason: { type: 'string' } },
        required: ['word', 'reason']
      }
    }
  },
  required: ['suggestions']
};

const bullet = (items: string[]) => (items.length ? items.map(i => `- ${i}`).join('\n') : '- (none)');

export function buildKeywordPrompt(
  req: KeywordSuggestRequest,
  titles: { sample: string[]; passed: string[]; kept: string[] }
): string {
  const header = `Domain: ${req.name}
Current words to look for: ${req.positive.length ? req.positive.join(', ') : '(none yet)'}
Current ignore words: ${req.negative.length ? req.negative.join(', ') : '(none)'}`;

  if (req.mode === 'ignore') {
    return `${header}

Tenders tagged with this domain that the analyst PASSED on as not relevant:
${bullet(titles.passed)}

Tenders in this domain that are still of interest:
${bullet(titles.kept)}

Task: suggest up to 10 ignore words or short phrases (1-4 words) that appear in the passed tenders but not in the tenders still of interest, so adding them to the ignore list removes similar irrelevant tenders in future.
Rules: never suggest a word that is central to the domain itself, that is already a current word or ignore word, or that appears in the tenders still of interest. Prefer specific words over generic ones.
For each, give a reason of at most 12 words.`;
  }

  return `${header}

Recent tender titles already tagged with this domain:
${bullet(titles.sample)}

Task: suggest up to 15 NEW words or short phrases (1-4 words) that tenders in this domain commonly use and that are missing from the current words: synonyms, abbreviations and acronyms used in Pakistani public procurement, alternative spellings (US/UK, hyphenation), and standard tender phrasing.
Rules: avoid generic words that would match unrelated tenders (supply, works, services, procurement, tender, purchase, government, Pakistan, department). Do not repeat current words, ignore words, or simple plurals of them. English only.
For each, give a reason of at most 12 words.`;
}

export function parseKeywordSuggestions(raw: string | null): { word: string; reason: string }[] {
  if (!raw) return [];
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```$/, '')
    .trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    /* model returned non-JSON despite the schema: no suggestions */
    return [];
  }
  const list =
    parsed && typeof parsed === 'object' && Array.isArray((parsed as { suggestions?: unknown }).suggestions)
      ? ((parsed as { suggestions: unknown[] }).suggestions as unknown[])
      : Array.isArray(parsed)
        ? parsed
        : [];
  const out: { word: string; reason: string }[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const word = normalizeSuggestedWord((item as { word?: unknown }).word);
    if (!word) continue;
    const reasonRaw = (item as { reason?: unknown }).reason;
    const reason = typeof reasonRaw === 'string' ? reasonRaw.replace(/\s+/g, ' ').trim().slice(0, 160) : '';
    out.push({ word, reason });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Cache (app_settings rows under KEYWORD_ASSIST_CACHE_PREFIX)
// ---------------------------------------------------------------------------

interface CacheEntry {
  createdAt: number;
  model: string | null;
  suggestions: { word: string; reason: string }[];
}

export function buildKeywordCacheKey(
  req: KeywordSuggestRequest,
  titles: { sample: string[]; passed: string[]; kept: string[] }
): string {
  const norm = (list: string[]) => [...new Set(list.map(w => w.trim().toLowerCase()).filter(Boolean))].sort();
  const material = JSON.stringify({
    v: KEYWORD_ASSIST_PROMPT_VERSION,
    mode: req.mode,
    name: req.name.trim().toLowerCase(),
    positive: norm(req.positive),
    negative: norm(req.negative),
    titles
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

function scoreSuggestions(
  req: KeywordSuggestRequest,
  raw: { word: string; reason: string }[],
  allTenders: KeywordStatsTenderRow[],
  sample: DomainSample
): KeywordSuggestion[] {
  const existing = new Set([...req.positive, ...req.negative].map(wordRoot));
  const seen = new Set<string>();
  const allTexts = req.mode === 'words' ? allTenders.map(listingText) : [];
  const passedTexts = sample.passed.map(listingText);
  const keptTexts = sample.kept.map(listingText);

  const out: KeywordSuggestion[] = [];
  for (const { word, reason } of raw) {
    const root = wordRoot(word);
    if (existing.has(root) || seen.has(root)) continue;
    seen.add(root);
    if (req.mode === 'words') {
      out.push({ word, reason, matches: allTexts.filter(t => containsKeyword(t, word)).length });
    } else {
      out.push({
        word,
        reason,
        matches: passedTexts.filter(t => containsKeyword(t, word)).length,
        keptHidden: keptTexts.filter(t => containsKeyword(t, word)).length
      });
    }
    if (out.length >= KEYWORD_ASSIST_DEFAULTS.maxSuggestions) break;
  }
  // Words that would match nothing go last; otherwise keep the model's order.
  return out
    .map((s, i) => ({ s, i }))
    .sort((a, b) => Number(a.s.matches === 0) - Number(b.s.matches === 0) || a.i - b.i)
    .map(x => x.s);
}

export async function suggestKeywords(req: KeywordSuggestRequest): Promise<KeywordSuggestResult> {
  if (!isKeywordAssistEnabled()) {
    return result('disabled', { message: 'AI keyword suggestions are turned off in Settings → AI.' });
  }
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    return result('no_key', { message: 'Add a Gemini API key in Settings → AI to get suggestions.' });
  }

  const storedName = req.trackId ? (getAllDomainTracks().find(t => t.id === req.trackId)?.name ?? null) : null;
  const allTenders = getTendersForKeywordStats();
  const sample = sampleDomain(allTenders, storedName ?? req.name.trim());

  if (req.mode === 'ignore' && sample.passed.length === 0) {
    return result('no_passed', {
      message: 'Mark a few tenders in this domain as Passed first. Ignore words are suggested from what you passed on.'
    });
  }

  const titles = {
    sample:
      req.mode === 'words'
        ? uniqueTitles(sample.kept.concat(sample.passed), KEYWORD_ASSIST_DEFAULTS.maxSampleTitles)
        : [],
    passed: req.mode === 'ignore' ? uniqueTitles(sample.passed, KEYWORD_ASSIST_DEFAULTS.maxPassedTitles) : [],
    kept: req.mode === 'ignore' ? uniqueTitles(sample.kept, KEYWORD_ASSIST_DEFAULTS.maxKeptTitles) : []
  };

  const cacheKey = buildKeywordCacheKey(req, titles);
  const hit = readCache(cacheKey);
  if (hit) {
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
  try {
    const ai = getAiClient(apiKey);
    raw = await generateWithFallback(
      ai,
      {
        contents: [{ role: 'user', parts: [{ text: buildKeywordPrompt(req, titles) }] }],
        config: {
          systemInstruction: SYSTEM_PROMPT,
          responseMimeType: 'application/json',
          responseSchema: RESPONSE_SCHEMA,
          temperature: 0.2,
          maxOutputTokens: 2048
        }
      },
      KEYWORD_ASSIST_MODELS
    );
  } catch (errCaught) {
    const err = asErrorLike(errCaught);
    console.warn('[KeywordAssist:public_tender] Gemini call failed:', err?.message || String(err));
  }

  const parsed = parseKeywordSuggestions(raw);
  if (!raw || parsed.length === 0) {
    return result('unavailable', {
      message: 'Gemini did not return suggestions just now. Try again in a minute.'
    });
  }

  const model = 'Gemini Flash-Lite';
  writeCache(cacheKey, { createdAt: Date.now(), model, suggestions: parsed });
  return result('ok', { suggestions: scoreSuggestions(req, parsed, allTenders, sample), model });
}
