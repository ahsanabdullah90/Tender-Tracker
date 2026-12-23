import { PORTAL_DEFINITIONS } from './portalList.js';
import {
  buildTrackEmbeddingText,
  comparePreparedSemanticVectors,
  prepareSemanticVector,
  type PreparedSemanticVector
} from './embeddingService.js';
import {
  evaluateGroup,
  hasWantedWords,
  meetsRequired,
  prepareTenderText,
  titleIgnoreWord,
  type KeywordGroupRules,
  type PreparedTenderText
} from './keywordRules.js';

export { containsKeyword } from './keywordMatch.js';

export type ActiveTrackInput = KeywordGroupRules & {
  id?: string | number;
  /** The profile the group belongs to; empty means the default profile (P-2b). */
  profile_id?: string | null;
  is_active?: number | boolean | null;
  embedding?: Buffer | Uint8Array | number[] | null;
  /** Optional precomputed track semantic vector for tight loops (`prepareActiveTracks`). */
  preparedSemantic?: PreparedSemanticVector | null;
};

/**
 * Track matching: decides which domain tracks a tender belongs to (keyword group rules first, then
 * semantic similarity) and re-scores tracks once a tender's documents have been read. Kept separate
 * from the crawler so the document worker and on-demand actions can use it without import cycles.
 */

export interface MatchableItem {
  title: string;
  organization: string;
  description?: string;
  referenceNo?: string;
  directUrl?: string;
  /** Text read from the tender's documents: wanted words may match it, "only together with" words may not. */
  documentText?: string;
}

/** Prefix of the tag stored in `matched_keywords` for a similarity-only match. */
const SEMANTIC_TAG_PREFIX = '✨ Semantic';
const isSemanticTag = (k: string) => k.startsWith(SEMANTIC_TAG_PREFIX);

const DEFAULT_PORTAL_NAMES = new Set(PORTAL_DEFINITIONS.map(p => p.name.toLowerCase()));

/** The buyer's name, blank when it is only the portal's own name. */
function buyerOf(item: MatchableItem): string {
  const org = (item.organization || '').toLowerCase();
  return DEFAULT_PORTAL_NAMES.has(org) ? '' : org;
}

/** Wanted words look at the title, description, reference and documents; never the buyer's name (MATCH-9). */
function prepareItemText(item: MatchableItem): PreparedTenderText {
  return prepareTenderText({
    title: item.title || '',
    buyer: buyerOf(item),
    body: `${item.title || ''} ${item.description || ''} ${item.referenceNo || ''}`,
    documents: item.documentText
  });
}

