import { findTendersByReferenceNorm, findDedupCandidates, findSamePortalExactClosingCandidates } from '../db/index.js';
import { computeTextSemanticSimilarity } from '../domain/embeddingService.js';
import { normalizeText } from '../../shared/documentUtils.js';

export { normalizeText };

/**
 * Calculates Dice's coefficient (Bigram similarity) between two strings.
 * Returns a value between 0.0 and 1.0.
 */
export function calculateStringSimilarity(str1: string, str2: string): number {
  const s1 = normalizeText(str1);
  const s2 = normalizeText(str2);

  if (s1.length < 2 || s2.length < 2) return 0.0;
  if (s1 === s2) return 1.0;

  const getBigrams = (str: string) => {
    const bigrams = new Map<string, number>();
    for (let i = 0; i < str.length - 1; i++) {
      const bigram = str.substring(i, i + 2);
      bigrams.set(bigram, (bigrams.get(bigram) || 0) + 1);
    }
    return bigrams;
  };

  const b1 = getBigrams(s1);
  const b2 = getBigrams(s2);

  let intersection = 0;
  for (const [bigram, count1] of b1.entries()) {
    const count2 = b2.get(bigram);
    if (count2) {
      intersection += Math.min(count1, count2);
    }
  }

  const total = s1.length - 1 + (s2.length - 1);
  return (2.0 * intersection) / total;
}

export interface DuplicateMatchResult {
  isDuplicate: boolean;
  canonicalId?: string;
  matchedTenderId?: string;
  similarity: number;
  /** How the match was made; only a 'reference' match may change the stored deadline (docs/16 A4). */
  tier?: 'reference' | 'document_hash' | 'lexical' | 'semantic';
}

export { isValidReferenceNo, normalizeReferenceNo } from '../domain/referenceNo.js';
import {
  normalizeReferenceNo,
  isStrongNormalizedReference,
  extractNormalizedReferencesFromText
} from '../domain/referenceNo.js';

/** Words that never tell two tenders apart. */
const TITLE_STOP_WORDS = new Set([
  'a',
  'an',
  'and',
  'the',
  'of',
  'for',
  'to',
  'in',
  'on',
  'at',
  'by',
  'with',
  'from',
  'or',
  'its',
  'is',
  'tender',
  'tenders',
  'notice',
  'nit',
  'rfp',
  'rfq',
  'eoi',
  'ifb',
  'request',
  'proposal',
  'proposals',
  'invitation',
  'bid',
  'bids',
  'bidding',
  'procurement',
  'supply',
  'provision',
  'hiring',
  'purchase',
  'services',
  'service',
  'firm',
  'firms',
  'document',
  'documents',
  'advertisement',
  'quotation',
  'quotations',
  'corrigendum',
  'addendum',
  'extension',
  'reg',
  'regarding',
  'govt',
  'government',
  'pakistan',
  'pvt',
  'ltd'
]);

function contentTokens(title: string): Set<string> {
  return new Set(
    normalizeText(title)
      .split(' ')
      .filter(t => t && !TITLE_STOP_WORDS.has(t))
  );
}

/** A title of three words or fewer once filler words are dropped, such as Procurement of IT Equipment. */
export function isGenericTitle(title: string): boolean {
  return contentTokens(title).size <= 3;
}

/** Different lot, package, phase or part identifiers are separate contracts and must stay distinct. */
function lotsDiffer(a: string, b: string): boolean {
  const lotPattern = /\b(?:lot|package|pkg|phase|part)\s*[-:]?\s*([0-9a-z]+)\b/gi;
  const lotsA = new Set([...a.matchAll(lotPattern)].map(m => m[1].toLowerCase()));
  const lotsB = new Set([...b.matchAll(lotPattern)].map(m => m[1].toLowerCase()));
  return (
    lotsA.size > 0 && lotsB.size > 0 && ([...lotsA].some(l => !lotsB.has(l)) || [...lotsB].some(l => !lotsA.has(l)))
  );
}

