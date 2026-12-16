import { getPktDateKey } from '../../shared/pktDate.js';
import type { DocType } from '../../shared/types.js';
import { DATE_CANDIDATE_PATTERN, parseDateWithPrecision } from '../domain/dateParser.js';
import { isValidReferenceNo } from './deduplicator.js';

/** Phrase-anchored field extraction (deadline, reference, value, scope, doc-type heading) split out of documentExtractor.ts (GOV-10). */

// ---------------------------------------------------------------------------
// Phrase-anchored field extraction
// ---------------------------------------------------------------------------

/** Phrases that introduce the bid submission deadline. */
const SUBMISSION_ANCHOR = new RegExp(
  [
    'last\\s+date\\s+(?:and\\s+time\\s+)?(?:of|for)\\s+(?:the\\s+)?(?:submission|receipt|dropping)',
    'last\\s+date\\s+(?:and\\s+time\\s+)?(?:to|of)\\s+submit',
    '(?:bid\\s+|tender\\s+)?(?:closing|due|submission)\\s+date(?:\\s+and\\s+time)?',
    'date\\s+of\\s+(?:bid\\s+|tender\\s+)?submission',
    'submission\\s+of\\s+(?:bids?|tenders?|proposals?|quotations?|eois?)[\\s:–-]{1,15}',
    '(?:bid\\s+|tender\\s+)?deadline(?:\\s+for\\s+(?:the\\s+)?submission)?',
    '(?:bids?|tenders?|proposals?|quotations?|offers?|eois?|applications?)[^.\\n]{0,80}?\\b(?:shall|must|should|will|may|can)\\s+be\\s+(?:submitted|received|delivered|dropped|deposited|reach(?:ed)?)',
    'tender\\s+box\\s+(?:on\\s+or\\s+before|up\\s*to|till|until|by)',
    '(?:should|must|shall)\\s+reach',
    '(?:submitted|received|delivered|dropped)\\s+(?:on\\s+or\\s+before|before|by|latest\\s+by|not\\s+later\\s+than|till|until|up\\s*to)',
    'on\\s+or\\s+before'
  ].join('|'),
  'gi'
);

/** Words that, appearing between an anchor and a date, mean the date is about something else. */
const NON_SUBMISSION_CONTEXT =
  /\b(issu(?:e|ance|ed)|pre[-\s]?bid|opening|opened|open\b|validity|valid|sale\s+of|purchase\s+of|published|dated|clarification)/i;

const DATE_RE = new RegExp(DATE_CANDIDATE_PATTERN, 'gi');
// 24-hour "military" times common in Pakistani notices: "1100 hrs", "1430 hours", "11:00 hrs".
// Checked first: the 12-hour pattern below used to match the "00 hrs" tail of "1100 hrs" as
// midnight (docs/16 A8).
const MILITARY_TIME_RE = /(?<![\d:.])([01]?\d|2[0-3])[:.]?([0-5]\d)\s*(?:hrs|hours|hr|h)\b/i;
const TIME_RE =
  /(?:at\s+|by\s+|upto\s+|up\s+to\s+|till\s+|time\s*[:\-]?\s*)?(?<![\d:.])(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?\s?m\.?|p\.?\s?m\.?|hrs|hours)(?![a-z])/i;

/** Reads a time of day from text: 24-hour forms first, then 12-hour am/pm forms. */
function parseTimeOfDay(text: string): { hour: number; minute: number } | null {
  const mil = text.match(MILITARY_TIME_RE);
  if (mil) {
    const hour = parseInt(mil[1], 10);
    const minute = parseInt(mil[2], 10);
    if (hour <= 23 && minute <= 59) return { hour, minute };
  }
  const tm = text.match(TIME_RE);
  if (!tm) return null;
  let hour = parseInt(tm[1], 10);
  const minute = tm[2] ? parseInt(tm[2], 10) : 0;
  const suffix = tm[3].toLowerCase().replace(/[\s.]/g, '');
  if (suffix === 'pm' && hour < 12) hour += 12;
  if (suffix === 'am' && hour === 12) hour = 0;
  if (hour > 23 || minute > 59) return null;
  return { hour, minute };
}

function truncateBeforeNonSubmissionContext(after: string): string {
  const sameLine = after.split(/\r?\n/)[0] || '';
  const nonSubMatch = NON_SUBMISSION_CONTEXT.exec(sameLine);
  return nonSubMatch ? sameLine.slice(0, nonSubMatch.index) : sameLine;
}

