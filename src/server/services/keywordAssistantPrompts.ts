/**
 * Pure prompts, schemas, word normalisation and response parsing for the AI keyword assistant.
 * Kept separate from `keywordAssistant.ts` so prompts stay easy to read and modules stay compact.
 */

export type KeywordSuggestMode = 'words' | 'ignore' | 'missed' | 'starter';

export interface KeywordSuggestRequest {
  mode: KeywordSuggestMode;
  name: string;
  positive: string[];
  negative: string[];
  /** Saved domain id, so tenders already tagged with the stored name can be sampled. */
  trackId?: string;
  /** Plain-English sentence describing a domain to start from (`mode: 'starter'`). */
  description?: string;
}

export interface KeywordPromptTitles {
  sample: string[];
  passed: string[];
  kept: string[];
  missed?: string[];
}

export interface RawWordSuggestion {
  word: string;
  reason: string;
}

export interface ParsedStarterSuggestion {
  name: string | null;
  suggestions: RawWordSuggestion[];
  ignoreSuggestions: RawWordSuggestion[];
}

export const KEYWORD_SYSTEM_PROMPT =
  'You help a procurement analyst in Pakistan maintain keyword lists that tag public tenders by business domain. ' +
  'Matching is whole-word and case-insensitive, and a trailing "s"/"es" plural is matched automatically. ' +
  'Suggest English words and short phrases only. Reply only with JSON matching the schema.';

export const KEYWORD_RESPONSE_SCHEMA = {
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

export const STARTER_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    suggestions: {
      type: 'array',
      items: {
        type: 'object',
        properties: { word: { type: 'string' }, reason: { type: 'string' } },
        required: ['word', 'reason']
      }
    },
    ignore_suggestions: {
      type: 'array',
      items: {
        type: 'object',
        properties: { word: { type: 'string' }, reason: { type: 'string' } },
        required: ['word', 'reason']
      }
    }
  },
  required: ['name', 'suggestions', 'ignore_suggestions']
};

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

const bullet = (items: string[]) => (items.length ? items.map(i => `- ${i}`).join('\n') : '- (none)');

export function buildKeywordPrompt(req: KeywordSuggestRequest, titles: KeywordPromptTitles): string {
  if (req.mode === 'starter') {
    const desc = (req.description || '').replace(/\s+/g, ' ').trim();
    const typedName = req.name.trim();
    return `Analyst description of the business domain to track:
"${desc}"${typedName ? `\nWorking domain name: ${typedName}` : ''}
Current words to look for: ${req.positive.length ? req.positive.join(', ') : '(none yet)'}
Current ignore words: ${req.negative.length ? req.negative.join(', ') : '(none)'}

Task:
1. Propose a concise 2-5 word English domain name in "name".
2. Suggest up to 12 specific English words or short phrases (1-4 words) for "suggestions" that appear in Pakistani public procurement tender titles/descriptions for this domain (include key terms, standard abbreviations/acronyms, and common US/UK variants).
3. Suggest up to 8 specific English ignore words or short phrases (1-4 words) for "ignore_suggestions" covering exclusions mentioned in the description or common unrelated false positives.
Rules: avoid generic procurement words (supply, works, services, procurement, tender, purchase, government, Pakistan, department). Do not repeat current words, ignore words, or simple plurals of them. English only. For each word, give a reason of at most 12 words.`;
  }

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

  if (req.mode === 'missed') {
    return `${header}

Tenders in this domain caught only by AI semantic similarity (no exact keyword matched their listing):
${bullet(titles.missed || [])}

Task: suggest up to 12 NEW English words or short phrases (1-4 words) drawn from or matching these titles so deterministic keyword matching catches similar tenders directly without relying on semantic fallback.
Rules: avoid generic words that would match unrelated tenders (supply, works, services, procurement, tender, purchase, government, Pakistan, department). Do not repeat current words, ignore words, or simple plurals of them. English only.
For each, give a reason of at most 12 words.`;
  }

  return `${header}

Recent tender titles already tagged with this domain:
${bullet(titles.sample)}

Task: suggest up to 15 NEW words or short phrases (1-4 words) that tenders in this domain commonly use and that are missing from the current words: synonyms, abbreviations and acronyms used in Pakistani public procurement, alternative spellings (US/UK, hyphenation), and standard tender phrasing.
Rules: avoid generic words that would match unrelated tenders (supply, works, services, procurement, tender, purchase, government, Pakistan, department). Do not repeat current words, ignore words, or simple plurals of them. English only.
For each, give a reason of at most 12 words.`;
}

function stripJsonFence(raw: string): string {
  return raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```$/, '')
    .trim();
}

function parseWordReasonList(list: unknown): RawWordSuggestion[] {
  if (!Array.isArray(list)) return [];
  const out: RawWordSuggestion[] = [];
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

export function parseKeywordSuggestions(raw: string | null): RawWordSuggestion[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonFence(raw));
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
  return parseWordReasonList(list);
}

export function parseStarterSuggestion(raw: string | null): ParsedStarterSuggestion {
  if (!raw) return { name: null, suggestions: [], ignoreSuggestions: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonFence(raw));
  } catch {
    /* model returned non-JSON despite the schema: no starter suggestion */
    return { name: null, suggestions: [], ignoreSuggestions: [] };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { name: null, suggestions: [], ignoreSuggestions: [] };
  }
  const obj = parsed as { name?: unknown; suggestions?: unknown; ignore_suggestions?: unknown };
  const rawName = typeof obj.name === 'string' ? obj.name.replace(/\s+/g, ' ').trim().slice(0, 100) : '';
  return {
    name: rawName.length >= 2 ? rawName : null,
    suggestions: parseWordReasonList(obj.suggestions),
    ignoreSuggestions: parseWordReasonList(obj.ignore_suggestions)
  };
}