/** Portals whose listings come from EPADS, which gives a re-published tender a new listing id (DED-8). */
const EPADS_PORTAL_IDS = new Set(['sppra', 'kppra']);

/**
 * A portal re-publishing its own tender (EPADS issues a new listing id, often with a corrected
 * title or a new deadline, under the same reference): same EPADS portal, same strong reference, same
 * organisation, no differing lot and a title that stays similar (Dice >= 0.8). One changed number or
 * word ("550 WP" -> "640 WP") is still the same tender; two different items under one reference
 * ("Supply of Laptops" / "Supply of Printers") are not (DED-8).
 */
export function isSamePortalRepublish(
  candidate: { title: string; organization: string; portalId?: string | null },
  existing: { title: string; organization: string; portal_id?: string | null },
  referenceNorm: string
): boolean {
  if (!candidate.portalId || !EPADS_PORTAL_IDS.has(candidate.portalId)) return false;
  if (candidate.portalId !== existing.portal_id) return false;
  if (!isStrongNormalizedReference(referenceNorm) || lotsDiffer(candidate.title, existing.title)) return false;
  if (effectiveOrgSimilarity(candidate.organization, existing.organization) < 0.8) return false;
  if (calculateStringSimilarity(candidate.title, existing.title) < 0.8) return false;
  if (!titlesAreDistinguishable(candidate.title, existing.title)) return true;
  // Swapped words are a re-publication only when they are numbers or codes ("550" -> "640"), not names.
  const ta = contentTokens(candidate.title);
  const tb = contentTokens(existing.title);
  return [...ta, ...tb].filter(t => !(ta.has(t) && tb.has(t))).every(t => /\d/.test(t));
}

/**
 * Re-published EPADS listings with a newly issued `EPADS-K-...` / `EPADS-S-...` reference number:
 * same EPADS portal, exact closing timestamp (within 1 minute), same organisation (>= 0.85),
 * very high title similarity (>= 0.92), and no differing Lot/Package.
 */
export function isSamePortalEpadsExactDuplicate(
  candidate: { title: string; organization: string; closingDate?: string | null; portalId?: string | null },
  existing: { title: string; organization: string; closing_date?: string | null; portal_id?: string | null }
): boolean {
  if (!candidate.portalId || !EPADS_PORTAL_IDS.has(candidate.portalId)) return false;
  if (candidate.portalId !== existing.portal_id) return false;
  if (!candidate.closingDate || !existing.closing_date) return false;
  const ma = new Date(candidate.closingDate).getTime();
  const mb = new Date(existing.closing_date).getTime();
  if (Number.isNaN(ma) || Number.isNaN(mb) || Math.abs(ma - mb) > 60_000) return false;
  if (lotsDiffer(candidate.title, existing.title)) return false;
  if (effectiveOrgSimilarity(candidate.organization, existing.organization) < 0.85) return false;
  if (calculateStringSimilarity(candidate.title, existing.title) < 0.92) return false;
  if (!titlesAreDistinguishable(candidate.title, existing.title)) return true;
  // Allow a single minor spelling variant (e.g. "Khawaja" <-> "Khwaja") in an otherwise identical
  // EPADS re-publish while rejecting distinct item/location swaps ("Laptops" <-> "Printers").
  const ta = contentTokens(candidate.title);
  const tb = contentTokens(existing.title);
  const onlyA = [...ta].filter(t => !tb.has(t));
  const onlyB = [...tb].filter(t => !ta.has(t));
  return (
    onlyA.length === 1 &&
    onlyB.length === 1 &&
    onlyA[0].length >= 5 &&
    onlyB[0].length >= 5 &&
    !/\d/.test(onlyA[0]) &&
    !/\d/.test(onlyB[0]) &&
    calculateStringSimilarity(onlyA[0], onlyB[0]) >= 0.7
  );
}

