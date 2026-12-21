/**
 * Structured tender Summary (docs/13 SUM-1, operator decision 2026-12-11): fixed headings for every
 * tender, at most 500 words of solid information, never filler. The AI (the `auto_brief` tool,
 * Claude Haiku) writes it once from the tender's documents or full notice text; with no such text
 * the listing fields fill the same headings without any AI call.
 */
import type { BidBrief, TenderSummary } from '../../shared/types.js';
import { nonTenderLabelKind } from './tenderSourceFilter.js';

export const SUMMARY_WORD_CAP = 500;
/** Below this much document or notice text the listing fields are used instead of the AI. */
export const SUMMARY_MIN_SOURCE_CHARS = 400;
/** The AI reads at most this much of the text (about 4,000 tokens) to keep each call cheap. */
const SUMMARY_MAX_INPUT_CHARS = 16_000;

type ListField = 'keyDates' | 'whoCanBid' | 'money' | 'howToBid' | 'documents';
const LIST_FIELDS: ListField[] = ['keyDates', 'whoCanBid', 'money', 'howToBid', 'documents'];
const MAX_ITEMS: Record<ListField, number> = { keyDates: 5, whoCanBid: 8, money: 5, howToBid: 5, documents: 8 };

const ENTITIES: Record<string, string> = {
  amp: '&',
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  ldquo: '"',
  rdquo: '"',
  lsquo: "'",
  rsquo: "'",
  quot: '"',
  apos: "'",
  lt: '<',
  gt: '>',
  hellip: '…',
  bull: '•'
};

// Portal chrome that is not information about the tender.
const JUNK_RE =
  /\b(?:please\s+)?click\s+here\b[^.\n|•]*|\bdownload\s+(?:the\s+)?advert(?:i|e)?sement\b[^.\n|•]*|\bread\s+more\b|\bview\s+details\b/gi;
const EMPTY_VALUE_RE = /^(?:n\/?a|nil|none|null|not\s+(?:stated|available|mentioned|specified|applicable)|-+|\.+)$/i;

/** Decodes the common named and numeric HTML entities (`&ndash;`, `&#39;`, `&#x27;`). */
export function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)))
    .replace(/&([a-z]+);/gi, (match, name: string) => ENTITIES[name.toLowerCase()] ?? match);
}

