/**
 * Procurement reference numbers: validation and normalisation. Pure functions with no imports,
 * shared by the scraper, the deduplicator and the database layer (docs/15 F3, docs/16 C1).
 */

const GENERIC_WORDS = new Set([
  'tender',
  'notice',
  'procurement',
  'tenders',
  'quotation',
  'corrigendum',
  'advertisement',
  'bidding'
]);

/**
 * Letter prefixes that look like a reference ("Jun-2026", "FY-2026-27", "Lot-12", "COVID-19",
 * "uploads/2026/05/…") but are dates, programme names or path fragments.
 */
const NON_REFERENCE_PREFIXES = new Set([
  'jan',
  'january',
  'feb',
  'february',
  'mar',
  'march',
  'apr',
  'april',
  'may',
  'jun',
  'june',
  'jul',
  'july',
  'aug',
  'august',
  'sep',
  'sept',
  'september',
  'oct',
  'october',
  'nov',
  'november',
  'dec',
  'december',
  'fy',
  'cfy',
  'lot',
  'lots',
  'covid',
  'page',
  'pages',
  'uploads',
  'upload',
  'wp',
  'content',
  'phase',
  'section',
  'sr',
  'no',
  'item',
  'items',
  'schedule',
  'annex',
  'annexure',
  'vol',
  'volume',
  'part',
  'year',
  'session'
]);

/**
 * True when a string has the structure of a genuine procurement reference: 4-40 characters, at
 * least one digit, not a generic word, not a date, not a month/FY/lot/path fragment, and not a
 * bare document-type word with a short serial ("RFP-01").
 */