/**
 * True when two titles follow the same wording but each swaps in its own one or two content words
 * ("Supply of Laptops" / "Supply of Printers", "... Lahore Office" / "... Multan Office"): such
 * titles are different tenders however similar they score, lexically (0.86-0.93) or with the fast
 * vectors (0.93). A title whose words are all contained in the other ("Supply of Laptops" vs
 * "Supply of Laptops for PSDF") is not distinguished, nor is a full rewording, where each title has
 * three or more words of its own and only the semantic tier can judge (docs/16 A3).
 */
export function titlesAreDistinguishable(a: string, b: string): boolean {
  if (lotsDiffer(a, b)) return true;

  const ta = contentTokens(a);
  const tb = contentTokens(b);
  const onlyA = [...ta].filter(t => !tb.has(t)).length;
  const onlyB = [...tb].filter(t => !ta.has(t)).length;
  return onlyA > 0 && onlyB > 0 && Math.max(onlyA, onlyB) <= 2;
}

/**
 * Pakistani agencies whose acronym and full name appear on different portals. Acronyms match as
 * whole words; phrases match as normalised substrings.
 */
const AGENCY_ALIAS_GROUPS: ReadonlyArray<ReadonlyArray<string>> = [
  ['stevta', 'sindh technical education', 'sindh tevta'],
  ['sef', 'sindh education foundation'],
  ['kpitb', 'kp information technology board', 'khyber pakhtunkhwa information technology board'],
  ['kptevta', 'kp tevta', 'kp technical education', 'khyber pakhtunkhwa technical education'],
  ['psdf', 'punjab skills development fund'],
  ['psda', 'punjab skills development authority'],
  ['peef', 'punjab educational endowment fund'],
  ['pseb', 'pakistan software export board', 'techdestination'],
  ['fde', 'federal directorate of education'],
  ['mofept', 'ministry of federal education', 'federal education and professional training'],
  ['ndma', 'national disaster management authority'],
  ['ignite', 'national technology fund']
];

function agencyGroupIndex(org: string): Set<number> {
  const text = ` ${normalizeText(org)} `;
  const hits = new Set<number>();
  AGENCY_ALIAS_GROUPS.forEach((group, idx) => {
    if (group.some(alias => text.includes(` ${alias} `) || (alias.includes(' ') && text.includes(alias))))
      hits.add(idx);
  });
  return hits;
}

/** True when both organisations name the same known agency (by acronym or full name). */
export function areOrganizationsEquivalent(a: string, b: string): boolean {
  const ga = agencyGroupIndex(a);
  if (ga.size === 0) return false;
  for (const idx of agencyGroupIndex(b)) if (ga.has(idx)) return true;
  return false;
}

/** Organisation similarity that also recognises known acronym/full-name pairs. */
function effectiveOrgSimilarity(a: string, b: string): number {
  return Math.max(calculateStringSimilarity(a, b), areOrganizationsEquivalent(a, b) ? 0.85 : 0);
}

function closingWithin(a?: string | null, b?: string | null, days: number = 1.5): boolean {
  if (!a || !b) return false;
  const ma = new Date(a).getTime();
  const mb = new Date(b).getTime();
  return !isNaN(ma) && !isNaN(mb) && Math.abs(ma - mb) <= days * 86400000;
}

/**
 * Checks if a tender matches an existing opportunity from ANOTHER source. Within one portal a
 * tender's identity is its id (portal + reference + title + link), checked by the caller before
 * this function, so similarity is never used to merge two rows of the same portal (docs/16 A3).
 *
 * 1. Reference number: same normalised reference, plus one corroborating signal (organisation or
 *    title similarity >= 0.5). A strong reference also merges on a close deadline alone, but not when
 *    organisation, title and deadline all disagree; a weak reference never merges on the deadline
 *    alone, so a shared pseudo-reference never merges by itself (docs/15 F3, D-3b).
 * 2. Lexical: title Dice similarity >= 0.85, deadlines within 1.5 days (or both undated and recent),
 *    and the titles are not distinguishable.
 * 3. Semantic: title similarity >= 0.88 with related organisations, same date rule, not distinguishable.
 */
