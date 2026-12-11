/**
 * Reads the changed fields out of a corrigendum / addendum's text (docs/10 "Alerts"): the new bid
 * opening, pre-bid meeting and bid security, plus other sentences that say something was revised.
 * Pure text matching on text the document extractor already read (text layer, OCR or Vision, as
 * the AI settings route it), so it costs no AI call. Never throws; a field it cannot read is null.
 */
import { DATE_CANDIDATE_PATTERN } from '../domain/dateParser.js';
import { combineDateAndTime } from './documentFieldExtractor.js';

export interface ChangedDate {
  /** The date the notice replaces, when it states one. */
  oldIso: string | null;
  newIso: string;
}

export interface ChangedValue {
  oldValue: string | null;
  newValue: string;
}

export interface CorrigendumFields {
  bidOpening: ChangedDate | null;
  preBidMeeting: ChangedDate | null;
  bidSecurity: ChangedValue | null;
  /** Up to three other "… has been revised / shall be read as …" sentences. */
  otherChanges: string[];
}

const BID_OPENING =
  /\b(?:(?:technical|financial|bid|tender|proposals?)\s+)?opening(?:\s+date)?(?:\s+(?:and|&)\s+time)?\b|\bdate\s+of\s+opening\b|\bwill\s+be\s+opened\b/gi;
const PRE_BID = /\bpre[-\s]?bid(?:\s+(?:meeting|conference))?\b/gi;
const BID_SECURITY =
  /\b(?:bid|tender)\s+security\b|\bearnest\s+money\b|\bsecurity\s+deposit\b|\bcall\s+deposit(?:\s+receipt)?\b|\bCDR\b/gi;
/** Where another field starts: the window read for one field stops there. */
const NEXT_FIELD =
  /\b(?:pre[-\s]?bid|opening|opened|submission|closing\s+date|last\s+date|deadline|bid\s+security|tender\s+security|earnest\s+money|validity)\b/i;
const REVISION_WORDS =
  /\b(?:revised|extended|postponed|rescheduled|re-?scheduled|changed|amended|modified|new|now|instead|substituted|shifted|read\s+as)\b/i;
const INSTEAD_OF = /\b(?:instead\s+of|in\s+place\s+of|rather\s+than|replacing)\b/i;
const AMOUNT_RE =
  /(?:rs\.?|pkr|rupees)\s*([0-9][0-9,]*(?:\.\d+)?)(?:\s*\/-)?\s*(million|m\b|lac|lakh|crore)?|\b([0-9]{1,2}(?:\.\d+)?)\s*%/gi;
const OTHER_CHANGE =
  /\b(?:has|have|is|are)\s+(?:now\s+)?(?:been\s+)?(?:revised|amended|changed|modified|replaced|substituted|deleted|added|extended|postponed|rescheduled|corrected)\b|\bstands?\s+(?:revised|amended|changed|extended)\b|\b(?:shall|may)\s+be\s+read\s+as\b/i;
/** Fields with their own line on the alert: an "other change" sentence about them is left out. */
const OWN_LINE_FIELD =
  /\b(?:pre[-\s]?bid|opening|opened|submission|closing|last\s+date|deadline|bid\s+security|tender\s+security|earnest\s+money)\b/i;

const WINDOW_CHARS = 200;

interface Hit {
  text: string;
  index: number;
}

/** The text after each anchor, up to the next field's anchor, with whether it reads as a revision. */
function anchoredWindows(text: string, anchor: RegExp): { window: string; before: string; revised: boolean }[] {
  const out: { window: string; before: string; revised: boolean }[] = [];
  anchor.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = anchor.exec(text))) {
    const start = m.index + m[0].length;
    let window = text.slice(start, start + WINDOW_CHARS);
    const next = NEXT_FIELD.exec(window.slice(1));
    if (next) window = window.slice(0, next.index + 1);
    const before = text.slice(Math.max(0, m.index - 80), m.index);
    out.push({ window, before, revised: REVISION_WORDS.test(window) || REVISION_WORDS.test(before) });
  }
  // A revised mention ("pre-bid meeting is rescheduled to …") beats the original schedule.
  return [...out.filter(w => w.revised), ...out.filter(w => !w.revised)];
}

