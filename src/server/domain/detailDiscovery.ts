export {
  isEpmsDetailDiscoveryUrl,
  isFdeDetailDiscoveryUrl,
  isBppraDetailDiscoveryUrl,
  isBrightspyreDetailDiscoveryUrl,
  isTenderServicesDetailDiscoveryUrl,
  isUndpDetailDiscoveryUrl,
  isWorldBankDetailDiscoveryUrl,
  isUngmDetailDiscoveryUrl,
  isSppraDetailDiscoveryUrl,
  isGbppraDetailDiscoveryUrl,
  isKpTevtaDetailDiscoveryUrl,
  isDetailPageDiscoveryUrl
} from '../../shared/detailDiscovery.js';

export interface CandidateLink {
  text: string;
  url: string;
}

/**
 * Extracts all [Label](URL) markdown links from compacted HTML text.
 */
export function extractMarkdownLinks(text: string): CandidateLink[] {
  if (!text) return [];
  const links: CandidateLink[] = [];
  const rx = /\[([^\]]*)\]\((https?:\/\/[^\s\)]+)\)/g;
  let match: RegExpExecArray | null;
  while ((match = rx.exec(text)) !== null) {
    const linkText = match[1].replace(/\s+/g, ' ').trim();
    const url = match[2].trim();
    if (url) {
      links.push({ text: linkText, url });
    }
  }
  return links;
}

/**
 * Tokenizes text into a set of normalized alphanumeric words (length >= 3, excluding purely numeric tokens).
 */
export function tokenizeWords(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .map(w => w.trim())
    .filter(w => w.length >= 3 && !/^\d+$/.test(w));
  return new Set(words);
}

/**
 * Anti-Hallucination URL Resolver (Sentinel Feature E).
 * Matches LLM-extracted titles back against real links from the scraped page
 * using substring containment and word-overlap scoring (threshold >= 0.3)
 * to replace hallucinated or generic URLs with verified links.
 */
export function resolveAntiHallucinatedUrl(
  title: string,
  proposedUrl: string,
  candidateLinks: CandidateLink[],
  threshold = 0.3
): string {
  if (!candidateLinks || candidateLinks.length === 0) {
    return proposedUrl;
  }

  const cleanProposed = (proposedUrl || '').trim();
  const normProposed = cleanProposed.replace(/\/+$/, '').toLowerCase();

  // If proposedUrl matches a candidate link, check if it's already a specific link (not a root/index)
  const isGeneric =
    !cleanProposed ||
    normProposed === '' ||
    /^(https?:\/\/[^\/]+(\/(?:index\.[a-z]+|default\.[a-z]+)?)?)$/i.test(normProposed);

  const directMatch = candidateLinks.find(c => c.url.replace(/\/+$/, '').toLowerCase() === normProposed);
  if (directMatch && !isGeneric) {
    return proposedUrl;
  }

  const titleWords = tokenizeWords(title);
  if (titleWords.size === 0) {
    return directMatch ? directMatch.url : proposedUrl;
  }

  const cleanTitle = title.toLowerCase().trim();
  let bestScore = 0;
  let bestCandidate: CandidateLink | null = null;

  for (const candidate of candidateLinks) {
    const candidateText = candidate.text.toLowerCase().trim();
    if (!candidateText && !candidate.url) continue;

    let isBareRoot = false;
    try {
      const parsed = new URL(candidate.url);
      isBareRoot = parsed.pathname === '/' && parsed.search === '';
    } catch {
      /* invalid URL is not a bare root */
    }
    if (isBareRoot && candidateText.length < 8) continue;

    let score = 0;
    // Substring containment check on link text
    if (candidateText.length >= 6 && (cleanTitle.includes(candidateText) || candidateText.includes(cleanTitle))) {
      score = 0.85 + Math.min(candidateText.length / 1000, 0.1);
    } else {
      // Word overlap between title and link text + url path tokens
      const linkWords = tokenizeWords(candidate.text);
      try {
        const urlObj = new URL(candidate.url);
        const pathTokens = tokenizeWords(urlObj.pathname.replace(/[-_./]/g, ' '));
        for (const token of pathTokens) {
          linkWords.add(token);
        }
      } catch {
        // ignore
      }

      if (linkWords.size > 0) {
        let intersection = 0;
        for (const w of titleWords) {
          if (linkWords.has(w)) {
            intersection++;
          }
        }
        const minSize = Math.min(titleWords.size, linkWords.size);
        const overlap = minSize > 0 ? intersection / minSize : 0;
        const jaccard =
          titleWords.size + linkWords.size - intersection > 0
            ? intersection / (titleWords.size + linkWords.size - intersection)
            : 0;
        score = minSize >= 2 ? Math.max(overlap, jaccard) : Math.max(jaccard, Math.min(0.6, overlap * 0.6));
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestCandidate = candidate;
    }
  }

  if (bestCandidate && bestScore >= threshold) {
    return bestCandidate.url;
  }

  return directMatch ? directMatch.url : proposedUrl;
}
