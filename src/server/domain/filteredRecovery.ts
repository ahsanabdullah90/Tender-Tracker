import type {
  FilteredRecoveryCandidate,
  FilteredRecoverySuggestion,
  FilteredTender
} from '../../shared/filteredTypes.js';
import type { DomainTrack } from '../../shared/types.js';
import { containsKeyword } from './keywordMatch.js';

const STOP_WORDS = new Set([
  'tender',
  'notice',
  'invitation',
  'bids',
  'bid',
  'sealed',
  'procurement',
  'purchase',
  'supply',
  'services',
  'service',
  'work',
  'works',
  'project',
  'projects',
  'pakistan',
  'government',
  'govt',
  'ministry',
  'department',
  'directorate',
  'authority',
  'office',
  'district',
  'province',
  'provincial',
  'federal',
  'national',
  'public',
  'sector',
  'limited',
  'ltd',
  'pvt',
  'company',
  'firm',
  'firms',
  'consulting',
  'consultancy',
  'contractor',
  'contractors',
  'general',
  'various',
  'different',
  'annual',
  'year',
  'years',
  'financial',
  'phase',
  'package',
  'lot',
  'under',
  'for',
  'the',
  'and',
  'with',
  'from',
  'into',
  'through',
  'including',
  'related',
  'based',
  'new',
  'old',
  'all',
  'dated',
  'ref',
  'corrigendum',
  'addendum',
  'eoi',
  'rfp',
  'rfq',
  'nit',
  'prequalification',
  'quotation',
  'quotations',
  'hiring',
  'selection',
  'engagement',
  'provision',
  'establishment',
  'implementation',
  'development',
  'management',
  'support',
  'system',
  'systems',
  'program',
  'programme',
  'scheme',
  'center',
  'centre',
  'institute',
  'unit',
  'cell',
  'wing',
  'board',
  'commission',
  'foundation',
  'trust',
  'council',
  'punjab',
  'sindh',
  'balochistan',
  'khyber',
  'pakhtunkhwa',
  'islamabad',
  'lahore',
  'karachi',
  'peshawar',
  'quetta'
]);

const SHORT_ACRONYMS = new Set(['lms', 'gis', 'mis', 'erp', 'ict', 'ppp', 'pv', 'ev', 'ai', 'ml']);

function tokenizeDomainWords(text: string): string[] {
  const matches = text.toLowerCase().match(/[a-z0-9][a-z0-9-]{1,}/g) ?? [];
  return matches.filter(word => {
    if (/^\d{4}$/.test(word) || /^\d+$/.test(word)) return false;
    if (STOP_WORDS.has(word)) return false;
    return word.length >= 4 || SHORT_ACRONYMS.has(word);
  });
}

function detectBlockedIgnoreWord(
  listing: Pick<FilteredTender, 'title' | 'description' | 'reason' | 'reason_detail' | 'had_wanted_word'>,
  activeTracks: DomainTrack[],
  commonIgnoreWords: string[]
): string | null {
  if (listing.reason !== 'ignore_word' && listing.had_wanted_word !== 1) return null;

  const quoted = listing.reason_detail?.match(/["']([^"']{2,60})["']/);
  if (quoted?.[1]) return quoted[1].trim();

  const text = `${listing.title} ${listing.description ?? ''}`;
  for (const word of commonIgnoreWords) {
    if (word && containsKeyword(text, word)) return word;
  }
  for (const track of activeTracks) {
    if (track.is_active === 0) continue;
    for (const word of track.negative_keywords) {
      if (word && containsKeyword(text, word)) return word;
    }
  }
  return null;
}

function pickBestTrack(
  listing: Pick<FilteredTender, 'title' | 'description' | 'reason' | 'fit_sector'>,
  activeTracks: DomainTrack[]
): DomainTrack | null {
  const enabled = activeTracks.filter(t => t.is_active !== 0);
  const pool = enabled.length > 0 ? enabled : activeTracks;
  if (pool.length === 0) return null;

  const listingText = `${listing.title} ${listing.description ?? ''}`;
  const listingTokens = new Set(tokenizeDomainWords(listingText));
  const sectorTokens = new Set(tokenizeDomainWords(listing.fit_sector ?? ''));

  let bestTrack = pool[0];
  let bestScore = -1;

  for (const track of pool) {
    let score = 0;
    const trackNameTokens = tokenizeDomainWords(track.name);
    for (const tok of trackNameTokens) {
      if (sectorTokens.has(tok)) score += 3;
      if (listingTokens.has(tok)) score += 1;
    }
    let matchedPositive = false;
    for (const kw of track.positive_keywords) {
      if (kw && containsKeyword(listingText, kw)) {
        matchedPositive = true;
        score += 2;
      } else {
        for (const tok of tokenizeDomainWords(kw)) {
          if (listingTokens.has(tok)) score += 1;
        }
      }
    }
    if (listing.reason === 'ignore_word' && matchedPositive) score += 5;

    if (score > bestScore) {
      bestScore = score;
      bestTrack = track;
    }
  }

  return bestTrack;
}