export function isValidReferenceNo(ref?: string | null): boolean {
  if (!ref) return false;
  const trimmed = ref.trim();
  if (trimmed.length < 4 || trimmed.length > 40) return false;

  const lower = trimmed.toLowerCase();
  if (GENERIC_WORDS.has(lower)) return false;
  if (!/\d/.test(trimmed)) return false;

  // Dates in any spelling are not references ("15-06-2026", "2026-06-15", "06/2026").
  if (/^\d{1,4}[-/.]\d{1,4}(?:[-/.]\d{2,4})?$/.test(trimmed)) return false;
  const prefix = (lower.match(/^[a-z]+(?=[\s:/-]|$)/) || [''])[0];
  if (prefix && NON_REFERENCE_PREFIXES.has(prefix)) return false;
  // A bare document-type word with a short serial is not unique across portals.
  if (/^(?:rfp|rfq|nit|eoi|ifb|tender|bid|ref)[-/\s]?\d{1,3}$/.test(lower)) return false;
  // File names and URL paths ("uploads/2026/05/file", "data/procurement/notice", "notice.pdf").
  if (/\.(?:pdf|docx?|xlsx?|jpe?g|png)$/i.test(trimmed)) return false;
  if (
    /^(?:data|uploads?|wp-content|assets|files|public|documents|images|static|media|download|tenders?)\//i.test(trimmed)
  )
    return false;
  if (/\/(?:uploads?|wp-content|assets|static|media)\//i.test(trimmed)) return false;
  if ((trimmed.match(/\//g) || []).length >= 2 && /[a-z]{4,}$/.test(trimmed)) return false;

  return true;
}

/** One normalisation for stored and scanned references: lower case, letters and digits only. */
export function normalizeReferenceNo(ref?: string | null): string | null {
  if (!isValidReferenceNo(ref)) return null;
  const norm = ref!.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  return norm.length >= 4 ? norm : null;
}

/**
 * True when a normalised reference is specific enough to identify a tender across portals on its
 * own (at least 8 alphanumeric chars, >= 2 digits, >= 2 letters).
 */
export function isStrongNormalizedReference(norm: string): boolean {
  if (isGenericOrCitationReference(norm)) return false;
  return norm.length >= 8 && (norm.match(/\d/g) || []).length >= 2 && (norm.match(/\p{L}/gu) || []).length >= 2;
}

/** Words that name a kind of document, not an agency ("Tender Notice 2026", "Tender No. 5/2026"). */
const GENERIC_REFERENCE_WORDS =
  /^(?:tender|tenders|notice|nit|rfp|rfq|rfi|ifb|eoi|bid|bids|bidding|invitation|quotation|enquiry|inquiry|reference|ref|number|no|sr|serial|advertisement|ad|for|of|and|the|supply|work|works|procurement|purchase|e|epads|epadspunjab)+\d{0,6}$/;

/** A rule, act or system cited in the text ("SPP Rules-2010", "PPRA Rules-2004", "KPPRA-2014", "E-PADS/2026"). */
const CITATION_REFERENCE =
  /^(?:[a-z]*(?:rules?|act|ordinance|regulations?|policy|guidelines?|manual)[a-z]*\d{4}|(?:e?pads|[a-z]?ppra|kppra|sppra|bppra|ppr|spp|ppra)\d{4})$/;

/**
 * True for a reference that names no agency: only document-type words plus a number or year, or a
 * citation of a procurement rule or system. Such text appears on unrelated tenders, so it never
 * identifies a tender on its own (D3-1).
 */
export function isGenericOrCitationReference(norm: string): boolean {
  if (GENERIC_REFERENCE_WORDS.test(norm) || CITATION_REFERENCE.test(norm)) return true;

  // Peel the document-type words off the front ("nitno", "tendernoticeno", "tn"), and the "of" in "03 of 2026".
  let rest = norm;
  for (let peeled = true; peeled;) {
    peeled = false;
    const m = rest.match(LEADING_GENERIC_WORD);
    if (m && m[0].length < rest.length) {
      rest = rest.slice(m[0].length);
      peeled = true;
    }
  }
  rest = rest.replace(/(?<=\d)of(?=\d)/g, '');
  // Only a number is left ("012026", "2026001", "01202627"): it names no agency.
  if (!/\p{L}/u.test(rest)) return true;
  // A letter or two ("a" in "A-01/2026-27") is not an agency either.
  if ((rest.match(/\p{L}/gu) || []).length < 3) return true;
  // An agency code with no serial of its own, only the year or a fiscal year ("SO(G)/E&SED/2026",
  // "ESED/2026-27"), is shared by every tender of that agency in the year. "2026-77" is a serial, not a fiscal year.
  const year = rest.match(/(20\d{2})(\d{2}|20\d{2})?$/);
  if (year) {
    const next = year[2] ? Number(year[2].slice(-2)) : null;
    const fiscalOrBare = next === null || next === (Number(year[1]) + 1) % 100;
    if (fiscalOrBare && !/\d/.test(rest.slice(0, rest.length - year[0].length))) return true;
  }
  return false;
}

const GENERIC_LEADING_WORDS =
  'tenders?|notice|nit|rfp|rfq|rfi|ifb|eoi|bids?|bidding|invitation|quotation|enquiry|inquiry|reference|ref|number|no|sr|serial|advertisement|tn|for|and|the|supply|works?|procurement|purchase';
// Peeled only when a digit, the end or another such word follows, so an agency code that starts with one
// ("NITB/2026/045") keeps its letters.
const LEADING_GENERIC_WORD = new RegExp(`^(?:${GENERIC_LEADING_WORDS})(?=\\d|$|(?:${GENERIC_LEADING_WORDS}))`);

/**
 * Extracts strong normalised procurement reference numbers from free text (e.g. a PPRA
 * description or extracted PDF text containing "Tender No. A(01)/PSEB/2026-37").
 */
export function extractNormalizedReferencesFromText(text?: string | null): string[] {
  if (!text) return [];
  const sanitized = text.replace(/https?:\/\/\S+/gi, ' ');
  const candidates = new Set<string>();
  const patterns = [
    /\b[A-Za-z][A-Za-z0-9()&]{0,12}(?:[-/][A-Za-z0-9()&]{1,16}){1,4}\b/g,
    /\b[A-Za-z]{2,8}[-/]?\d{5,}\b/g
  ];
  for (const pattern of patterns) {
    for (const match of sanitized.matchAll(pattern)) {
      const norm = normalizeReferenceNo(match[0]);
      if (norm && isStrongNormalizedReference(norm)) {
        candidates.add(norm);
      }
    }
  }
  return [...candidates];
}