/** Reads a date string, adding the time of day written just after (or before) it. */
export function combineDateAndTimeWithPrecision(
  dateStr: string,
  after: string,
  before: string = ''
): { iso: string; hasExplicitTime: boolean } | null {
  const parsed = parseDateWithPrecision(dateStr);
  if (!parsed) return null;
  // If the date already carried a time, keep it.
  if (parsed.hasExplicitTime || /\d{1,2}:\d{2}/.test(dateStr)) {
    return { iso: parsed.iso, hasExplicitTime: true };
  }
  const cleanAfter = truncateBeforeNonSubmissionContext(after);
  const cleanBefore = (before.split(/\r?\n/).pop() || '').slice(-40);
  const time = parseTimeOfDay(cleanAfter.slice(0, 40)) ?? parseTimeOfDay(cleanBefore);
  if (!time) return { iso: parsed.iso, hasExplicitTime: false }; // date-only: defaulted to 14:00 PKT
  const { hour, minute } = time;
  const day = getPktDateKey(parsed.iso);
  const withTime = new Date(`${day}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+05:00`);
  return isNaN(withTime.getTime())
    ? { iso: parsed.iso, hasExplicitTime: false }
    : { iso: withTime.toISOString(), hasExplicitTime: true };
}

/** Reads a date string, adding the time of day written just after (or before) it. */
export function combineDateAndTime(dateStr: string, after: string, before: string = ''): string | null {
  return combineDateAndTimeWithPrecision(dateStr, after, before)?.iso ?? null;
}

/**
 * Finds submission deadlines with explicit-time precision: the first date within ~180 characters
 * after a submission phrase, provided nothing between the phrase and the date says it is an
 * issue, pre-bid, opening or validity date. Returns distinct instants, sorted ascending.
 */
export function findSubmissionDeadlinesWithPrecision(
  rawText: string
): Array<{ iso: string; hasExplicitTime: boolean }> {
  const text = rawText.replace(/[ \t]+/g, ' ');
  const found = new Map<string, boolean>();
  const addFound = (item: { iso: string; hasExplicitTime: boolean } | null) => {
    if (!item) return;
    found.set(item.iso, Boolean(found.get(item.iso)) || item.hasExplicitTime);
  };
  SUBMISSION_ANCHOR.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SUBMISSION_ANCHOR.exec(text))) {
    const windowStart = m.index + m[0].length;
    const window = text.slice(windowStart, windowStart + 180);
    DATE_RE.lastIndex = 0;
    const dm = DATE_RE.exec(window);
    if (!dm) continue;
    const between = window.slice(0, dm.index);
    if (NON_SUBMISSION_CONTEXT.test(between)) continue;
    // Generic anchors ("on or before", "deadline", "should reach") carry no submission word of
    // their own, so also check what precedes them on the same line: "Sale of bidding documents
    // on or before 05-11-2026" is not a submission deadline.
    if (!/submi|receipt|reach|receiv|deliver|drop|deposit/i.test(m[0])) {
      const lineStart = text.lastIndexOf('\n', m.index) + 1;
      const before = text.slice(Math.max(lineStart, m.index - 80), m.index);
      if (
        NON_SUBMISSION_CONTEXT.test(before) &&
        !/submi|receipt|bids?\b|tenders?\b|proposals?|quotations?|offers?/i.test(
          before.replace(/bidding\s+documents?/gi, '')
        )
      )
        continue;
    }
    addFound(combineDateAndTimeWithPrecision(dm[0], window.slice(dm.index + dm[0].length), between));
  }

  // Pre-anchor: date followed by "(by|on) or before [time]" (e.g. "October 28, 2026 by or before 03:00 PM")
  const PRE_ANCHOR_TIME = /\b(?:by|on)\s+or\s+before\b/gi;
  let pm: RegExpExecArray | null;
  while ((pm = PRE_ANCHOR_TIME.exec(text))) {
    const beforeWindow = text.slice(Math.max(0, pm.index - 60), pm.index);
    DATE_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    let lastDateMatch: RegExpExecArray | null = null;
    while ((match = DATE_RE.exec(beforeWindow))) {
      lastDateMatch = match;
    }
    if (lastDateMatch) {
      const between = beforeWindow.slice(lastDateMatch.index + lastDateMatch[0].length);
      if (
        !NON_SUBMISSION_CONTEXT.test(between) &&
        !NON_SUBMISSION_CONTEXT.test(beforeWindow.slice(0, lastDateMatch.index))
      ) {
        const afterAnchor = text.slice(pm.index + pm[0].length, pm.index + pm[0].length + 40);
        addFound(combineDateAndTimeWithPrecision(lastDateMatch[0], afterAnchor));
      }
    }
  }

  return Array.from(found.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([iso, hasExplicitTime]) => ({ iso, hasExplicitTime }));
}