function allMatches(window: string, re: RegExp): Hit[] {
  const hits: Hit[] = [];
  const global = new RegExp(re.source, 'gi');
  let m: RegExpExecArray | null;
  while ((m = global.exec(window))) hits.push({ text: m[0], index: m.index });
  return hits;
}

/** Which of two values is the new one: "B instead of A" names the new one first, otherwise it comes last. */
function pickNewAndOld<T extends Hit>(window: string, hits: T[]): { next: T; previous: T | null } {
  if (hits.length === 1) return { next: hits[0], previous: null };
  const [first, second] = hits;
  const between = window.slice(first.index + first.text.length, second.index);
  if (INSTEAD_OF.test(between)) return { next: first, previous: second };
  return { next: hits[hits.length - 1], previous: first };
}

function toIso(window: string, hit: Hit): string | null {
  return combineDateAndTime(hit.text, window.slice(hit.index + hit.text.length), window.slice(0, hit.index));
}

function findChangedDate(text: string, anchor: RegExp): ChangedDate | null {
  for (const { window } of anchoredWindows(text, anchor)) {
    const dates = allMatches(window, new RegExp(DATE_CANDIDATE_PATTERN, 'gi'));
    if (!dates.length) continue;
    const { next, previous } = pickNewAndOld(window, dates);
    const newIso = toIso(window, next);
    if (!newIso) continue;
    const oldIso = previous ? toIso(window, previous) : null;
    return { oldIso: oldIso && oldIso !== newIso ? oldIso : null, newIso };
  }
  return null;
}

function formatAmount(raw: string): string {
  const m = new RegExp(AMOUNT_RE.source, 'i').exec(raw);
  if (!m) return raw.trim();
  if (m[3]) return `${m[3]}%`;
  return `PKR ${m[1]}${m[2] ? ' ' + m[2].toLowerCase() : ''}`;
}

function findChangedAmount(text: string): ChangedValue | null {
  for (const { window } of anchoredWindows(text, BID_SECURITY)) {
    const amounts = allMatches(window, AMOUNT_RE).filter(h => /\d/.test(h.text));
    if (!amounts.length) continue;
    const { next, previous } = pickNewAndOld(window, amounts);
    const newValue = formatAmount(next.text);
    const oldValue = previous ? formatAmount(previous.text) : null;
    return { oldValue: oldValue && oldValue !== newValue ? oldValue : null, newValue };
  }
  return null;
}

function findOtherChanges(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/(?<=[.;])\s+(?=[A-Z(])|\r?\n/)) {
    const sentence = raw.replace(/\s+/g, ' ').trim();
    if (sentence.length < 15 || !OTHER_CHANGE.test(sentence) || OWN_LINE_FIELD.test(sentence)) continue;
    const short = sentence.length > 200 ? `${sentence.slice(0, 197).trimEnd()}…` : sentence;
    const key = short.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(short);
    if (out.length === 3) break;
  }
  return out;
}

export function extractCorrigendumFields(rawText: string | null | undefined): CorrigendumFields {
  const empty: CorrigendumFields = { bidOpening: null, preBidMeeting: null, bidSecurity: null, otherChanges: [] };
  if (!rawText || !rawText.trim()) return empty;
  const text = rawText.replace(/[ \t]+/g, ' ');
  try {
    return {
      bidOpening: findChangedDate(text, BID_OPENING),
      preBidMeeting: findChangedDate(text, PRE_BID),
      bidSecurity: findChangedAmount(text),
      otherChanges: findOtherChanges(text)
    };
  } catch {
    /* odd text must never stop the alert: report no fields instead */
    return empty;
  }
}