function extractCandidates(
  listing: Pick<FilteredTender, 'title' | 'description'>,
  activeTracks: DomainTrack[],
  blockedIgnoreWord: string | null,
  kind: FilteredRecoveryCandidate['kind']
): FilteredRecoveryCandidate[] {
  const positiveWords = activeTracks
    .filter(t => t.is_active !== 0)
    .flatMap(t => t.positive_keywords)
    .filter(Boolean);

  const titleTokens = tokenizeDomainWords(listing.title);
  const rawPhrases: string[] = [];

  for (let i = 0; i < titleTokens.length - 1; i += 1) {
    if (titleTokens[i] !== titleTokens[i + 1]) {
      rawPhrases.push(`${titleTokens[i]} ${titleTokens[i + 1]}`);
    }
  }
  for (const tok of titleTokens) {
    rawPhrases.push(tok);
  }

  if (rawPhrases.length < 2 && listing.description) {
    const descTokens = tokenizeDomainWords(listing.description.slice(0, 240));
    for (const tok of descTokens) {
      rawPhrases.push(tok);
    }
  }

  const seen = new Set<string>();
  const blockedLower = blockedIgnoreWord?.toLowerCase() ?? null;
  const out: FilteredRecoveryCandidate[] = [];

  for (const phrase of rawPhrases) {
    const normalized = phrase.trim().toLowerCase();
    if (!normalized || seen.has(normalized)) continue;
    if (blockedLower && normalized === blockedLower) continue;
    if (positiveWords.some(pw => containsKeyword(normalized, pw) && pw.toLowerCase() === normalized)) continue;
    seen.add(normalized);
    out.push({ phrase: normalized, kind });
    if (out.length >= 6) break;
  }

  return out;
}

/** Suggests missing keyword phrases (or identifies a blocking ignore word) when bringing back a filtered listing. */
export function suggestRecoveryForFilteredListing(
  listing: Pick<
    FilteredTender,
    'id' | 'title' | 'organization' | 'description' | 'reason' | 'reason_detail' | 'had_wanted_word' | 'fit_sector'
  >,
  activeTracks: DomainTrack[],
  commonIgnoreWords: string[]
): FilteredRecoverySuggestion {
  if (listing.reason === 'repair_maintenance' || listing.reason === 'under_value') {
    const ruleName = listing.reason === 'repair_maintenance' ? 'repair & maintenance (M&R)' : 'PKR 25M minimum value';
    return {
      tenderId: listing.id,
      tenderTitle: listing.title,
      reason: listing.reason,
      blockedIgnoreWord: null,
      suggestedTrackId: null,
      suggestedTrackName: null,
      candidates: [],
      note: `Excluded by the ${ruleName} rule rather than keywords, so no keyword change is needed.`
    };
  }

  const blockedIgnoreWord = detectBlockedIgnoreWord(listing, activeTracks, commonIgnoreWords);
  const actionKind: FilteredRecoveryCandidate['kind'] = blockedIgnoreWord ? 'always_keep' : 'positive';
  const bestTrack = pickBestTrack(listing, activeTracks);
  const candidates = extractCandidates(listing, activeTracks, blockedIgnoreWord, actionKind);

  let note: string;
  if (blockedIgnoreWord) {
    note = `Stopped by ignore word "${blockedIgnoreWord}". Add a phrase to Always keep in a keyword group so similar tenders aren't filtered out.`;
  } else if (candidates.length > 0) {
    note = 'No keyword matched this title. Add a phrase below to a keyword group to catch similar tenders next time.';
  } else {
    note = 'Brought back to the Inbox. Review your keyword groups if you want to catch similar tenders automatically.';
  }

  return {
    tenderId: listing.id,
    tenderTitle: listing.title,
    reason: listing.reason,
    blockedIgnoreWord,
    suggestedTrackId: bestTrack?.id ?? null,
    suggestedTrackName: bestTrack?.name ?? null,
    candidates,
    note
  };
}
