import { PORTAL_DEFINITIONS } from './portalList.js';
import {
  buildTrackEmbeddingText,
  comparePreparedSemanticVectors,
  prepareSemanticVector,
  type PreparedSemanticVector
} from './embeddingService.js';

export type ActiveTrackInput = {
  id?: string | number;
  name: string;
  positive_keywords?: string[] | null;
  negative_keywords?: string[] | null;
  is_active?: number | boolean | null;
  embedding?: Buffer | Uint8Array | number[] | null;
  /** Optional precomputed track semantic vector for tight loops (`prepareActiveTracks`). */
  preparedSemantic?: PreparedSemanticVector | null;
};

/**
 * Track matching: decides which domain tracks a tender belongs to (keywords first, then semantic
 * similarity) and re-scores tracks once a tender's documents have been read. Kept separate from
 * the crawler so the document worker and on-demand actions can use it without import cycles.
 */

export interface MatchableItem {
  title: string;
  organization: string;
  description?: string;
  referenceNo?: string;
  directUrl?: string;
}

const DEFAULT_PORTAL_NAMES = new Set(PORTAL_DEFINITIONS.map(p => p.name.toLowerCase()));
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
    re = new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, 'iu');
    if (keywordCache.size >= MAX_KEYWORD_CACHE) {
      const oldest = keywordCache.keys().next().value;
      if (oldest !== undefined) keywordCache.delete(oldest);
    }
    keywordCache.set(kw, re);
  }
  return re.test(text);
}

/** Precomputes each track's semantic vector once ahead of batch tender matching / re-scoring. */
export function prepareActiveTracks<T extends ActiveTrackInput>(tracks: T[]): T[] {
  return tracks.map(track => {
    if (track.preparedSemantic !== undefined) return track;
    const trackText = buildTrackEmbeddingText({
      name: track.name,
      positive_keywords: track.positive_keywords || []
    });
    const blob = track.embedding instanceof Uint8Array ? track.embedding : null;
    return {
      ...track,
      preparedSemantic: prepareSemanticVector(trackText, blob)
    };
  });
}

/**
 * Matches scraped tender against active domain tracks using the Hybrid Keyword + Semantic Engine
 */
