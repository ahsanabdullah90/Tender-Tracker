/**
 * Keyword group rules (docs/13 MATCH-9): which words of a group a tender matches, and whether an
 * ignore word stops it. Wanted words are forgiving (spelling variants, any word order within a
 * short window); ignore words and buyer names stay exact. Pure, so the matcher and the rescorer share it.
 */
import { canonicalizeSpelling } from '../../shared/keywordVariants.js';
import { containsKeyword } from './keywordMatch.js';

export interface KeywordGroupRules {
  name: string;
  positive_keywords?: string[] | null;
  negative_keywords?: string[] | null;
  /** Organizations looked for in the buyer's name only. */
  buyer_keywords?: string[] | null;
  /** "Only together with": when set, the tender must also mention one of these (text or buyer). */
  required_keywords?: string[] | null;
  /** Starred wanted words: they match like wanted words and beat every ignore word. */
  always_keep_keywords?: string[] | null;
  /** The shared common ignore list, attached by the loader when the group has it switched on. */
  common_ignore_keywords?: string[] | null;
}

/** Tender text prepared once and reused for every group and word. */
export interface PreparedTenderText {
  /** Title only, lower case, for ignore words. */
  title: string;
  /** Buyer's name, lower case. */
  buyer: string;
  /** Title, description, reference and document text with spelling variants added. */
  body: string;
  /** Word stem -> positions in `body`, for any-order phrase matching. */
  positions: Map<string, number[]>;
  /**
   * The listing alone (title, description, reference; no document text), for the "only together
   * with" list: bidding documents are full of boilerplate ("degree from a recognised university",
   * "GPS coordinates") that would otherwise let any construction tender pass a school-only group.
   */
  listing: { body: string; positions: Map<string, number[]> };
}

export interface GroupVerdict {
  /** Words (wanted, starred or buyer) that matched; empty when the group does not match. */
  hits: string[];
  /** Set when a wanted word matched but an ignore word in the title stopped the group. */
  blocked: { wanted: string; ignore: string } | null;
}

/** Joining words that keep a phrase in its written order ("supply of", "repair and"). */
const ORDER_WORDS = new Set(['of', 'for', 'and', 'the', 'in', 'to', 'at', 'on', 'with', 'by', 'from', '&', 'a', 'an']);
/** Extra words allowed between the words of an any-order phrase. */
const NEAR_SLACK = 3;
const TOKEN_RE = /[\p{L}\p{N}&]+/gu;

/** Singular stem of a word, so "classrooms" and "classroom" share a position entry. */
export function stemWord(word: string): string {
  const w = word.toLowerCase();
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 4 && /(?:ch|sh|x|z|ss|o)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !/(?:ss|us|is)$/.test(w)) return w.slice(0, -1);
  return w;
}

/** "Curriculum vitae" is a CV, not curriculum work: bidding documents ask every bidder for one. */
const CV_RE = /\bcurricul(?:um|a)[\s-]+vita(?:e|es)?\b/giu;

function indexWords(raw: string): { body: string; positions: Map<string, number[]> } {
  const body = canonicalizeSpelling(raw, 'text').replace(CV_RE, 'cv');
  const positions = new Map<string, number[]>();
  let index = 0;
  for (const match of body.matchAll(TOKEN_RE)) {
    const stem = stemWord(match[0]);
    const list = positions.get(stem);
    if (list) list.push(index);
    else positions.set(stem, [index]);
    index++;
  }
  return { body, positions };
}

/** `body` is the listing text; `documents` (optional) is text read from the tender's documents. */
export function prepareTenderText(fields: {
  title: string;
  buyer?: string | null;
  body: string;
  documents?: string | null;
}): PreparedTenderText {
  const listing = indexWords(fields.body);
  const docs = (fields.documents || '').trim();
  const full = docs ? indexWords(`${fields.body} ${docs}`) : listing;
  return { title: fields.title.toLowerCase(), buyer: (fields.buyer || '').toLowerCase(), ...full, listing };
}

/** True when every word of a phrase without joining words occurs within a short window, in any order. */
function nearMatch(words: string[], positions: Map<string, number[]>): boolean {
  const lists = words.map(w => positions.get(stemWord(w)));
  if (lists.some(l => !l)) return false;
  const span = words.length - 1 + NEAR_SLACK;
  const [first, ...rest] = lists as number[][];
  return first.some(p => rest.every(list => list.some(q => q !== p && Math.abs(q - p) <= span)));
}

/** Wanted-word test: exact whole words after spelling variants, then any word order for plain phrases. */
export function matchesWanted(text: Pick<PreparedTenderText, 'body' | 'positions'>, word: string): boolean {
  const canon = canonicalizeSpelling(word, 'word').trim().replace(/\s+/g, ' ');
  if (!canon) return false;
  if (containsKeyword(text.body, canon)) return true;
  const words = canon.split(' ');
  if (words.length < 2 || words.some(w => ORDER_WORDS.has(w) || !/^[\p{L}\p{N}]+$/u.test(w))) return false;
  return nearMatch(words, text.positions);
}

const list = (words: string[] | null | undefined) => (words || []).filter(w => String(w || '').trim());

/**
 * True when the tender satisfies the group's "only together with" list (or the group has none).
 * Checked in the listing and buyer name only, never in document text.
 */
export function meetsRequired(group: KeywordGroupRules, text: PreparedTenderText): boolean {
  const required = list(group.required_keywords);
  return (
    required.length === 0 ||
    required.some(w => matchesWanted(text.listing, w) || containsKeyword(text.buyer, canonicalizeSpelling(w)))
  );
}

/** The first of the group's ignore words (own list, then the common list) found in the title, if any. */
export function titleIgnoreWord(group: KeywordGroupRules, text: PreparedTenderText): string | undefined {
  return [...list(group.negative_keywords), ...list(group.common_ignore_keywords)].find(w =>
    containsKeyword(text.title, w)
  );
}

/** Applies one group's rules to a tender. */
export function evaluateGroup(group: KeywordGroupRules, text: PreparedTenderText): GroupVerdict {
  const none: GroupVerdict = { hits: [], blocked: null };
  const starred = list(group.always_keep_keywords).filter(w => matchesWanted(text, w));
  const wanted = list(group.positive_keywords).filter(w => matchesWanted(text, w));
  const buyers = list(group.buyer_keywords).filter(w => containsKeyword(text.buyer, w));
  const hits = Array.from(new Set([...starred, ...wanted, ...buyers]));
  if (hits.length === 0) return none;
  if (!meetsRequired(group, text)) return none;
  if (starred.length > 0) return { hits, blocked: null };
  const ignore = titleIgnoreWord(group, text);
  return ignore ? { hits: [], blocked: { wanted: hits[0], ignore } } : { hits, blocked: null };
}

/** True when the group has wanted or starred words (the similarity fallback needs them). */
export function hasWantedWords(group: KeywordGroupRules): boolean {
  return list(group.positive_keywords).length + list(group.always_keep_keywords).length > 0;
}
