/**
 * Which of a tender's files are fit to build its Summary from (docs/13 SUM-1). Portals often attach
 * files that are not the tender: a bank pay order or CDR, a treasury receipt, a bidder's NTN or CNIC,
 * an evaluation report, or another tender's document. Each file's text is checked locally, with no
 * AI: clear non-tender files are skipped, doubtful ones go last, real tender documents go first.
 *
 * `tenders.extracted_text` holds one line per file or notice (whitespace inside each is collapsed when
 * it is stored), so a line is one source.
 */

export type SourceVerdict = 'tender' | 'unsure' | 'junk';

export interface SourceCheck {
  verdict: SourceVerdict;
  /** Plain words for the operator, e.g. "pay order" or "about a different tender". */
  reason: string;
  text: string;
}

export interface SourceTenderInfo {
  title: string;
  organization?: string | null;
  reference_no?: string | null;
}

/** Non-tender papers, by what their opening (or file name) says they are. */
const PAPER_KINDS: Array<[RegExp, string]> = [
  [/\bpay[\s-]?orders?\b/i, 'pay order'],
  [/\b(?:demand|bank)\s+drafts?\b/i, 'bank draft'],
  [/\bcall\s+deposit\s+receipt\b/i, 'CDR'],
  [/\bCDR\b/, 'CDR'],
  [
    /\bdeposit\s+slip\b|\bchallan\b|\bform\W{0,3}t\.?\s?r\.?\s?5\b|\breceived\s+(?:with\s+thanks|from)\b.{0,120}\bsum\s+of\b/i,
    'receipt or challan'
  ],
  [/\b(?:tax\s+)?invoice\s*(?:no|#|number)\b|\btax\s+invoice\b/i, 'invoice'],
  [/\backnowledg(?:e)?ment\s+(?:slip|receipt|of\s+(?:receipt|submission))\b/i, 'acknowledgement'],
  [/\bnational\s+identity\s+card\b|\bNADRA\b/, 'identity card'],
  [
    /\bdate\s+of\s+print\b.{0,80}\bregistration\s+no\b|\bwithholding\s+agent\b|\bcertificate\s+of\s+incorporation\b|\bthe\s+companies\s+act,?\s+20\d\d\b/i,
    "a bidder's registration paper"
  ],
  [
    /\b(?:technical|financial|bid)\s+evaluation\s+report\b|\bcomparative\s+statement\b|\bminutes\s+of\s+(?:the\s+)?(?:bid\s+)?opening\b|\bletter\s+of\s+acceptance\b|\bpurchase\s+order\s+no\b/i,
    'an evaluation or award paper'
  ]
];

/** A file name or label that alone marks a non-tender paper. */
const LABEL_KINDS: Array<[RegExp, string]> = [
  ...PAPER_KINDS,
  [/\breceipt\b/i, 'receipt or challan'],
  [/\binvoice\b/i, 'invoice'],
  [/\backnowledg/i, 'acknowledgement'],
  [/\bcnic\b/i, 'identity card'],
  [/\bntn\b|\bfbr\b/i, "a bidder's registration paper"]
];

/** An earlier AI reading that says the file is not a tender (stored as the file's text by the OCR step). */
const NOT_A_TENDER_RE =
  /\b(?:does|do)\s+not\s+(?:contain|constitute|appear\s+to\s+be|relate\s+to)\b[^.•]{0,80}\b(?:tender|procurement|bid|text)|\bcontains?\s+only\s+(?:an?\s+)?(?:abstract\s+)?(?:graphic\s+)?(?:logo|image|signature|stamp)|\bnot\s+an?\s+(?:tender|procurement|bidding)\s+(?:document|notice)|\bno\s+tender\s+(?:details|information)\b|\bunrelated\s+to\s+(?:the|this)\s+tender\b/i;

const TENDER_SIGNALS: RegExp[] = [
  /\btender\s+(?:notice|document|no|number|enquiry)\b/i,
  /\bbidding\s+documents?\b|\bstandard\s+bidding\b/i,
  /\binvitation\s+(?:for|to)\s+(?:bids?|tenders?)\b|\bnotice\s+inviting\b|\bNIT\b/,
  /\b(?:bids?|tenders?|proposals?|quotations?)\s+(?:are|is)\s+(?:hereby\s+)?invited\b|\binvites?\s+(?:sealed\s+)?(?:bids|tenders|proposals|quotations)\b/i,
  /\brequest\s+for\s+(?:proposals?|quotations?)\b|\bRFP\b|\bRFQ\b/,
  /\bexpression\s+of\s+interest\b|\bEOI\b/,
  /\bbill\s+of\s+quantit(?:y|ies)\b|\bBOQs?\b/,
  /\bscope\s+of\s+(?:work|services|supply)\b|\bterms\s+of\s+reference\b|\bTORs?\b/,
  /\btechnical\s+specifications?\b|\bspecifications\b/i,
  /\binstructions\s+to\s+(?:bidders|tenderers)\b|\bbid\s+data\s+sheet\b/i,
  /\bbid\s+security\b|\bearnest\s+money\b|\bperformance\s+(?:security|guarantee)\b/i,
  /\b(?:closing|submission|opening)\s+(?:date|time)\b|\blast\s+date\b|\bpre[\s-]?bid\b/i,
  /\beligibility\s+criteria\b|\bqualification\s+criteria\b|\bevaluation\s+criteria\b/i
];

// Words that say nothing about which tender a file belongs to.
const STOPWORDS = new Set(
  (
    'with from that this these those their there have will shall into upon under over about other others ' +
    'various providing provision supplying supply supplies installation install installing purchase procurement ' +
    'hiring hire firm firms services service works work tender tenders bids bidding notice equivalent company ' +
    'complete including related required government govt office department district province sindh punjab ' +
    'pakistan karachi lahore islamabad project projects year years financial annual through along also'
  ).split(' ')
);

/** A paper named this close to the start is what the file is; further in, it is usually a clause. */
const OPENING_CHARS = 300;
const LEADING_CHARS = 700;
const SCAN_CHARS = 20_000;
const EMPTY_FINDING_RE = /\bnot\s+(?:stated|specified|available|mentioned)\b/gi;
const PRICE_TABLE_RE = /\b(?:rate|amount|qty|quantity|unit|total)\b/gi;

function distinctiveWords(text: string): string[] {
  const words = text.toLowerCase().match(/[a-z]{4,}/g) ?? [];
  return [...new Set(words.filter(w => !STOPWORDS.has(w)))];
}

/** Share of the title's distinctive words found in the text; null when the title is too generic to tell. */
export function titleOverlap(title: string, text: string): number | null {
  const words = distinctiveWords(title);
  if (words.length < 3) return null;
  const haystack = text.slice(0, SCAN_CHARS).toLowerCase();
  // An Urdu (or other non-Latin) document cannot be compared with an English title.
  const latin = haystack.match(/[a-z]/g)?.length ?? 0;
  const letters = haystack.match(/\p{L}/gu)?.length ?? 0;
  if (letters > 0 && latin / letters < 0.5) return null;
  return words.filter(w => haystack.includes(w)).length / words.length;
}

/** Whether the text is mostly OCR noise (scraps rather than real words). */
function isOcrNoise(body: string): boolean {
  const tokens = body.split(/\s+/).filter(Boolean);
  // Any script counts (Urdu documents are real tenders); OCR noise is mostly 1-2 character scraps.
  const wordLike = tokens.filter(t => /^\p{L}[\p{Ll}\p{Lo}\p{M}]{2,}[.,:;)]?$/u.test(t)).length;
  return tokens.length >= 20 && wordLike / tokens.length < 0.25;
}

/** Text that is mostly OCR noise or a scanner watermark. */
function isUnreadable(text: string): boolean {
  const body = text.replace(/\bCamScanner\b/gi, ' ').trim();
  if (body.length < 80) return true;
  return isOcrNoise(body);
}

/** What kind of non-tender paper a file name or label names, or null. */
export function nonTenderLabelKind(label: string | null | undefined): string | null {
  if (!label) return null;
  const spaced = label.replace(/[_\-.]+/g, ' ');
  return LABEL_KINDS.find(([re]) => re.test(spaced))?.[1] ?? null;
}

/** Whether an AI reply (or stored text) says the file it read is not a tender. */
export function saysNotATender(text: string | null | undefined): boolean {
  return Boolean(text && NOT_A_TENDER_RE.test(text.slice(0, 1500)));
}

/** Checks one file's text (and its name, when known) against the tender it is attached to. */
export function classifyTenderSource(
  text: string,
  tender: SourceTenderInfo,
  options: { label?: string | null } = {}
): SourceCheck {
  const body = text.trim();
  if (isUnreadable(body)) return { verdict: 'junk', reason: 'empty or unreadable scan', text: body };
  if (saysNotATender(body)) return { verdict: 'junk', reason: 'an earlier reading found no tender in it', text: body };

  if (body.length < 1000 && (body.match(EMPTY_FINDING_RE)?.length ?? 0) >= 3)
    return { verdict: 'junk', reason: 'no usable information', text: body };

  const scan = body.slice(0, SCAN_CHARS);
  const signals = TENDER_SIGNALS.filter(re => re.test(scan)).length;
  const kindIn = (text: string) => PAPER_KINDS.find(([re]) => re.test(text))?.[1] ?? null;
  // A paper named in the file name or opening is what the file is, unless it reads like a tender
  // throughout; one named a little further in counts only when there is no tender wording at all
  // (notices often mention a pay order or CDR as the form of bid security).
  const opening = nonTenderLabelKind(options.label) ?? kindIn(body.slice(0, OPENING_CHARS));
  if (opening && signals < 3) return { verdict: 'junk', reason: opening, text: body };
  const nearStart = opening ? null : kindIn(body.slice(0, LEADING_CHARS));
  if (nearStart && signals === 0) return { verdict: 'junk', reason: nearStart, text: body };

  const ref = tender.reference_no?.trim();
  const refFound = Boolean(ref && ref.length >= 5 && scan.toLowerCase().includes(ref.toLowerCase()));
  const overlap = refFound ? 1 : titleOverlap(tender.title, scan);
  // A bare priced schedule (BOQ, estimate) rarely repeats the title, so it is only doubtful; a full
  // bidding document that never names this tender belongs to another one.
  const priceTable = signals <= 1 && (scan.match(PRICE_TABLE_RE)?.length ?? 0) >= 4;
  if (overlap !== null && overlap < 0.15 && !priceTable)
    return { verdict: 'junk', reason: 'about a different tender', text: body };
  if (overlap !== null && overlap < 0.3)
    return { verdict: 'unsure', reason: 'may be about a different tender', text: body };
  if (signals === 0) return { verdict: 'unsure', reason: 'no tender wording found', text: body };
  return { verdict: 'tender', reason: 'tender document', text: body };
}

/**
 * Whether one file's reading may set the tender's quick brief (`bid_brief`, BID-1). The brief is
 * made once, from the first file that yields one, so a pay order, CDR, NTN or another tender's
 * papers must never be that file. Text that cannot be judged (none at all) keeps the old behaviour.
 */
export function canBriefFromSource(
  text: string | null | undefined,
  tender: SourceTenderInfo,
  label?: string | null
): boolean {
  const body = (text || '').trim();
  if (!body) return nonTenderLabelKind(label) === null;
  return classifyTenderSource(body, tender, { label }).verdict !== 'junk';
}

/**
 * True when a file is clearly not a tender document (pay order, CDR, receipt, CNIC, another
 * tender's papers, or scanner watermark/OCR noise). Unlike `classifyTenderSource`, short real
 * notices or corrigenda (< 80 chars) are kept unless they match a non-tender pattern.
 */
export function isNonTenderSource(
  text: string | null | undefined,
  tender: SourceTenderInfo,
  label?: string | null
): boolean {
  const body = (text || '').trim();
  if (!body) return nonTenderLabelKind(label) !== null;
  if (saysNotATender(body)) return true;
  if (body.length < 1000 && (body.match(EMPTY_FINDING_RE)?.length ?? 0) >= 3) return true;

  const withoutWatermark = body.replace(/\bCamScanner\b/gi, ' ').trim();
  if (!withoutWatermark || isOcrNoise(withoutWatermark)) return true;

  const scan = body.slice(0, SCAN_CHARS);
  const signals = TENDER_SIGNALS.filter(re => re.test(scan)).length;
  const kindIn = (s: string) => PAPER_KINDS.find(([re]) => re.test(s))?.[1] ?? null;
  const opening = nonTenderLabelKind(label) ?? kindIn(body.slice(0, OPENING_CHARS));
  if (opening && signals < 3) return true;
  const nearStart = opening ? null : kindIn(body.slice(0, LEADING_CHARS));
  if (nearStart && signals === 0) return true;

  if (body.length >= 80) {
    const ref = tender.reference_no?.trim();
    const refFound = Boolean(ref && ref.length >= 5 && scan.toLowerCase().includes(ref.toLowerCase()));
    const overlap = refFound ? 1 : titleOverlap(tender.title, scan);
    const priceTable = signals <= 1 && (scan.match(PRICE_TABLE_RE)?.length ?? 0) >= 4;
    if (overlap !== null && overlap < 0.15 && !priceTable) return true;
  }

  return false;
}

/** Drops non-tender lines from stored `extracted_text` before feeding Tender Chat fallback. */
export function filterNonTenderLines(storedText: string, tender: SourceTenderInfo): string {
  return (storedText || '')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0 && !isNonTenderSource(line, tender))
    .join('\n');
}