export function matchTracks(
  item: MatchableItem,
  activeTracks: ActiveTrackInput[],
  options?: { tenderEmbedding?: Buffer | null; preparedTenderVector?: PreparedSemanticVector | null }
): { matchedTracks: string[]; matchedKeywords: string[]; matchScore: number; semanticScore?: number } {
  // Exclude generic portal name from keyword matching to prevent 100% false-positive matches on education/skills portals
  const orgLower = (item.organization || '').toLowerCase();
  const orgForMatching = DEFAULT_PORTAL_NAMES.has(orgLower) ? '' : orgLower;
  const combinedText =
    `${item.title} ${item.description || ''} ${orgForMatching} ${item.referenceNo || ''}`.toLowerCase();
  const tenderSemanticText = `${item.title} ${item.description || ''} ${orgForMatching}`.trim();
  const tenderVec =
    options?.preparedTenderVector !== undefined
      ? options.preparedTenderVector
      : prepareSemanticVector(tenderSemanticText, options?.tenderEmbedding);

  const matchedTracks: string[] = [];
  const exactKeywords: string[] = [];
  const seenExactLower = new Set<string>();
  const semanticTags: string[] = [];
  const semanticDiscoveryScores: number[] = [];
  let maxSemanticSim = 0;

  for (const track of activeTracks) {
    // Stage 1: Hard Negative Keyword Gate (AI never overrides negative keywords)
    const hasNegative = track.negative_keywords?.some((neg: string) => containsKeyword(combinedText, neg));
    if (hasNegative) continue;

    const posKeywords: string[] = track.positive_keywords || [];
    if (posKeywords.length === 0) continue;

    // Stage 2: Exact Positive Keyword Check (whole words)
    const hitKeywords: string[] = [];
    for (const pos of posKeywords) {
      if (containsKeyword(combinedText, pos)) {
        hitKeywords.push(pos);
      }
    }

    // Stage 3: Semantic Vector Similarity (using precomputed vectors when provided)
    const trackVec =
      track.preparedSemantic !== undefined
        ? track.preparedSemantic
        : prepareSemanticVector(
            buildTrackEmbeddingText({ name: track.name, positive_keywords: posKeywords }),
            track.embedding instanceof Uint8Array ? track.embedding : null
          );
    const sim = comparePreparedSemanticVectors(tenderVec, trackVec);
    if (sim > maxSemanticSim) maxSemanticSim = sim;

    if (hitKeywords.length > 0) {
      matchedTracks.push(track.name);
      for (const hit of hitKeywords) {
        const lower = hit.toLowerCase();
        if (!seenExactLower.has(lower)) {
          seenExactLower.add(lower);
          exactKeywords.push(hit);
        }
      }
    } else if (sim >= 0.58) {
      matchedTracks.push(track.name);
      const pct = Math.round(sim * 100);
      semanticTags.push(`✨ Semantic (${pct}%)`);
      semanticDiscoveryScores.push(Math.min(85, Math.max(35, pct)));
    }
  }

  const uniqueSemanticTags = Array.from(new Set(semanticTags));
  const matchedKeywords = exactKeywords.length > 0 ? exactKeywords : uniqueSemanticTags;
  let matchScore = 0;
  if (matchedTracks.length > 0) {
    if (exactKeywords.length > 0) {
      matchScore = Math.min(100, Math.max(30, exactKeywords.length * 20));
    } else if (semanticDiscoveryScores.length > 0) {
      matchScore = Math.max(...semanticDiscoveryScores);
    }
  }

  return {
    matchedTracks,
    matchedKeywords,
    matchScore,
    semanticScore: Math.round(maxSemanticSim * 1000) / 1000
  };
}

/** One group whose wanted word was found but which an ignore word kept from matching. */
export interface BlockedTrackMatch {
  track: string;
  wanted: string;
  ignore: string;
}

/**
 * Explains a listing that matched no track by keyword: `blockedBy` lists each group that had a
 * wanted word in the listing text but was stopped by one of its ignore words. Empty when no
 * wanted word occurs at all. Shown in the Filtered out list (docs/13 MATCH-7).
 */
export function explainTrackMiss(item: MatchableItem, activeTracks: ActiveTrackInput[]): BlockedTrackMatch[] {
  const orgLower = (item.organization || '').toLowerCase();
  const orgForMatching = DEFAULT_PORTAL_NAMES.has(orgLower) ? '' : orgLower;
  const combinedText =
    `${item.title} ${item.description || ''} ${orgForMatching} ${item.referenceNo || ''}`.toLowerCase();
  const blockedBy: BlockedTrackMatch[] = [];
  for (const track of activeTracks) {
    const ignore = (track.negative_keywords || []).find(neg => containsKeyword(combinedText, neg));
    if (!ignore) continue;
    const wanted = (track.positive_keywords || []).find(pos => containsKeyword(combinedText, pos));
    if (wanted) blockedBy.push({ track: track.name, wanted, ignore });
  }
  return blockedBy;
}

/** A one-line reason for the Filtered out list from `explainTrackMiss`. */
export function describeTrackMiss(blockedBy: BlockedTrackMatch[]): {
  reason: 'no_keyword' | 'ignore_word';
  detail: string | null;
  hadWantedWord: boolean;
} {
  if (blockedBy.length === 0) return { reason: 'no_keyword', detail: null, hadWantedWord: false };
  const parts = blockedBy
    .slice(0, 3)
    .map(b => `"${b.wanted}" matched ${b.track}, but the ignore word "${b.ignore}" stopped it`);
  return { reason: 'ignore_word', detail: parts.join('; '), hadWantedWord: true };
}

