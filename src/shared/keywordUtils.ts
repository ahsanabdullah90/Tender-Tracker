/** Pure keyword whitespace normalisation and English singular/plural root helpers shared by client and server. */

export function normalizeKeywordWhitespace(word: string): string {
  return String(word || '')
    .replace(/\s+/g, ' ')
    .trim();
}

function stemTrailingToken(w: string): string {
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 4 && /(?:ches|shes|xes|zes|ses|oes)$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !/(?:ss|us|is|ics)$/.test(w)) return w.slice(0, -1);
  return w;
}

/**
 * Normalizes a keyword/phrase to a canonical root for duplicate/plural filtering
 * (e.g. "solar panels" -> "solar panel", "batteries" -> "battery", "modules" -> "module",
 * while keeping "wireless", "campus", "analysis", and "switches" accurate).
 */
export function keywordRoot(word: string): string {
  const norm = normalizeKeywordWhitespace(word).toLowerCase();
  if (!norm) return '';
  const parts = norm.split(' ');
  parts[parts.length - 1] = stemTrailingToken(parts[parts.length - 1]);
  return parts.join(' ');
}
