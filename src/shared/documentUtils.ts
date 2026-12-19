/**
 * Pure, dependency-free URL, text, and classification helpers shared across
 * shared/server/client layers without introducing import cycles.
 */

const IMAGE_URL_RE = /\.(jpe?g|png|webp)(\?|$)/i;
const CORRIGENDUM_TEXT_RE =
  /(corrigend(?:um|a)?|amendment|addend(?:um|a)|errat(?:um|a)?|date[\s_-]*extension|(?:^|[^a-z0-9])corr\.?(?:[^a-z0-9]|$)|corri\d+)/i;
const GENERIC_DOSSIER_LABEL_RE =
  /^(?:bidding document|tender document|document|notice|tender notice|tender notice image)(?:\s+\d+)?$/i;
export const MAX_DOCUMENTS_PER_TENDER = 10;

/**
 * True for the "Tender Notice" link older Sindh/KP scans built from the listing's shared template
 * document ID (a synthetic `downloadportalfilebyguid` URL named "Tender Notice"). It is not the
 * tender's own file, so it must not make a tender count as having documents.
 */
export function isSppraTemplateNoticeLink(url?: string | null): boolean {
  if (!url || !/downloadportalfilebyguid/i.test(url)) return false;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host !== 'eprocure.gov.pk' && !host.endsWith('.eprocure.gov.pk')) return false;
    return parsed.searchParams.get('name')?.trim() === 'Tender Notice';
  } catch {
    return false;
  }
}

/** True for the portal's placeholder label "Template" (or "Template 2") on a bidding document. */
export function isTemplateDossierLabel(label?: string | null): boolean {
  return /^template(?:\s+\d+)?$/i.test(label?.trim() || '');
}

/**
 * Removes, in place, the old template \"Tender Notice\" links from a file list once the list holds a file of its own.
 * Returns how many were removed.
 */
export function dropTemplateNoticeLinks(dossiers: { originalUrl?: string | null }[]): number {
  if (countRealDossiers(dossiers) === 0) return 0;
  let removed = 0;
  for (let i = dossiers.length - 1; i >= 0; i--) {
    if (isSppraTemplateNoticeLink(dossiers[i].originalUrl)) {
      dossiers.splice(i, 1);
      removed++;
    }
  }
  return removed;
}

/** Number of stored files that are the tender's own, leaving out old template "Tender Notice" links. */
export function countRealDossiers(dossiers: ReadonlyArray<{ originalUrl?: string | null }>): number {
  return dossiers.filter(d => !isSppraTemplateNoticeLink(d?.originalUrl)).length;
}

export function isCorrigendumUrlOrLabel(textOrUrl?: string | null): boolean {
  if (!textOrUrl) return false;
  const decoded = safeDecodeURIComponent(textOrUrl);
  return CORRIGENDUM_TEXT_RE.test(decoded) || /\bextension\b/i.test(decoded);
}

/**
 * Deduplicates document URLs and caps non-corrigendum items at `maxDocs` while exempting
 * corrigendum/addendum/extension URLs so amendments are never dropped on document-heavy tenders.
 */
export function capDocumentUrlsWithCorrigenda(
  urls: readonly string[],
  maxDocs: number = MAX_DOCUMENTS_PER_TENDER
): string[] {
  const unique: string[] = [];
  for (const u of urls) {
    if (u && !unique.includes(u)) unique.push(u);
  }
  const result: string[] = [];
  let nonCorrCount = 0;
  for (const u of unique) {
    if (isCorrigendumUrlOrLabel(u)) {
      result.push(u);
    } else if (result.length < maxDocs && nonCorrCount < maxDocs) {
      result.push(u);
      nonCorrCount++;
    }
  }
  return result;
}

export function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function isImageUrl(url?: string | null): boolean {
  return Boolean(url && IMAGE_URL_RE.test(url));
}

export function isDirectDocumentUrl(url?: string | null): boolean {
  return Boolean(url && (/\.(pdf|docx?|xlsx?|jpe?g|png|webp)(\?|$)/i.test(url) || /[?&]wpdmdl=\d+/i.test(url)));
}

export function isUndpSharepointDownloadUrl(url?: string | null): boolean {
  return Boolean(
    url &&
    /^https:\/\/undp\.sharepoint\.com\/sites\/Docs-Public\/_layouts\/15\/download\.aspx\?(?=.*SourceUrl=)/i.test(url)
  );
}

/** A website's home page (no path, no query), e.g. a buyer's site named in a notice: never a document. */
export function isSiteHomeUrl(url: string): boolean {
  return /^https?:\/\/[^/?#]+\/?(?:#.*)?$/i.test(url.trim());
}

export function isDownloadableCandidateUrl(url?: string | null): boolean {
  return Boolean(
    url &&
    !isSiteHomeUrl(url) &&
    (!/\.(html?|aspx?|php|jsp)(\?|$)/i.test(url) ||
      /[?&]wpdmdl=\d+/i.test(url) ||
      /\/pdf\?file=/i.test(url) ||
      isUndpSharepointDownloadUrl(url))
  );
}

export function isCorrigendumLabel(text?: string | null): boolean {
  return Boolean(text && CORRIGENDUM_TEXT_RE.test(text));
}

export function isGenericDossierLabel(label?: string | null): boolean {
  const trimmed = label?.trim() || '';
  if (!trimmed) return true;
  if (/_Doc(\s+\d+)?$/i.test(trimmed)) return true;
  return GENERIC_DOSSIER_LABEL_RE.test(trimmed);
}

export function isSafeHttpUrl(url?: string | null): url is string {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function sanitizeOriginUrl(url?: string | null, fallback?: string): string {
  if (typeof url === 'string' && url.trim()) {
    try {
      const parsed = new URL(url.trim());
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.origin;
      }
    } catch {
      /* invalid URL; try the fallback */
    }
  }
  if (typeof fallback === 'string' && fallback.trim()) {
    try {
      const fb = new URL(fallback.trim());
      if (fb.protocol === 'http:' || fb.protocol === 'https:') {
        return fb.origin;
      }
    } catch {
      /* invalid fallback URL; return the default */
    }
  }
  return '';
}

export function normalizeText(text: string): string {
  if (!text) return '';
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