/**
 * Re-scores a tender's tracks using the scope of work read from its documents (docs/13 §2.5).
 *  - A tender may GAIN tracks the document text matches.
 *  - It never loses a track matched by an exact keyword in the listing; a semantic-only track is
 *    dropped if it no longer matches once the document text is included.
 *  - A track's negative keyword found in the document text removes that track.
 * If every track would be removed, the original tracks are kept and `excludedBy` explains why,
 * so the caller can flag the tender for review instead of silently dropping it.
 */
export function applyDocumentScopeToTracks(
  base: { matchedTracks: string[]; matchedKeywords: string[] },
  item: MatchableItem,
  scopeText: string,
  activeTracks: ActiveTrackInput[]
): { tracks: string[]; keywords: string[]; excludedBy: string[]; changed: boolean } {
  const unchanged = {
    tracks: base.matchedTracks,
    keywords: base.matchedKeywords,
    excludedBy: [] as string[],
    changed: false
  };
  if (!scopeText || !scopeText.trim()) return unchanged;

  const withScope = matchTracks({ ...item, description: `${item.description || ''} ${scopeText}` }, activeTracks);
  const scopeLower = scopeText.toLowerCase();
  const orgForMatching = DEFAULT_PORTAL_NAMES.has((item.organization || '').toLowerCase())
    ? ''
    : item.organization || '';
  const listingText =
    `${item.title} ${item.description || ''} ${orgForMatching} ${item.referenceNo || ''}`.toLowerCase();

  const tracks: string[] = [];
  const excludedBy: string[] = [];
  for (const track of activeTracks) {
    const inBase = base.matchedTracks.includes(track.name);
    const inScope = withScope.matchedTracks.includes(track.name);
    if (!inBase && !inScope) continue;
    const negative = (track.negative_keywords || []).find((n: string) => containsKeyword(scopeLower, String(n)));
    if (negative) {
      excludedBy.push(`${track.name} ("${negative}")`);
      continue;
    }
    const keywordMatchedInListing =
      inBase && (track.positive_keywords || []).some((k: string) => containsKeyword(listingText, String(k)));
    if (keywordMatchedInListing || inScope) tracks.push(track.name);
  }
  // Tracks from the listing that are no longer active are left as they were.
  for (const name of base.matchedTracks) {
    if (!activeTracks.some(t => t.name === name) && !tracks.includes(name)) tracks.push(name);
  }

  if (tracks.length === 0) {
    if (excludedBy.length > 0) return { ...unchanged, excludedBy };
    return { tracks: [], keywords: [], excludedBy: [], changed: base.matchedTracks.length > 0 };
  }
  const droppedTracks = activeTracks.filter(t => base.matchedTracks.includes(t.name) && !tracks.includes(t.name));
  const droppedKeywords = new Set<string>(droppedTracks.flatMap(t => (t.positive_keywords || []).map(String)));
  const keptActiveKeywords = new Set<string>(
    activeTracks.filter(t => tracks.includes(t.name)).flatMap(t => (t.positive_keywords || []).map(String))
  );
  const filteredBase = base.matchedKeywords.filter(k => {
    if (k.startsWith('✨ Semantic')) return false;
    if (droppedKeywords.has(k) && !keptActiveKeywords.has(k)) return false;
    return true;
  });
  const combinedExact = Array.from(
    new Set([...filteredBase, ...withScope.matchedKeywords.filter(k => !k.startsWith('✨ Semantic'))])
  );
  const semanticFallback = [...withScope.matchedKeywords, ...base.matchedKeywords].filter(k =>
    k.startsWith('✨ Semantic')
  );
  const keywords = combinedExact.length > 0 ? combinedExact : Array.from(new Set(semanticFallback));
  const changed =
    tracks.length !== base.matchedTracks.length ||
    tracks.some(t => !base.matchedTracks.includes(t)) ||
    keywords.length !== base.matchedKeywords.length ||
    keywords.some(k => !base.matchedKeywords.includes(k));
  return { tracks, keywords, excludedBy, changed };
}
