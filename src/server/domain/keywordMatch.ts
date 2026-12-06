/** Whole-word keyword test shared by the track matcher and the keyword group rules. */

const MAX_KEYWORD_CACHE = 2000;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildLastWordPattern(lastWord: string): string {
  if (lastWord.length >= 4 && lastWord.endsWith('ies')) {
    return `${escapeRegExp(lastWord.slice(0, -3))}(?:y|ies)`;
  }
  if (lastWord.length >= 4 && /[^aeiou]y$/.test(lastWord)) {
    return `${escapeRegExp(lastWord.slice(0, -1))}(?:y|ies)`;
  }
  if (lastWord.length >= 5 && /(?:ches|shes|xes|zes|ses|oes)$/.test(lastWord)) {
    return `${escapeRegExp(lastWord.slice(0, -2))}(?:es)?`;
  }
  if (lastWord.length >= 5 && lastWord.endsWith('s') && !/(?:ss|us|is|ics)$/.test(lastWord)) {
    return `${escapeRegExp(lastWord.slice(0, -1))}(?:e?s)?`;
  }
  return `${escapeRegExp(lastWord)}(?:e?s)?`;
}

const keywordCache = new Map<string, RegExp>();

/**
 * True when `keyword` occurs in `text` as whole words: "car" does not match "care", "it" does not
 * match "audit", but "solar" matches "Solar-powered", "civil works" matches "civil  works",
 * "battery" matches "batteries", and plural keywords like "solar panels" match "solar panel".
 * A word right after "non-" ("non-consultancy", "non consulting") does not match.
 */
export function containsKeyword(text: string, keyword: string): boolean {
  const kw = String(keyword || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  if (!kw) return false;
  let re = keywordCache.get(kw);
  if (!re) {
    const tokens = kw.split(' ');
    const lastIdx = tokens.length - 1;
    const body = tokens
      .map((tok, idx) => (idx === lastIdx ? buildLastWordPattern(tok) : escapeRegExp(tok)))
      .join('\\s+');
    // "Non-consultancy services" is not consultancy: a word negated by "non-" does not count.
    re = new RegExp(`(?<![\\p{L}\\p{N}])(?<!\\bnon[\\s-])${body}(?![\\p{L}\\p{N}])`, 'iu');
    if (keywordCache.size >= MAX_KEYWORD_CACHE) {
      const oldest = keywordCache.keys().next().value;
      if (oldest !== undefined) keywordCache.delete(oldest);
    }
    keywordCache.set(kw, re);
  }
  return re.test(text);
}
