import { getPktDateKey, endOfPktDayMs } from '../../shared/pktDate.js';
import {
  isDefaultPktDeadlineTime,
  MONTH_NAMES,
  resolvePktDateTime,
  resolveAmericaNewYorkDateTime,
  formatClosingDate,
  isPlausibleTenderYear,
  inferPublishDateFromUrl,
  DATE_CANDIDATE_PATTERN,
  parseDateWithPrecision,
  type ParsedDatePrecision
} from './dateTimeResolvers.js';

export {
  resolvePktDateTime,
  formatClosingDate,
  isPlausibleTenderYear,
  inferPublishDateFromUrl,
  DATE_CANDIDATE_PATTERN,
  isDefaultPktDeadlineTime,
  parseDateWithPrecision,
  type ParsedDatePrecision
};

export function parseDateString(raw: string): string | null {
  return parseDateWithPrecision(raw)?.iso ?? null;
}

/**
 * Parses UNDP deadline strings, converting `America/New_York` (`New York time` / EST / EDT)
 * wall-clock timestamps into canonical UTC ISO strings so PKT countdowns are exact across DST.
 */
export function parseUndpDateString(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  const cleaned = raw
    .replace(/\s+/g, ' ')
    .replace(/\u00a0/g, ' ')
    .trim();

  if (/^(not available|n\/a|none|null|undefined|-+)$/i.test(cleaned)) return null;

  const hasNyZone = /(?:\((?:New York|NY)\s+time\)|America\/New_York|\bE[SD]T\b)/i.test(cleaned);
  const withoutZone = cleaned
    .replace(/\((?:New York|NY)\s+time\)|America\/New_York|\bE[SD]T\b/gi, '')
    .replace(/\s*@\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const match = withoutZone.match(
    /^(\d{1,2})[-/.\s]+([A-Za-z]{3,9})\.?[-/.\s]+(20\d{2}|\d{2})(?:\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?$/i
  );
  if (match) {
    const day = parseInt(match[1], 10);
    const month = MONTH_NAMES[match[2].toLowerCase()];
    let year = parseInt(match[3], 10);
    if (year < 100) year += 2000;
    if (!month) return null;

    if (hasNyZone && match[4]) {
      return resolveAmericaNewYorkDateTime(year, month, day, match[4], match[5], match[6], match[7]);
    }
    return resolvePktDateTime(year, month, day, match[4], match[5], match[6], match[7]);
  }

  return parseDateString(withoutZone);
}

/**
 * Extracts calendar-date publish timestamps for UNDP notices (`16-Nov-26` or
 * `16-Nov-26 @ 12:00 AM (New York time)`), keeping PKT calendar day consistent.
 */
export function parseUndpPublishDate(raw: string | null | undefined): string | undefined {
  if (!raw || !raw.trim()) return undefined;
  const datePart = raw.match(/(\d{1,2}[-/.\s]+[A-Za-z]{3,9}\.?[-/.\s]+(?:20\d{2}|\d{2}))/i)?.[1];
  if (datePart) {
    return parseDateString(datePart) || undefined;
  }
  return parseDateString(raw) || undefined;
}

/**
 * Normalizes an AI/OCR-extracted (or otherwise untrusted) date string into a canonical UTC ISO
 * timestamp. Returns null when the value cannot be parsed, so malformed model output is never
 * persisted: SQLite's julianday() returns NULL for such strings, which would silently exempt the
 * tender from every expiry check and retention query.
 */
export function normalizeExtractedDate(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const iso = parseDateString(String(raw));
  if (!iso) return null;
  const ms = new Date(iso).getTime();
  if (isNaN(ms)) return null;
  // AI/OCR output and other untrusted dates outside a plausible window are dropped, never stored.
  if (!isPlausibleTenderYear(new Date(ms).getUTCFullYear())) return null;
  return new Date(ms).toISOString();
}

export type DeadlineSourceKind = 'corrigendum_doc' | 'primary_doc' | 'html_detail' | 'html_row' | 'manual';
export type DeadlineConfidence = 'high' | 'medium' | 'low';

/** Tie-break order (and badge priority) when two sources give the same deadline. */
const SOURCE_RANK: Record<DeadlineSourceKind, number> = {
  corrigendum_doc: 0,
  primary_doc: 1,
  html_detail: 2,
  html_row: 3,
  manual: 4
};

/** Days past both deadline and publish date after which a tender is closed beyond doubt (DL-12). */
export const LONG_PAST_DEADLINE_DAYS = 30;

const isDocumentSource = (s: DeadlineSourceKind) => s === 'corrigendum_doc' || s === 'primary_doc';

export interface DeadlineSignal {
  date: string | null | undefined;
  source: DeadlineSourceKind;
  confidence?: DeadlineConfidence | null;
  /** Set by the document extractor: strong enough to delete a tender on (rule I3). */
  canAutoExpire?: boolean;
  /** A corrigendum that cancels the tender. */
  cancelled?: boolean;
  /** Whether the parsed signal carried an explicit time rather than the synthetic 14:00 PKT default. */
  hasExplicitTime?: boolean;
}

export interface CanonicalDeadline {
  closingDate: string | null;
  source: DeadlineSourceKind | null;
  confidence: DeadlineConfidence | null;
  isExpired: boolean;
  /** The deadline moved later than the known one (log a corrigendum). */
  isExtension: boolean;
  /** Safe to auto-expire (delete) the tender: past, not under review, and well-sourced. */
  canAutoExpire: boolean;
  /** The operator must confirm (decision 1): a corrigendum moved the deadline earlier, or cancelled the tender. */
  needsReview: boolean;
  reviewReason: string | null;
  cancelled: boolean;
  /** Past its stated time but still on the deadline's PKT calendar day: never auto-expired yet. */
  withinDeadlineDay: boolean;
}

/**
 * Resolves one deadline from the known value and all new signals (docs/13 §2.3):
 *  1. Invalid/unparseable dates are dropped.
 *  2. A corrigendum document's date wins, even if earlier. Earlier → flagged for review, never
 *     auto-expired on that basis; a cancelling corrigendum is also flagged.
 *  3. Otherwise the latest valid date wins (I2). Exception: on the same PKT calendar day a
 *     document's time beats a listing's, because listing dates carry no real time (they default
 *     to 14:00).
 *  4. Ties go to the higher-ranked source (corrigendum > primary doc > detail page > row > manual).
 *  5. Auto-expire only when the winning date is past and came from a document the extractor
 *     marked trustworthy, or when there are no document signals at all (existing Rule B6).
 */
export function resolveCanonicalDeadline(
  known: {
    date: string | null | undefined;
    source?: DeadlineSourceKind | null;
    confidence?: DeadlineConfidence | null;
    hasExplicitTime?: boolean;
  } | null,
  signals: DeadlineSignal[],
  nowMs: number = Date.now(),
  /** The notice's stated publish date, which can corroborate a long-past deadline (DL-12). */
  publishDate?: string | null
): CanonicalDeadline {
  type Valid = {
    date: string;
    ms: number;
    source: DeadlineSourceKind;
    confidence: DeadlineConfidence | null;
    canAutoExpire: boolean;
    cancelled: boolean;
    hasExplicitTime: boolean;
  };
  const toValid = (s: DeadlineSignal): Valid | null => {
    const date = normalizeExtractedDate(s.date ?? null);
    return date
      ? {
          date,
          ms: new Date(date).getTime(),
          source: s.source,
          confidence: s.confidence ?? null,
          canAutoExpire: Boolean(s.canAutoExpire),
          cancelled: Boolean(s.cancelled),
          hasExplicitTime: s.hasExplicitTime ?? !isDefaultPktDeadlineTime(date)
        }
      : null;
  };

  const knownValid = known?.date
    ? toValid({
        date: known.date,
        source: known.source || 'html_row',
        confidence: known.confidence ?? null,
        canAutoExpire: false,
        hasExplicitTime: known.hasExplicitTime
      })
    : null;
  const valid = signals.map(toValid).filter((v): v is Valid => v !== null);
  const cancelled = signals.some(s => s.source === 'corrigendum_doc' && s.cancelled);
  const hasDocSignal = signals.some(s => isDocumentSource(s.source));

  const result: CanonicalDeadline = {
    closingDate: knownValid ? known!.date! : null,
    source: knownValid ? knownValid.source : null,
    confidence: knownValid ? knownValid.confidence : null,
    isExpired: false,
    isExtension: false,
    canAutoExpire: false,
    needsReview: false,
    reviewReason: null,
    cancelled,
    withinDeadlineDay: false
  };

  const corrigenda = valid.filter(v => v.source === 'corrigendum_doc').sort((a, b) => b.ms - a.ms);
  let winner: Valid | null = knownValid;

  if (!corrigenda.length && knownValid?.source === 'corrigendum_doc') {
    // A deadline already set by a corrigendum supersedes the original documents: reading the
    // original RFP afterwards must not restore its (now outdated) date. Only a newer corrigendum
    // can change it.
  } else if (corrigenda.length) {
    winner = corrigenda[0];
    if (knownValid && winner.ms < knownValid.ms && getPktDateKey(winner.date) !== getPktDateKey(knownValid.date)) {
      result.needsReview = true;
      result.reviewReason = `deadline_moved_earlier: ${formatClosingDate(knownValid.date)} → ${formatClosingDate(winner.date)}`;
    }
  } else {
    for (const cand of valid) {
      if (!winner) {
        winner = cand;
        continue;
      }
      const sameDay = getPktDateKey(cand.date) === getPktDateKey(winner.date);
      if (sameDay && isDocumentSource(cand.source) !== isDocumentSource(winner.source)) {
        if (isDocumentSource(cand.source)) {
          if (cand.hasExplicitTime || !winner.hasExplicitTime) winner = cand;
        } else if (!winner.hasExplicitTime && cand.hasExplicitTime) {
          winner = cand;
        }
        continue;
      }
      if (cand.ms > winner.ms || (cand.ms === winner.ms && SOURCE_RANK[cand.source] < SOURCE_RANK[winner.source])) {
        winner = cand;
      }
    }
  }

  if (cancelled) {
    result.needsReview = true;
    result.reviewReason = 'corrigendum_cancelled: a corrigendum says this tender was cancelled or withdrawn';
  }

  if (winner) {
    result.closingDate = winner === knownValid ? known!.date! : winner.date;
    result.source = winner.source;
    result.confidence = winner.confidence;
    result.isExpired = winner.ms < nowMs;
    // D7-16: a deadline more than a year ahead (an RFQ "2027-12-25") is stored but flagged for a look.
    if (!result.needsReview && winner.ms > nowMs + 366 * 86_400_000) {
      result.needsReview = true;
      result.reviewReason = `implausible_future_deadline: the closing date ${formatClosingDate(winner.date)} is more than a year away, please check it`;
    }
    result.isExtension = Boolean(
      knownValid &&
      winner !== knownValid &&
      winner.ms > knownValid.ms &&
      getPktDateKey(winner.date) !== getPktDateKey(knownValid.date)
    );
    const wellSourced = isDocumentSource(winner.source) ? winner.canAutoExpire : !hasDocSignal;
    // Never auto-expire during the deadline's own PKT day: deadline times read from text are the
    // least reliable part ("1100 hrs" was once read as midnight), so wait until the day is over
    // (docs/16 A8). The tender is still shown as closed once its stated time has passed.
    result.withinDeadlineDay = result.isExpired && nowMs <= endOfPktDayMs(winner.date);
    // DL-12: a deadline and a stated publish date both over LONG_PAST_DEADLINE_DAYS old agree the
    // notice is closed, so a low-confidence read no longer keeps it alive for review.
    const longPastMs = nowMs - LONG_PAST_DEADLINE_DAYS * 86_400_000;
    const longPast = winner.ms < longPastMs && Boolean(publishDate) && new Date(publishDate!).getTime() < longPastMs;
    result.canAutoExpire =
      result.isExpired && !result.withinDeadlineDay && !result.needsReview && (wellSourced || longPast);
  }
  return result;
}

/**
 * Extracts and disambiguates publish dates vs closing dates using labels and chronological sorting (Bug B7)
 */
/**
 * Words that, inside a closing-type label, mean the date is about something else:
 * "Submission of queries", "Last date of sale", "Last updated", "Due date for pre-bid…" (docs/16 A7).
 */
const NON_CLOSING_LABEL =
  /quer(?:y|ies)|clarif|pre[-\s]?bid|\bsale\b|purchas|issu|opening|validity|meeting|updated|modified|posted|published/i;

export interface ExtractDatesOptions {
  /**
   * What a lone date with no label means. 'auto' (default): a future date is the closing date and
   * a past/today date is the publish date, because a publication date is never in the future and
   * an open tender's deadline always is (docs/16 A6).
   */
  singleDate?: 'auto' | 'closing' | 'publish';
  nowMs?: number;
}

export function extractDatesFromText(
  rowText: string,
  options: ExtractDatesOptions = {}
): { publishDate: string | null; closingDate: string | null } {
  const nowMs = options.nowMs ?? Date.now();
  // 1. Look for explicit labels (including "Dead Line" with space used on BPPRA ePPS). Every
  // labelled match is considered; labels about queries, sale, pre-bid etc. are ignored and the
  // latest remaining closing-type date wins.
  const closingLabelRegex = new RegExp(
    `\\b(closing|submission|dead\\s*line|due|last)((?:[\\s\\w]{0,20}?)(?:[:\\s-]))\\s*(${DATE_CANDIDATE_PATTERN})`,
    'gi'
  );
  const publishLabelRegex = new RegExp(
    `(?:publish(?:ed)?|posted|advertised|issue(?:d)?|opening|create(?:d)?|creation)(?:[\\s\\w]{0,20}?)(?:[:\\s-])\\s*(${DATE_CANDIDATE_PATTERN})`,
    'i'
  );

  const publishMatch = rowText.match(publishLabelRegex);
  const publishDate: string | null = publishMatch ? parseDateString(publishMatch[1]) : null;

  let closingDate: string | null = null;
  const nonClosingDates = new Set<string>();
  for (const m of rowText.matchAll(closingLabelRegex)) {
    const labelText = `${m[1]}${m[2]}`;
    const parsed = parseDateString(m[3]);
    if (NON_CLOSING_LABEL.test(labelText)) {
      if (parsed) nonClosingDates.add(parsed);
      continue;
    }
    if (parsed && (!closingDate || new Date(parsed).getTime() > new Date(closingDate).getTime())) {
      closingDate = parsed;
    }
  }

  if (closingDate) {
    return { publishDate, closingDate };
  }

  // Track explicitly non-closing labelled dates (e.g. "Pre-bid meeting: 15 Dec 2026", "Query deadline: ...")
  const nonClosingExplicitRegex = new RegExp(
    `(?:quer(?:y|ies)|clarif|pre[-\\s]?bid|\\bsale\\b|purchas|validity|meeting|updated|modified)(?:[\\s\\w&-]{0,25}?)(?:[:\\s-])\\s*(${DATE_CANDIDATE_PATTERN})`,
    'gi'
  );
  for (const m of rowText.matchAll(nonClosingExplicitRegex)) {
    const parsed = parseDateString(m[1]);
    if (parsed) nonClosingDates.add(parsed);
  }

  // 2. If no explicit closing label found, extract all candidate dates
  const globalDateRegex = new RegExp(DATE_CANDIDATE_PATTERN, 'gi');
  const matches = rowText.match(globalDateRegex) || [];
  const parsedDates: string[] = [];
  for (const m of matches) {
    const p = parseDateString(m);
    if (p && !parsedDates.includes(p)) {
      parsedDates.push(p);
    }
  }

  if (parsedDates.length === 1) {
    if (publishMatch && publishDate === parsedDates[0]) {
      return { publishDate, closingDate: null };
    }
    if (nonClosingDates.has(parsedDates[0])) {
      return { publishDate, closingDate: null };
    }
    const mode = options.singleDate ?? 'auto';
    const isFuture = new Date(parsedDates[0]).getTime() > nowMs;
    if (mode === 'closing' || (mode === 'auto' && isFuture)) {
      return { publishDate: null, closingDate: parsedDates[0] };
    }
    return { publishDate: parsedDates[0], closingDate: null };
  }

  if (parsedDates.length >= 2) {
    parsedDates.sort((a, b) => new Date(a).getTime() - new Date(b).getTime());
    return {
      publishDate: publishDate || parsedDates[0],
      closingDate: parsedDates[parsedDates.length - 1]
    };
  }

  return { publishDate: null, closingDate: null };
}