export function findSubmissionDeadlines(rawText: string): string[] {
  return findSubmissionDeadlinesWithPrecision(rawText).map(d => d.iso);
}

export function findReferenceNumber(text: string): string | null {
  const re =
    /\b(?:tender|bid|ifb|nit|rfp|rfq|eoi|ref(?:erence)?|inquiry|enquiry)\s*(?:no|number|#)\.?\s*[:\-]?\s*([A-Z0-9][A-Z0-9/\-_.()]{2,40})/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const candidate = m[1].replace(/[.)\-]+$/, '');
    if (/\d/.test(candidate) && isValidReferenceNo(candidate)) return candidate;
  }
  return null;
}

const UNIT_FACTOR: Record<string, number> = { million: 1e6, m: 1e6, lac: 1e5, lakh: 1e5, crore: 1e7 };

/**
 * A figure that follows "% of the estimated cost", or sits in a sentence about bid security, earnest
 * money, a tender fee or a guarantee, is a deposit, not the tender's value (D3-2).
 */
const DEPOSIT_CONTEXT =
  /(?:%|per\s*cent|percent)\s*(?:of\s+(?:the\s+)?)?$|(?:bid\s+(?:security|bond)|earnest\s+money|tender\s+fee|bidding\s+documents?\s+fee|performance\s+(?:security|guarantee)|bank\s+guarantee|pay\s*order|call\s+deposit|cdr)[^\n.;]{0,80}$/i;

export function findEstimatedValue(text: string): string | null {
  const re =
    /\b(?:estimated\s+(?:cost|value|amount|price)|cost\s+estimate|tender\s+cost)\b[^0-9\n]{0,30}?(?:rs\.?|pkr|rupees)?\s*([0-9][0-9,]*(?:\.\d+)?)\s*(million|m\b|lac|lakh|crore)?/gi;
  let best: { label: string; pkr: number } | null = null;
  for (const m of text.matchAll(re)) {
    const digits = m[1].replace(/,/g, '');
    if (!/^\d+(\.\d+)?$/.test(digits) || (parseFloat(digits) < 1000 && !m[2])) continue;
    const before = text.slice(Math.max(0, m.index! - 120), m.index!);
    if (DEPOSIT_CONTEXT.test(before.slice(before.lastIndexOf('\n') + 1))) continue;
    const pkr = parseFloat(digits) * (m[2] ? (UNIT_FACTOR[m[2].toLowerCase()] ?? 1) : 1);
    // When two figures disagree, the larger is the tender's value.
    if (!best || pkr > best.pkr) best = { label: `PKR ${m[1]}${m[2] ? ' ' + m[2] : ''}`.trim(), pkr };
  }
  return best ? best.label : null;
}

export function findScopeText(text: string, maxChars: number = 1500): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  const m = clean.match(
    /\b(scope\s+of\s+(?:work|services|supply)|schedule\s+of\s+requirements?|description\s+of\s+(?:works?|goods|services)|subject\s*:|name\s+of\s+work)/i
  );
  const start = m ? m.index! : 0;
  return clean.slice(start, start + maxChars);
}

/**
 * The document's heading: its first lines up to ~300 characters, stopping at a table of contents
 * and skipping table-of-contents style lines ("8. Amendment of Bidding Documents ..... 12").
 */