/** Precomputes each track's semantic vector once ahead of batch tender matching / re-scoring. */
export function prepareActiveTracks<T extends ActiveTrackInput>(
  tracks: T[]
): (T & { preparedSemantic: PreparedSemanticVector | null })[] {
  return tracks.map(track => {
    if (track.preparedSemantic !== undefined) return { ...track, preparedSemantic: track.preparedSemantic };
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
 * Matches a scraped tender against the active keyword groups: group rules first (MATCH-9), then
 * semantic similarity for groups with wanted words. A similarity-only match also needs the "only
 * together with" list and no ignore word in the title, so it never overrides an ignore word.
 */
export function matchTracks(
  item: MatchableItem,
  activeTracks: ActiveTrackInput[],
  options?: { tenderEmbedding?: Buffer | null; preparedTenderVector?: PreparedSemanticVector | null }
): { matchedTracks: string[]; matchedKeywords: string[]; matchScore: number; semanticScore?: number } {
  const text = prepareItemText(item);
  const tenderSemanticText =
    `${item.title} ${item.description || ''} ${item.documentText || ''} ${buyerOf(item)}`.trim();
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
    const verdict = evaluateGroup(track, text);
    if (verdict.blocked) continue;

    let sim = 0;
    if (hasWantedWords(track)) {
      const trackVec =
        track.preparedSemantic !== undefined
          ? track.preparedSemantic
          : prepareSemanticVector(
              buildTrackEmbeddingText({ name: track.name, positive_keywords: track.positive_keywords || [] }),
              track.embedding instanceof Uint8Array ? track.embedding : null
            );
      sim = comparePreparedSemanticVectors(tenderVec, trackVec);
      if (sim > maxSemanticSim) maxSemanticSim = sim;
    }

    if (verdict.hits.length > 0) {
      matchedTracks.push(track.name);
      for (const hit of verdict.hits) {
        const lower = hit.toLowerCase();
        if (!seenExactLower.has(lower)) {
          seenExactLower.add(lower);
          exactKeywords.push(hit);
        }
      }
    } else if (sim >= 0.58 && meetsRequired(track, text) && !titleIgnoreWord(track, text)) {
      matchedTracks.push(track.name);
      const pct = Math.round(sim * 100);
      semanticTags.push(`${SEMANTIC_TAG_PREFIX} (${pct}%)`);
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
 * wanted word in the listing but was stopped by an ignore word in the title. Empty when no wanted
 * word occurs at all. Shown in the Filtered out list (docs/13 MATCH-7).
 */
export function explainTrackMiss(item: MatchableItem, activeTracks: ActiveTrackInput[]): BlockedTrackMatch[] {
  const text = prepareItemText(item);
  const blockedBy: BlockedTrackMatch[] = [];
  for (const track of activeTracks) {
    const { blocked } = evaluateGroup(track, text);
    if (blocked) blockedBy.push({ track: track.name, ...blocked });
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

/** Words that say nothing about the work itself ("Tender Notice", "General Works", "NIT No. 5"). */
const GENERIC_LISTING_WORDS = new Set(
  (
    'tender tenders notice notices nit invitation invitations bid bids bidding sealed open eoi rfp rfq rfb ' +
    'request proposal proposals quotation quotations expression interest advertisement advert work works ' +
    'civil general various misc miscellaneous original development annual project projects package lot ' +
    'procurement purchase supply provision required no ref reference fy year financial programme program ' +
    'of for the and in at to on by from with a an under'
  ).split(' ')
);

/**
 * True when the listing names no line of work, so only its documents can say what the tender is
 * ("Tender Notice", "General Works", "CWD-05-2026/27"). Codes, numbers and years do not count.
 */
export function isGenericListing(item: MatchableItem): boolean {
  const text = `${item.title || ''} ${item.description || ''}`.toLowerCase();
  const words = text.match(/\p{L}{3,}/gu) || [];
  return words.filter(w => !GENERIC_LISTING_WORDS.has(w)).length < 3;
}

/**
 * Re-scores a tender's tracks using the scope of work read from its documents (docs/13 §2.5).
 *  - Documents add a track only when the listing itself names no line of work (`isGenericListing`):
 *    bidding documents are mostly boilerplate and BOQs, so a word met only there ("solar" street
 *    lights, "curriculum" vitae) says little about what the tender is.
 *  - Ignore words are checked in the title only (MATCH-9), so document text never removes a track
 *    matched by a keyword; a similarity-only track is dropped if it no longer matches.
 *  - Tracks that are no longer active are left as they were.
 */
export function applyDocumentScopeToTracks(
  base: { matchedTracks: string[]; matchedKeywords: string[] },
  item: MatchableItem,
  scopeText: string,
  activeTracks: ActiveTrackInput[]
): { tracks: string[]; keywords: string[]; changed: boolean; matchScore?: number } {
  if (!scopeText || !scopeText.trim()) {
    return { tracks: base.matchedTracks, keywords: base.matchedKeywords, changed: false };
  }
  const documentText = `${item.documentText || ''} ${scopeText}`.trim();
  const withScope = matchTracks({ ...item, documentText }, activeTracks);
  const activeNames = new Set(activeTracks.map(t => t.name));
  const mayGain = isGenericListing(item);
  const tracks = withScope.matchedTracks.filter(name => mayGain || base.matchedTracks.includes(name));
  for (const name of base.matchedTracks) {
    if (!activeNames.has(name) && !tracks.includes(name)) tracks.push(name);
  }

  let keywords: string[] = [];
  if (tracks.length > 0) {
    // Words matched for groups that are no longer active stay; active groups are re-read in full.
    const activeWords = new Set(
      activeTracks.flatMap(t =>
        [...(t.positive_keywords || []), ...(t.always_keep_keywords || []), ...(t.buyer_keywords || [])].map(w =>
          String(w).toLowerCase()
        )
      )
    );
    const keptBase = base.matchedKeywords.filter(k => !isSemanticTag(k) && !activeWords.has(k.toLowerCase()));
    // Only words of the groups the tender keeps; a group it did not gain contributes none.
    const fullText = prepareItemText({ ...item, documentText });
    const keptHits = activeTracks.filter(t => tracks.includes(t.name)).flatMap(t => evaluateGroup(t, fullText).hits);
    const exact = Array.from(new Set([...keptBase, ...keptHits]));
    keywords = exact.length > 0 ? exact : Array.from(new Set(withScope.matchedKeywords.filter(isSemanticTag)));
  }
  const changed =
    tracks.length !== base.matchedTracks.length ||
    tracks.some(t => !base.matchedTracks.includes(t)) ||
    keywords.length !== base.matchedKeywords.length ||
    keywords.some(k => !base.matchedKeywords.includes(k));
  // The score of the listing plus documents, so a caller releasing a held tender need not match again (SCR-8).
  return { tracks, keywords, changed, matchScore: withScope.matchScore };
}