export interface SummarySourceSelection {
  /** The text to summarise: tender documents first, doubtful ones after, non-tender files left out. */
  text: string;
  kept: SourceCheck[];
  skipped: SourceCheck[];
}

/** Splits the stored text into its files, drops the non-tender ones and puts real tender documents first. */
export function selectSummarySources(storedText: string, tender: SourceTenderInfo): SummarySourceSelection {
  const checks = storedText
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => classifyTenderSource(line, tender));
  const rank: Record<SourceVerdict, number> = { tender: 0, unsure: 1, junk: 2 };
  const kept = checks.filter(c => c.verdict !== 'junk').sort((a, b) => rank[a.verdict] - rank[b.verdict]);
  return { text: kept.map(c => c.text).join('\n'), kept, skipped: checks.filter(c => c.verdict === 'junk') };
}

/** One line for the Summary saying which files were left out and why; null when none were. */
export function describeSkippedSources(skipped: SourceCheck[], nothingKept: boolean): string | null {
  if (!skipped.length) return null;
  const reasons = [...new Set(skipped.map(s => s.reason))].join('; ');
  if (nothingKept) return `The attached files are not tender documents (${reasons}).`;
  return skipped.length === 1
    ? `Left out 1 attached file that is not a tender document (${reasons}).`
    : `Left out ${skipped.length} attached files that are not tender documents (${reasons}).`;
}