/** Decodes the HTML entities and drops the tags and portal chrome that leak into listing text. */
export function cleanTenderText(text: string | null | undefined): string {
  return decodeHtmlEntities((text || '').replace(/<[^>]+>/g, ' '))
    .replace(JUNK_RE, ' ')
    .replace(/[ \t ]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

function cleanItem(value: unknown, maxChars: number): string {
  if (typeof value !== 'string') return '';
  const text = cleanTenderText(value)
    .replace(/^[•\-*\s]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  // "Closing: as per NIT" or "Fee: not stated" says nothing; the heading then shows "Not stated".
  // Keep "(time not stated)" on real dates like "Closing: 22 Jan 2027 (time not stated)".
  const withoutTimeHint = text.replace(/\(\s*time not stated\s*\)/gi, '').trim();
  if (
    !withoutTimeHint ||
    EMPTY_VALUE_RE.test(withoutTimeHint) ||
    (/\bnot stated\b|:\s*as per\b/i.test(withoutTimeHint) && withoutTimeHint.length < 40)
  ) {
    return '';
  }
  return text.length > maxChars ? `${text.slice(0, maxChars - 1).trimEnd()}…` : text;
}

function cleanList(value: unknown, field: ListField): string[] {
  const items = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const item = cleanItem(raw, 220);
    const key = item.toLowerCase();
    if (!item || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= MAX_ITEMS[field]) break;
  }
  return out;
}

const wordsIn = (text: string | null) => (text ? text.split(/\s+/).filter(Boolean).length : 0);

export function countSummaryWords(summary: TenderSummary): number {
  return (
    wordsIn(summary.scope) +
    wordsIn(summary.buyer) +
    wordsIn(summary.location) +
    wordsIn(summary.bidSecurity ?? null) +
    wordsIn(summary.tenderFee ?? null) +
    wordsIn(summary.bidMethod ?? null) +
    (summary.requiredRegistrations ?? []).reduce((n, item) => n + wordsIn(item), 0) +
    LIST_FIELDS.reduce((sum, field) => sum + summary[field].reduce((n, item) => n + wordsIn(item), 0), 0)
  );
}

/** Keeps the Summary within the word cap: drops the last item of the longest list, then shortens the scope. */
function enforceWordCap(summary: TenderSummary): TenderSummary {
  const capped: TenderSummary = { ...summary, ...Object.fromEntries(LIST_FIELDS.map(f => [f, [...summary[f]]])) };
  while (countSummaryWords(capped) > SUMMARY_WORD_CAP) {
    const longest = LIST_FIELDS.filter(f => capped[f].length > 1).sort(
      (a, b) => capped[b].length - capped[a].length
    )[0];
    if (longest) {
      capped[longest].pop();
      continue;
    }
    const overflow = countSummaryWords(capped) - SUMMARY_WORD_CAP;
    const scopeWords = capped.scope.split(/\s+/);
    capped.scope = `${scopeWords.slice(0, Math.max(20, scopeWords.length - overflow)).join(' ')}…`;
    break;
  }
  return capped;
}

/**
 * Validates and tidies a Summary from the AI or the listing: strips junk and empty "not stated"
 * values, removes repeats, bounds every list and the whole Summary to 500 words. Null when there is
 * no scope at all.
 */
export function normalizeTenderSummary(
  raw: unknown,
  source: TenderSummary['source'],
  generatedAt: string = new Date().toISOString()
): TenderSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const scope = cleanItem(obj.scope, 1400);
  if (!scope) return null;
  const bidSecurity = cleanItem(obj.bidSecurity, 120) || null;
  const tenderFee = cleanItem(obj.tenderFee, 120) || null;
  const bidMethod = cleanItem(obj.bidMethod, 120) || null;
  const requiredRegistrations = cleanList(obj.requiredRegistrations, 'whoCanBid');
  const summary: TenderSummary = {
    scope,
    buyer: cleanItem(obj.buyer, 160) || null,
    location: cleanItem(obj.location, 120) || null,
    keyDates: cleanList(obj.keyDates, 'keyDates'),
    whoCanBid: cleanList(obj.whoCanBid, 'whoCanBid'),
    money: cleanList(obj.money, 'money'),
    howToBid: cleanList(obj.howToBid, 'howToBid'),
    documents: cleanList(obj.documents, 'documents'),
    ...(bidSecurity ? { bidSecurity } : {}),
    ...(tenderFee ? { tenderFee } : {}),
    ...(bidMethod ? { bidMethod } : {}),
    ...(requiredRegistrations.length > 0 ? { requiredRegistrations } : {}),
    source,
    generatedAt
  };
  return enforceWordCap(summary);
}

/** The listing fields the Summary falls back to when there is no document or notice text. */
export interface SummaryListingInput {
  title: string;
  organization: string | null;
  location: string | null;
  description: string | null;
  estimated_value: string | null;
  closing_date_formatted: string | null;
  bid_brief: BidBrief | null;
  documentLabels: string[];
}

/** Listing descriptions often read "Title | Ref: … • Department: … • Estimated Cost: … • Closing: …". */
function splitListingDescription(description: string, title: string) {
  const titleText = title.replace(/[.\s]+$/, '');
  // Listings often repeat the title inside the description; it is already the start of the scope.
  const withoutTitle = titleText ? description.split(titleText).join(' ') : description;
  const parts = withoutTitle
    .split(/\s*(?:\||•|\n)\s*/)
    .map(p => p.trim().replace(/[.\s]+$/, ''))
    .filter(Boolean);
  const scope: string[] = [];
  const money: string[] = [];
  const dates: string[] = [];
  const titleKey = title.toLowerCase().replace(/[.\s]+$/, '');
  for (const part of parts) {
    const label = part.match(/^([A-Za-z ]{2,30}):\s*(.+)$/);
    const key = label?.[1].trim().toLowerCase() ?? '';
    if (part.toLowerCase() === titleKey) continue;
    if (/^(?:ref|reference|tender no|department|organization|location|district|city|portal|category)/.test(key))
      continue;
    if (/cost|value|amount|fee|security|price/.test(key)) money.push(part);
    else if (/closing|opening|deadline|date|due/.test(key)) dates.push(part);
    else if (part.length > 3) scope.push(part);
  }
  return { scope: scope.join('. '), money, dates };
}

/** Builds the Summary from the listing fields alone (no AI). */
export function buildListingSummary(t: SummaryListingInput, generatedAt?: string): TenderSummary | null {
  const brief = t.bid_brief;
  const title = cleanTenderText(t.title);
  const parsed = splitListingDescription(cleanTenderText(t.description), title);
  // Labels such as "Tender Notice | Work" add nothing to the scope.
  const informative = wordsIn(parsed.scope) >= 6 ? parsed.scope : '';
  const deliverables = brief?.deliverablesSummary?.length ? ` ${brief.deliverablesSummary.join('; ')}.` : '';
  const closing =
    t.closing_date_formatted && t.closing_date_formatted !== 'Not Available'
      ? [`Closing: ${t.closing_date_formatted}`]
      : parsed.dates;
  return normalizeTenderSummary(
    {
      scope: `${title.replace(/[.\s]+$/, '')}.${informative ? ` ${informative}.` : ''}${deliverables}`,
      buyer: t.organization,
      location: t.location && t.location !== 'Not Specified' ? t.location : null,
      keyDates: closing,
      whoCanBid: [...(brief?.requiredRegistrations ?? []), brief?.requiredExperience ?? ''],
      money: [
        t.estimated_value ? `Estimated cost: ${t.estimated_value}` : (parsed.money[0] ?? ''),
        brief?.bidSecurityAmount ? `Bid security: ${brief.bidSecurityAmount}` : '',
        brief?.tenderFee ? `Tender fee: ${brief.tenderFee}` : ''
      ],
      howToBid: [brief?.bidMethod ?? ''],
      // A pay order or receipt attached to the tender is not one of its documents.
      documents: t.documentLabels.filter(label => !nonTenderLabelKind(label)),
      bidSecurity: brief?.bidSecurityAmount ?? null,
      tenderFee: brief?.tenderFee ?? null,
      bidMethod: brief?.bidMethod ?? null,
      requiredRegistrations: brief?.requiredRegistrations ?? []
    },
    'listing',
    generatedAt
  );
}

/** Fixed instructions; cached by Claude across calls (the tender text goes in the user turn). */
export const SUMMARY_SYSTEM_PROMPT = `You summarise one public tender from Pakistan for a bid manager deciding whether to bid.
Use only facts stated in the text. Never guess, never add general advice, never repeat portal menus or boilerplate.
Reply with one JSON object and nothing else, with these keys:
- "scope": what is being procured: the work, goods or services, quantities, sites, duration and objectives. Plain sentences, at most 150 words.
- "buyer": the procuring agency, or null.
- "location": district/city/province of the work, or null.
- "keyDates": short lines such as "Closing: 25 Dec 2026, 11:00 AM", "Pre-bid meeting: 18 Dec 2026, 11:00 AM", "Bid opening: ...", "Contract period: 6 months".
- "whoCanBid": short lines on registrations (PEC category, NTN/ATL, PRA/SRB/KPRA/BRA, UNDP Quantum), minimum experience, turnover, key staff, joint ventures.
- "money": short lines on estimated cost, bid security/CDR/earnest money, tender fee, performance security.
- "howToBid": short lines on the procurement method (e.g. Single Stage Two Envelope, QCBS), where and how bids or EOIs are submitted.
- "documents": the names of the tender documents and annexes mentioned (RFP, BOQ, TORs, forms), not links.
- "bidSecurity": short bid security / CDR / earnest money amount (e.g. "2% CDR" or "PKR 200,000"), or null.
- "tenderFee": short tender/document fee (e.g. "PKR 3,000"), or null.
- "bidMethod": short procurement procedure name (e.g. "Single Stage - Two Envelope"), or null.
- "requiredRegistrations": short list of required statutory registrations (e.g. ["PEC C-4", "NTN", "KPRA"]), or [].
Leave a list empty ([]) when the text does not state it; never write lines such as "as per NIT" or "not stated". Keep the whole reply under 450 words.`;

export function buildSummaryUserPrompt(t: { title: string; organization: string | null }, text: string): string {
  return `Tender: ${t.title}\nBuyer on the listing: ${t.organization || 'unknown'}\n\nTender text:\n${text.slice(0, SUMMARY_MAX_INPUT_CHARS)}`;
}

/** Reads the AI reply (JSON, possibly fenced). Null when it cannot be used. */
export function parseSummaryReply(
  raw: string | null | undefined,
  source: TenderSummary['source'],
  generatedAt?: string
): TenderSummary | null {
  if (!raw) return null;
  const body = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return normalizeTenderSummary(JSON.parse(body.slice(start, end + 1)), source, generatedAt);
  } catch {
    return null;
  }
}

/**
 * Whether a tender's Summary should be (re)built: none yet, it was built from the listing but real
 * text has arrived since, or the text grew by more than a fifth (new documents or an amendment).
 * Mirrors the SQL in `getTendersNeedingSummary`.
 */
export function needsSummaryRefresh(
  existing: Pick<TenderSummary, 'source' | 'sourceNote'> | null,
  sourceCharsWhenBuilt: number | null,
  textChars: number
): boolean {
  if (!existing) return true;
  if (textChars < SUMMARY_MIN_SOURCE_CHARS) return false;
  // A listing Summary with a note was built that way because the files are not tender documents.
  if (existing.source === 'listing' && !existing.sourceNote) return true;
  const before = sourceCharsWhenBuilt ?? 0;
  return textChars > before * 1.2 + 200;
}