function documentHeading(text: string, maxChars: number = 300): string {
  const lines = text
    .split(/\r?\n/)
    .map(l => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const head: string[] = [];
  for (const line of lines) {
    if (/\btable\s+of\s+contents\b|^contents$/i.test(line)) break;
    if (/(?:\.{3,}|…)\s*\d{1,3}$/.test(line) || /^\d{1,2}(?:\.\d+)*\.?\s+\S.*\s\d{1,3}$/.test(line)) continue;
    head.push(line);
    if (head.join(' ').length >= maxChars) break;
  }
  return head.join(' ').slice(0, maxChars);
}

const CORRIGENDUM_HEADING =
  /\b(corrigend(?:um|a)|addend(?:um|a)|amendment\s*(?:no\.?|#|-?\s*\d)|errat(?:um|a)|(?:extension|change)\s+(?:in|of)\s+(?:the\s+)?(?:closing|due|last|submission|opening)\s+date|date\s+extension)\b/i;

/**
 * A corrigendum is recognised from the document's heading only. Searching the first 800
 * characters matched every standard bidding document whose contents list "Amendment of Bidding
 * Documents" (docs/16 A9).
 */
function detectCorrigendum(text: string): boolean {
  return CORRIGENDUM_HEADING.test(documentHeading(text));
}

/**
 * Classifies a document type from its opening heading text (avoiding Table of Contents false
 * positives per DL-10), upgrading generic/notice classifications when heading evidence is clear.
 */
export function inferDocTypeFromText(text: string, fallbackType: DocType = 'other'): DocType {
  const heading200 = documentHeading(text, 200);
  if (detectCorrigendum(text) || /\bcancel+(?:ation|ed)\b/i.test(heading200)) {
    return 'corrigendum';
  }
  if (fallbackType !== 'other' && fallbackType !== 'notice') {
    return fallbackType;
  }
  const heading = documentHeading(text, 300);
  if (/\b(boq|bill\s+of\s+quantit(?:y|ies)|pricing\s+schedule|schedule\s+of\s+requirements?)\b/i.test(heading))
    return 'boq';
  if (/\b(rfp|request\s+for\s+proposals?)\b/i.test(heading)) return 'rfp';
  if (/\b(tor|terms\s+of\s+reference)\b/i.test(heading)) return 'tor';
  if (/\b(clarification|minutes\s+of\s+pre[-\s]?bid|pre[-\s]?bid\s+minutes)\b/i.test(heading)) return 'clarification';
  if (
    /\b(standard\s+bidding\s+documents?|bidding\s+documents?|tender\s+documents?|rfq|request\s+for\s+quotations?|solicitation\s+documents?)\b/i.test(
      heading
    )
  ) {
    return 'bidding-document';
  }
  if (/\b(tender\s+notice|notice\s+inviting\s+tenders?|invitation\s+for\s+(?:e[-\s]?)?bids?|nit\b)\b/i.test(heading)) {
    return 'notice';
  }
  return fallbackType;
}

/**
 * A cancellation must name the tender itself ("the above tender is hereby cancelled") or be
 * announced in the heading. Clauses such as "if the bid is withdrawn" are not cancellations.
 */
export function detectCancellation(text: string): boolean {
  if (
    /\bcancel+(?:ation|ed)\b|\bwithdrawal\s+of\s+(?:tender|nit|rfp|advertisement)\b/i.test(documentHeading(text, 200))
  )
    return true;
  return /\b(?:this|the\s+above|above|subject|captioned|said|aforementioned|referred|aforesaid)\s+(?:mentioned\s+|cited\s+)?(?:tender|bid(?:ding)?(?:\s+process)?|procurement(?:\s+process)?|nit|rfp|rfq|eoi|notice|advertisement)[^.\n]{0,60}?\b(?:is|has\s+been|stands|have\s+been|are)\s+(?:hereby\s+)?(?:cancel+ed|withdrawn|scrapped|annulled)\b/i.test(
    text
  );
}

/**
 * Builds a high-signal tender digest within `maxChars` by combining the cover/NIT head,
 * scope/eligibility clauses (`findScopeText`), and submission/schedule tail when a document
 * exceeds the budget.
 */
export function buildSmartTenderDigest(rawText: string, maxChars = 40_000): string {
  const clean = (rawText || '')
    // oxlint-disable-next-line no-control-regex -- stripping control characters is the intent
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .trim();
  if (clean.length <= maxChars) return clean;

  const headLen = Math.min(14_000, Math.floor(maxChars * 0.35));
  const tailLen = Math.min(8_000, Math.floor(maxChars * 0.2));
  const head = clean.slice(0, headLen);
  const tail = clean.slice(Math.max(headLen, clean.length - tailLen));

  const middleBudget = Math.max(0, maxChars - head.length - tail.length - 100);
  let middle = '';
  if (middleBudget > 200) {
    const scope = findScopeText(clean.slice(headLen, clean.length - tailLen), middleBudget);
    if (scope && !head.includes(scope.slice(0, 120))) {
      middle = `\n\n[... Scope & Eligibility Excerpts ...]\n${scope.slice(0, middleBudget)}`;
    }
  }

  return `${head}${middle}\n\n[... Document Tail & Schedules ...]\n${tail}`.slice(0, maxChars);
}
