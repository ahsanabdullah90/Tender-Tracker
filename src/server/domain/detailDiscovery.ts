import { isDirectDocumentUrl } from '../../shared/documentUtils.js';

function isHttpUrl(url?: string | null): url is string {
  return Boolean(url && /^https?:\/\//i.test(url));
}

export function isEpmsDetailDiscoveryUrl(url: string, portalId?: string | null): boolean {
  if (!isHttpUrl(url) || isDirectDocumentUrl(url)) return false;
  if (/epms\.ppra\.gov\.pk\/public\/tenders\/tender-details\//i.test(url)) return true;
  return portalId === 'epms_ppra' && /\/tender-details\//i.test(url);
}

export function isFdeDetailDiscoveryUrl(url: string): boolean {
  if (!isHttpUrl(url) || isDirectDocumentUrl(url)) return false;
  return (
    /fde\.gov\.pk\/download\/[^/?#]+/i.test(url) && !/\/download-category\//i.test(url) && !/[?&]wpdmdl=\d+/i.test(url)
  );
}

export function isBppraDetailDiscoveryUrl(url: string): boolean {
  if (!isHttpUrl(url) || isDirectDocumentUrl(url)) return false;
  return /bpptwo\.vdc\.services:9446\/+Reports\/.+[?&]id=\d+/i.test(url);
}

const BRIGHTSPYRE_NON_DETAIL_SLUGS = /^(?:search|category|categories|alert|alerts|saved|applied|post|create)$/i;

export function isBrightspyreDetailDiscoveryUrl(url: string, portalId?: string | null): boolean {
  if (!isHttpUrl(url) || isDirectDocumentUrl(url)) return false;
  if (portalId !== 'brightspyre' && !/brightspyre\.com/i.test(url)) return false;
  try {
    const { pathname } = new URL(url);
    const match = pathname.match(/^\/jobs\/([a-z0-9_-]{4,})\/?$/i);
    if (!match) return false;
    return !BRIGHTSPYRE_NON_DETAIL_SLUGS.test(match[1]);
  } catch {
    return false;
  }
}

function isTenderServicesDetailDiscoveryUrl(url: string, portalId?: string | null): boolean {
  if (!isHttpUrl(url) || isDirectDocumentUrl(url)) return false;
  return (portalId === 'tender_services' || /tenderservice\.pk/i.test(url)) && /\/\d+\//i.test(url);
}

export function isUndpDetailDiscoveryUrl(url: string, portalId?: string | null): boolean {
  if (!isHttpUrl(url) || isDirectDocumentUrl(url)) return false;
  if (
    /procurement-notices\.undp\.org\/view_(?:negotiation|notice)\.cfm\?(?:.*&)?(?:nego_id|notice_id)=\d+/i.test(url)
  ) {
    return true;
  }
  return portalId === 'undp' && /\/view_(?:negotiation|notice)\.cfm/i.test(url);
}

export function isWorldBankDetailDiscoveryUrl(url: string, portalId?: string | null): boolean {
  if (!isHttpUrl(url) || isDirectDocumentUrl(url)) return false;
  if (/projects\.worldbank\.org\/.*\/procurement-detail\/OP\d+/i.test(url)) {
    return true;
  }
  return portalId === 'worldbank' && /\/procurement-detail\/[A-Z0-9]+/i.test(url);
}

export function isUngmDetailDiscoveryUrl(url: string, portalId?: string | null): boolean {
  if (!isHttpUrl(url) || isDirectDocumentUrl(url)) return false;
  if (/\/Public\/Notice\/DownloadDocument\b/i.test(url)) return false;
  if (/ungm\.org\/Public\/Notice\/\d+/i.test(url)) return true;
  return portalId === 'ungm' && /\/Public\/Notice\/\d+/i.test(url);
}

function isSppraDetailDiscoveryUrl(url: string, portalId?: string | null): boolean {
  if (!isHttpUrl(url) || isDirectDocumentUrl(url)) return false;
  return (portalId === 'sppra' || /eprocure\.gov\.pk/i.test(url)) && /[?&]pdid=\d+/i.test(url);
}

function isGbppraDetailDiscoveryUrl(url: string, portalId?: string | null): boolean {
  if (!isHttpUrl(url) || isDirectDocumentUrl(url)) return false;
  return (portalId === 'gilgit' || /gbppra\.gov\.pk/i.test(url)) && /\/procurementdetails\//i.test(url);
}

export function isKpTevtaDetailDiscoveryUrl(url: string, portalId?: string | null): boolean {
  if (!isHttpUrl(url) || isDirectDocumentUrl(url)) return false;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host !== 'kptevta.gov.pk' && host !== 'www.kptevta.gov.pk' && portalId !== 'kptevta') {
      return false;
    }
    const pathname = parsed.pathname.toLowerCase();
    if (!pathname || pathname === '/') return false;
    if (
      /^\/(?:category|tenders|procurement-section|downloads|author|page|wp-content|wp-json)(?:\/|$)/i.test(pathname)
    ) {
      return false;
    }
    return pathname.length > 1;
  } catch {
    return false;
  }
}

/**
 * Dedicated tender detail pages whose listing row omits downloadable PDF/attachment links,
 * so the background worker must inspect the detail page HTML once to discover them.
 * Generic listing URLs and unrelated sites are excluded so tests and non-document links stay untouched.
 */
export function isDetailPageDiscoveryUrl(url?: string | null, portalId?: string | null): boolean {
  if (!isHttpUrl(url) || isDirectDocumentUrl(url)) return false;
  if (isEpmsDetailDiscoveryUrl(url, portalId)) return true;
  if (isFdeDetailDiscoveryUrl(url)) return true;
  if (portalId === 'bppra' && isBppraDetailDiscoveryUrl(url)) return true;
  if (isBrightspyreDetailDiscoveryUrl(url, portalId)) return true;
  if (isTenderServicesDetailDiscoveryUrl(url, portalId)) return true;
  if (isUndpDetailDiscoveryUrl(url, portalId)) return true;
  if (isWorldBankDetailDiscoveryUrl(url, portalId)) return true;
  if (isUngmDetailDiscoveryUrl(url, portalId)) return true;
  if (isSppraDetailDiscoveryUrl(url, portalId)) return true;
  if (isGbppraDetailDiscoveryUrl(url, portalId)) return true;
  if (isKpTevtaDetailDiscoveryUrl(url, portalId)) return true;
  return false;
}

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