function parseDossierSha256s(cachedDossiersJson?: string | null): string[] {
  if (!cachedDossiersJson || cachedDossiersJson === '[]') return [];
  try {
    const arr = JSON.parse(cachedDossiersJson);
    if (!Array.isArray(arr)) return [];
    return arr.map((d: { sha256?: unknown } | null) => (typeof d?.sha256 === 'string' ? d.sha256 : '')).filter(Boolean);
  } catch {
    return [];
  }
}

export function findCanonicalMatch(candidate: {
  referenceNo?: string | null;
  title: string;
  organization: string;
  closingDate?: string | null;
  embedding?: Buffer | Uint8Array | null;
  portalId?: string | null;
  includeAwaitingScope?: boolean;
  excludeTenderId?: string | null;
  description?: string | null;
  extractedText?: string | null;
  documentHashes?: string[];
}): DuplicateMatchResult {
  const portalId = candidate.portalId ?? null;
  const excludeId = candidate.excludeTenderId ?? null;

  // Tier 1: reference number, corroborated (primary referenceNo + strong agency refs in text)
  const norm = normalizeReferenceNo(candidate.referenceNo);
  const candidateRefs = new Set<string>();
  if (norm) candidateRefs.add(norm);
  for (const r of extractNormalizedReferencesFromText(candidate.description)) candidateRefs.add(r);
  for (const r of extractNormalizedReferencesFromText(candidate.extractedText)) candidateRefs.add(r);

  for (const refNorm of candidateRefs) {
    const strongReference = isStrongNormalizedReference(refNorm);
    for (const existing of findTendersByReferenceNorm(refNorm)) {
      if (excludeId && existing.id === excludeId) continue;
      if (
        !isSamePortalRepublish({ ...candidate, portalId }, existing, refNorm) &&
        titlesAreDistinguishable(candidate.title, existing.title)
      )
        continue;
      const orgSim = effectiveOrgSimilarity(candidate.organization, existing.organization);
      const titleSim = calculateStringSimilarity(candidate.title, existing.title);
      const deadlineClose = closingWithin(candidate.closingDate, existing.closing_date);
      // A strong reference alone is not enough, on the same portal or another, when the organisation,
      // the title and the deadline all disagree: that is two unrelated tenders sharing a number (D3-1,
      // D-3b). A genuine same-portal re-publish with a new title is already let through above
      // (`isSamePortalRepublish`) and by organisation similarity. A weak reference needs the
      // organisation or the title to agree as well; a close deadline alone is not enough.
      const unrelated = orgSim < 0.45 && titleSim < 0.45 && !deadlineClose;
      const corroborated = (strongReference && !unrelated) || orgSim >= 0.5 || titleSim >= 0.5;
      if (corroborated) {
        return {
          isDuplicate: true,
          canonicalId: existing.canonical_id,
          matchedTenderId: existing.id,
          similarity: 1.0,
          tier: 'reference'
        };
      }
    }
  }

  // Tier 1b: Same-portal EPADS re-published listing with a newly issued reference number
  // (exact closing timestamp within 1 minute, same org, >= 0.92 title similarity, no differing lot).
  if (portalId && EPADS_PORTAL_IDS.has(portalId) && candidate.closingDate) {
    for (const existing of findSamePortalExactClosingCandidates(portalId, candidate.closingDate, {
      includeAwaitingScope: candidate.includeAwaitingScope
    })) {
      if (excludeId && existing.id === excludeId) continue;
      if (isSamePortalEpadsExactDuplicate({ ...candidate, portalId }, existing)) {
        return {
          isDuplicate: true,
          canonicalId: existing.canonical_id,
          matchedTenderId: existing.id,
          similarity: calculateStringSimilarity(candidate.title, existing.title),
          tier: 'lexical'
        };
      }
    }
  }

  // Tiers 1.5 - 3: candidates from other portals with a nearby deadline, undated-recent, or undated-vs-dated
  const candidates = findDedupCandidates(candidate.closingDate, portalId, {
    includeAwaitingScope: candidate.includeAwaitingScope
  });
  const candidateDocHashes = new Set((candidate.documentHashes || []).filter(Boolean));
  let bestMatch: DuplicateMatchResult = { isDuplicate: false, similarity: 0 };

  for (const existing of candidates) {
    if (excludeId && existing.id === excludeId) continue;
    if (titlesAreDistinguishable(candidate.title, existing.title)) continue;

    // Cross-match strong agency references appearing in the existing tender's description (e.g., PPRA summary)
    if (candidateRefs.size > 0 && existing.description) {
      const existingTextRefs = extractNormalizedReferencesFromText(existing.description);
      if (existingTextRefs.some(r => candidateRefs.has(r))) {
        return {
          isDuplicate: true,
          canonicalId: existing.canonical_id,
          matchedTenderId: existing.id,
          similarity: 1.0,
          tier: 'reference'
        };
      }
    }

    const lexicalSim = calculateStringSimilarity(candidate.title, existing.title);
    const orgSim = effectiveOrgSimilarity(candidate.organization, existing.organization);
    const orgEquivalent = areOrganizationsEquivalent(candidate.organization, existing.organization);
    // A short, generic title (Procurement of IT Equipment) names no particular tender, so two of them from
    // different organisations on different portals are not one tender; only a shared reference or the same
    // document file (checked above) may join them (DED-9, B-2).
    if (isGenericTitle(candidate.title) && isGenericTitle(existing.title) && orgSim < 0.5 && !orgEquivalent) continue;

    // Tier 1.5: Exact document SHA-256 hash match with corroborating deadline/org/title signal
    if (candidateDocHashes.size > 0) {
      const existingHashes = parseDossierSha256s(existing.cached_dossiers);
      const sharesHash = existingHashes.some(h => candidateDocHashes.has(h));
      if (
        sharesHash &&
        (closingWithin(candidate.closingDate, existing.closing_date) || orgSim >= 0.4 || lexicalSim >= 0.4)
      ) {
        return {
          isDuplicate: true,
          canonicalId: existing.canonical_id,
          matchedTenderId: existing.id,
          similarity: 1.0,
          tier: 'document_hash'
        };
      }
    }

    const mixedDateStatus = Boolean(candidate.closingDate) !== Boolean(existing.closing_date);

    if (mixedDateStatus) {
      const meetsMixedDateThreshold =
        (lexicalSim >= 0.9 && orgSim >= 0.5) || (orgEquivalent && lexicalSim >= 0.82) || lexicalSim >= 0.94;
      if (meetsMixedDateThreshold && lexicalSim > bestMatch.similarity) {
        bestMatch = {
          isDuplicate: true,
          canonicalId: existing.canonical_id,
          matchedTenderId: existing.id,
          similarity: lexicalSim,
          tier: 'lexical'
        };
      }
      continue;
    }

    if (lexicalSim >= 0.85 && lexicalSim > bestMatch.similarity) {
      bestMatch = {
        isDuplicate: true,
        canonicalId: existing.canonical_id,
        matchedTenderId: existing.id,
        similarity: lexicalSim,
        tier: 'lexical'
      };
      continue;
    }

    if (orgSim >= 0.5) {
      const semanticSim = computeTextSemanticSimilarity(
        candidate.title,
        existing.title,
        candidate.embedding,
        existing.embedding
      );
      if (semanticSim >= 0.88 && semanticSim > bestMatch.similarity) {
        bestMatch = {
          isDuplicate: true,
          canonicalId: existing.canonical_id,
          matchedTenderId: existing.id,
          similarity: semanticSim,
          tier: 'semantic'
        };
      }
    }
  }

  return bestMatch;
}
