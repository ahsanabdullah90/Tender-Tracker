import { describe, it, expect } from 'vitest';
import { parseDateString, formatClosingDate, extractDatesFromText } from '../../src/server/domain/dateParser.js';
import {
  isPlausibleTenderYear,
  normalizeExtractedDate,
  parseDateWithPrecision,
  isDefaultPktDeadlineTime
} from '../../src/server/domain/dateParser.js';
import {
  combineDateAndTimeWithPrecision,
  findSubmissionDeadlinesWithPrecision
} from '../../src/server/services/documentFieldExtractor.js';

describe('parseDateString - Pakistani Procurement Date Formats', () => {
  it('parses standard DD/MM/YYYY and DD-MM-YYYY formats', () => {
    const res1 = parseDateString('15/11/2026');
    expect(res1).toBeDefined();
    expect(res1).toContain('2026-11-15');

    const res2 = parseDateString('15-11-2026');
    expect(res2).toBeDefined();
    expect(res2).toContain('2026-11-15');
  });

  it('handles two-digit years (e.g. 05/04/26 -> 2026)', () => {
    const res = parseDateString('05/04/26');
    expect(res).toBeDefined();
    expect(res).toContain('2026-04-05');
  });

  it('treats 1/2/2026 as 1 February, NOT 2 January', () => {
    const res = parseDateString('1/2/2026');
    expect(res).toBeDefined();
    expect(res).toContain('2026-02-01');
  });

  it('handles times in 12-hour and 24-hour formats', () => {
    const resWithTime = parseDateString('15/11/2026 16:30');
    expect(resWithTime).toBeDefined();
    // 16:30 PKT (+05:00) is 11:30 UTC
    expect(resWithTime).toContain('2026-11-15T11:30:00.000Z');

    const resMorning = parseDateString('15/11/2026 09:15:30');
    expect(resMorning).toBeDefined();
    // 09:15:30 PKT is 04:15:30 UTC
    expect(resMorning).toContain('2026-11-15T04:15:30.000Z');
  });

  it('defaults closing time to 14:00 PKT (09:00 UTC) when time is omitted', () => {
    const res = parseDateString('15/11/2026');
    expect(res).toContain('2026-11-15T09:00:00.000Z');
  });

  it('parses named month formats (15 Nov 2026, 15-November-2026, 30 Oct, 2026, Month DD, YYYY, ordinals)', () => {
    const resShort = parseDateString('15 Nov 2026');
    expect(resShort).toBeDefined();
    expect(resShort).toContain('2026-11-15');

    const resLong = parseDateString('15-November-2026 15:00');
    expect(resLong).toBeDefined();
    expect(resLong).toContain('2026-11-15T10:00:00.000Z');

    const resComma = parseDateString('30 Oct, 2026');
    expect(resComma).toContain('2026-10-30');

    const resMonthFirst = parseDateString('September 25, 2026');
    expect(resMonthFirst).toContain('2026-09-25');

    const resMonthFirstShort = parseDateString('Aug 17, 2026');
    expect(resMonthFirstShort).toContain('2026-08-17');

    const resOrdinal = parseDateString('Jun 30th 2026');
    expect(resOrdinal).toContain('2026-06-30');

    const resMonthFirstTwoDigitYear = parseDateString('Oct 10, 26 15:30:00');
    expect(resMonthFirstTwoDigitYear).toContain('2026-10-10');

    expect(parseDateString('Feb 31, 2026')).toBeNull();
  });

  it('reads run-together fallback dates (28July2026) as PKT midnight on any host time zone', () => {
    expect(parseDateString('28July2026')).toBe('2026-07-27T19:00:00.000Z');
  });

  it('parses ISO format YYYY-MM-DD and with T', () => {
    const res = parseDateString('2026-11-15');
    expect(res).toBeDefined();
    expect(res).toContain('2026-11-15');

    const resT = parseDateString('2026-11-15T14:00:00');
    expect(resT).toBeDefined();
    expect(resT).toContain('2026-11-15');
  });

  it('rejects impossible dates (31/02/2026, 32/01/2026, month 13)', () => {
    expect(parseDateString('31/02/2026')).toBeNull();
    expect(parseDateString('32/01/2026')).toBeNull();
    expect(parseDateString('15/13/2026')).toBeNull();
    expect(parseDateString('31/04/2026')).toBeNull(); // April has 30 days
  });

  it('rejects invalid or empty date text, text noise, and Not Available', () => {
    expect(parseDateString('')).toBeNull();
    expect(parseDateString('   ')).toBeNull();
    expect(parseDateString('Not Available')).toBeNull();
    expect(parseDateString('N/A')).toBeNull();
    expect(parseDateString('none')).toBeNull();
    expect(parseDateString('random text noise')).toBeNull();
    expect(parseDateString('null')).toBeNull();
  });

  it('handles fallback standard dates if valid and containing digits', () => {
    const fallback = parseDateString('Sun Nov 15 2026 14:00:00 GMT+0500');
    expect(fallback).toBeDefined();
    expect(fallback).toContain('2026-11-15');
  });
});

describe('formatClosingDate', () => {
  it('returns "Not Available" for null, undefined, or invalid ISO strings', () => {
    expect(formatClosingDate(null)).toBe('Not Available');
    expect(formatClosingDate('')).toBe('Not Available');
    expect(formatClosingDate('invalid-iso-date')).toBe('Not Available');
  });

  it('formats valid ISO dates with 12-hour clock and PKT suffix', () => {
    const formatted = formatClosingDate('2026-11-15T06:30:00.000Z');
    expect(formatted).toBe('15 Nov 2026, 11:30 AM PKT');
  });

  it('says "time not stated" instead of inventing 02:00 PM for date-only deadlines (D1-3, D7-6)', () => {
    expect(formatClosingDate('2026-11-15T09:00:00.000Z')).toBe('15 Nov 2026 (time not stated)');
    expect(formatClosingDate('2026-11-15')).toBe('15 Nov 2026 (time not stated)');
    expect(formatClosingDate(parseDateString('15-11-2026'))).toBe('15 Nov 2026 (time not stated)');
  });
});

describe('Time written the way notices write it (D1-1, D1-2)', () => {
  const pkt = (s: string) => parseDateWithPrecision(s)?.iso;

  it('reads dotted and spaced P.M./A.M. as real meridiems', () => {
    expect(pkt('20-12-2026 02:30 P.M.')).toBe('2026-12-20T09:30:00.000Z');
    expect(pkt('20-12-2026 11:00 a.m.')).toBe('2026-12-20T06:00:00.000Z');
    expect(pkt('20-12-2026 2:30 pm')).toBe('2026-12-20T09:30:00.000Z');
  });

  it('reads at/by connectors, brackets, dots in the time and weekday words', () => {
    expect(pkt('20-12-2026 at 11:00 AM')).toBe('2026-12-20T06:00:00.000Z');
    expect(pkt('20 December 2026 by 03:30 PM')).toBe('2026-12-20T10:30:00.000Z');
    expect(pkt('20-12-2026 (11:00 AM)')).toBe('2026-12-20T06:00:00.000Z');
    expect(pkt('20-12-2026 11.00 AM')).toBe('2026-12-20T06:00:00.000Z');
    expect(pkt('20-12-2026 (Sunday) 11:00 AM')).toBe('2026-12-20T06:00:00.000Z');
  });

  it('reads a time written before the date and military hours', () => {
    expect(pkt('11:00 AM on 20-12-2026')).toBe('2026-12-20T06:00:00.000Z');
    expect(pkt('20-12-2026 1100 hours')).toBe('2026-12-20T06:00:00.000Z');
  });
});

describe('extractDatesFromText', () => {
  it('extracts publishDate from Create Date / Creation labels', () => {
    const res1 = extractDatesFromText('Create Date October 22, 2025 Last Updated October 22, 2025');
    expect(res1.publishDate).toContain('2025-10-22');

    const res2 = extractDatesFromText('Create Date: 15/11/2026 Submission Deadline: 30/11/2026');
    expect(res2.publishDate).toContain('2026-11-15');
    expect(res2.closingDate).toContain('2026-11-30');

    const res3 = extractDatesFromText('Creation Date: 05-Oct-2025 Due Date: 20-Oct-2025');
    expect(res3.publishDate).toContain('2025-10-05');
    expect(res3.closingDate).toContain('2025-10-20');
  });
});

describe('Extracted date normalization (audit finding 1)', () => {
  it('does not shift explicit-offset ISO timestamps by the PKT offset', () => {
    expect(parseDateString('2026-12-20T10:00:00Z')).toBe('2026-12-20T10:00:00.000Z');
    expect(parseDateString('2026-12-20T10:00:00.000Z')).toBe('2026-12-20T10:00:00.000Z');
    expect(parseDateString('2026-12-20T15:00:00+05:00')).toBe('2026-12-20T10:00:00.000Z');
    // Round-tripping a stored value is now idempotent
    const once = parseDateString('20/12/2026 15:00')!;
    expect(parseDateString(once)).toBe(once);
  });

  it('normalizes OCR dates and rejects unparseable model output', () => {
    expect(normalizeExtractedDate('2026-12-20T15:00:00+05:00')).toBe('2026-12-20T10:00:00.000Z');
    expect(normalizeExtractedDate('20/12/2026')).toBe('2026-12-20T09:00:00.000Z');
    expect(normalizeExtractedDate('next Friday')).toBeNull();
    expect(normalizeExtractedDate('Not Available')).toBeNull();
    expect(normalizeExtractedDate('')).toBeNull();
    expect(normalizeExtractedDate(null)).toBeNull();
  });
});

import { resolveCanonicalDeadline, inferPublishDateFromUrl } from '../../src/server/domain/dateParser.js';

describe('resolveCanonicalDeadline (Phase 2.3)', () => {
  const NOW = Date.parse('2026-11-10T09:00:00.000Z');
  const iso = (s: string) => new Date(s).toISOString();

  it('later deadline wins: an old attachment cannot pull an extended listing date backwards', () => {
    const r = resolveCanonicalDeadline(
      { date: iso('2026-12-01T14:00:00+05:00'), source: 'html_row' },
      [{ date: iso('2026-10-01T11:00:00+05:00'), source: 'primary_doc', confidence: 'high', canAutoExpire: true }],
      NOW
    );
    expect(r.closingDate).toBe(iso('2026-12-01T14:00:00+05:00'));
    expect(r.source).toBe('html_row');
    expect(r.isExpired).toBe(false);
    expect(r.canAutoExpire).toBe(false);
  });

  it('DL-12: a low-confidence deadline expires when it and the publish date are both over 30 days old', () => {
    const doc = { date: iso('2023-06-16T10:30:00+05:00'), source: 'primary_doc' as const, confidence: 'low' as const };
    const old = resolveCanonicalDeadline(null, [doc], NOW, iso('2023-06-02T10:00:00+05:00'));
    expect(old.canAutoExpire).toBe(true);
    // A fresh publish date contradicts the old deadline: keep it for review.
    expect(resolveCanonicalDeadline(null, [doc], NOW, iso('2026-11-01T10:00:00+05:00')).canAutoExpire).toBe(false);
    expect(resolveCanonicalDeadline(null, [doc], NOW).canAutoExpire).toBe(false);
    // A deadline only a few days past still waits for review.
    const recent = { ...doc, date: iso('2026-11-05T10:30:00+05:00') };
    expect(resolveCanonicalDeadline(null, [recent], NOW, iso('2023-06-02T10:00:00+05:00')).canAutoExpire).toBe(false);
  });

  it('on the same day, the document time beats the listing default time', () => {
    const r = resolveCanonicalDeadline(
      { date: iso('2026-11-20T14:00:00+05:00'), source: 'html_row' },
      [{ date: iso('2026-11-20T11:00:00+05:00'), source: 'primary_doc', confidence: 'high', canAutoExpire: true }],
      NOW
    );
    expect(r.closingDate).toBe(iso('2026-11-20T11:00:00+05:00'));
    expect(r.source).toBe('primary_doc');
    expect(r.isExtension).toBe(false);
    expect(r.needsReview).toBe(false);
  });

  it('a later document date is an extension', () => {
    const r = resolveCanonicalDeadline(
      { date: iso('2026-11-20T14:00:00+05:00'), source: 'html_row' },
      [{ date: iso('2026-12-05T11:00:00+05:00'), source: 'primary_doc', confidence: 'high' }],
      NOW
    );
    expect(r.isExtension).toBe(true);
    expect(r.source).toBe('primary_doc');
  });

  it('a corrigendum moving the deadline earlier wins but is flagged for review, never auto-expired', () => {
    const r = resolveCanonicalDeadline(
      { date: iso('2026-12-15T14:00:00+05:00'), source: 'html_row' },
      [{ date: iso('2026-11-05T11:00:00+05:00'), source: 'corrigendum_doc', confidence: 'high', canAutoExpire: true }],
      NOW
    );
    expect(r.closingDate).toBe(iso('2026-11-05T11:00:00+05:00'));
    expect(r.source).toBe('corrigendum_doc');
    expect(r.isExpired).toBe(true);
    expect(r.needsReview).toBe(true);
    expect(r.reviewReason).toMatch(/^deadline_moved_earlier: 15 Dec 2026/);
    expect(r.canAutoExpire).toBe(false);
  });

  it('a cancelling corrigendum is flagged for review', () => {
    const r = resolveCanonicalDeadline(
      { date: iso('2026-12-15T14:00:00+05:00'), source: 'html_row' },
      [{ date: null, source: 'corrigendum_doc', cancelled: true }],
      NOW
    );
    expect(r.cancelled).toBe(true);
    expect(r.needsReview).toBe(true);
    expect(r.closingDate).toBe(iso('2026-12-15T14:00:00+05:00'));
  });

  it('auto-expires only on a trustworthy document date, or a past listing date with no documents', () => {
    const docOnlyMedium = resolveCanonicalDeadline(
      null,
      [{ date: iso('2026-10-01T11:00:00+05:00'), source: 'primary_doc', confidence: 'medium', canAutoExpire: false }],
      NOW
    );
    expect(docOnlyMedium.isExpired).toBe(true);
    expect(docOnlyMedium.canAutoExpire).toBe(false);

    const docHigh = resolveCanonicalDeadline(
      null,
      [{ date: iso('2026-10-01T11:00:00+05:00'), source: 'primary_doc', confidence: 'high', canAutoExpire: true }],
      NOW
    );
    expect(docHigh.canAutoExpire).toBe(true);

    const rowOnly = resolveCanonicalDeadline({ date: iso('2026-10-01T14:00:00+05:00'), source: 'html_row' }, [], NOW);
    expect(rowOnly.canAutoExpire).toBe(true);
  });

  it('drops unparseable signals and breaks ties by source rank', () => {
    const same = iso('2026-12-01T11:00:00+05:00');
    const r = resolveCanonicalDeadline(
      null,
      [
        { date: 'garbage', source: 'corrigendum_doc' },
        { date: same, source: 'html_detail' },
        { date: same, source: 'primary_doc', confidence: 'high' }
      ],
      NOW
    );
    expect(r.source).toBe('primary_doc');
    expect(r.closingDate).toBe(same);
  });
});

describe('inferPublishDateFromUrl (Phase 2.4)', () => {
  it('returns the last day of a CMS upload month and ignores coarse or dateless URLs', () => {
    expect(inferPublishDateFromUrl('https://techdestination.com/wp-content/uploads/2025/10/RFP.pdf')).toBe(
      '2025-10-31'
    );
    expect(inferPublishDateFromUrl('https://x.gov.pk/wp-content/uploads/2024/02/a.pdf')).toBe('2024-02-29');
    expect(inferPublishDateFromUrl('https://x.gov.pk/tenders/2025/a.pdf')).toBeNull();
    expect(inferPublishDateFromUrl('https://fde.gov.pk/download/rfp?wpdmdl=1234')).toBeNull();
    expect(inferPublishDateFromUrl(undefined)).toBeNull();
  });
});

describe('resolveCanonicalDeadline: corrigendum supersedes the original', () => {
  it('a later date from the original RFP does not override a deadline set by a corrigendum', () => {
    const NOW = Date.parse('2026-11-10T09:00:00.000Z');
    const corrDate = new Date('2026-11-20T11:00:00+05:00').toISOString();
    const r = resolveCanonicalDeadline(
      { date: corrDate, source: 'corrigendum_doc', confidence: 'high' },
      [
        {
          date: new Date('2026-12-05T11:00:00+05:00').toISOString(),
          source: 'primary_doc',
          confidence: 'high',
          canAutoExpire: true
        }
      ],
      NOW
    );
    expect(r.closingDate).toBe(corrDate);
    expect(r.source).toBe('corrigendum_doc');
    expect(r.isExtension).toBe(false);
  });
});

describe('A11 & isPlausibleTenderYear', () => {
  it('validates plausible tender years (2010 through current + 5)', () => {
    const simulatedNow = new Date('2026-11-10T00:00:00Z');
    expect(isPlausibleTenderYear(2010, simulatedNow)).toBe(true);
    expect(isPlausibleTenderYear(2019, simulatedNow)).toBe(true);
    expect(isPlausibleTenderYear(2026, simulatedNow)).toBe(true);
    expect(isPlausibleTenderYear(2031, simulatedNow)).toBe(true);

    expect(isPlausibleTenderYear(2009, simulatedNow)).toBe(false);
    expect(isPlausibleTenderYear(2001, simulatedNow)).toBe(false);
    expect(isPlausibleTenderYear(2032, simulatedNow)).toBe(false);
    expect(isPlausibleTenderYear(1995, simulatedNow)).toBe(false);
  });

  it('parses military time (e.g. 1100 hrs -> 11:00 PKT) and rejects implausible years in parseDateString (DL-9, A8, A11)', () => {
    // 1100 hrs PKT (+05:00) is 06:00:00 UTC
    const militaryDmy = parseDateString('15/11/2026 1100 hrs');
    expect(militaryDmy).toContain('2026-11-15T06:00:00.000Z');

    const militaryNamed = parseDateString('15 Nov 2026 1100 hours');
    expect(militaryNamed).toContain('2026-11-15T06:00:00.000Z');

    // Years < 2010 or > current + 5 rejected
    expect(parseDateString('15/11/2005')).toBeNull();
    expect(parseDateString('15/11/2009')).toBeNull();
    expect(parseDateString('15/11/2035')).toBeNull();
  });

  it('rejects short numbers, lot labels, and yearless dates that previously parsed as year 2001 (A11)', () => {
    expect(parseDateString('12')).toBeNull();
    expect(parseDateString('Lot 3')).toBeNull();
    expect(parseDateString('Jun 15')).toBeNull();
    expect(parseDateString('15 June')).toBeNull();
  });

  it('normalizeExtractedDate rejects implausible years', () => {
    expect(normalizeExtractedDate('2001-11-30T19:00:00Z')).toBeNull();
    expect(normalizeExtractedDate('1999-05-10')).toBeNull();
    expect(normalizeExtractedDate('2035-01-01')).toBeNull();
    expect(normalizeExtractedDate('2026-12-15T10:00:00.000Z')).toBe('2026-12-15T10:00:00.000Z');
  });
});

describe('A6 & A7 extractDatesFromText logic', () => {
  const simulatedNowMs = Date.parse('2026-11-10T09:00:00.000Z');

  it('lone unlabeled date: future becomes closing date, past/today becomes publish date (A6)', () => {
    // Past date (Nov 01, 2026 vs Nov 10, 2026 simulated now)
    const pastText = 'hybrid solar system Jang November 01, 2026 Details';
    const pastRes = extractDatesFromText(pastText, { nowMs: simulatedNowMs });
    expect(pastRes.publishDate).toContain('2026-11-01');
    expect(pastRes.closingDate).toBeNull();

    // Future date (Nov 25, 2026 vs Nov 10, 2026 simulated now)
    const futureText = 'hybrid solar system Jang November 25, 2026 Details';
    const futureRes = extractDatesFromText(futureText, { nowMs: simulatedNowMs });
    expect(futureRes.publishDate).toBeNull();
    expect(futureRes.closingDate).toContain('2026-11-25');
  });

  it('ignores query, clarification, pre-bid, sale, and opening dates, and picks latest labelled closing date (A7)', () => {
    const text1 = 'Submission of queries: 01-12-2026 Closing date: 20-12-2026';
    const res1 = extractDatesFromText(text1, { nowMs: simulatedNowMs });
    expect(res1.closingDate).toContain('2026-12-20');

    const text2 = 'Pre-bid meeting: 05-12-2026 Last date of submission: 25-12-2026';
    const res2 = extractDatesFromText(text2, { nowMs: simulatedNowMs });
    expect(res2.closingDate).toContain('2026-12-25');

    const text3 = 'Sale of tender documents: 10-12-2026 Opening date: 28-12-2026 Due date: 28-12-2026';
    const res3 = extractDatesFromText(text3, { nowMs: simulatedNowMs });
    expect(res3.closingDate).toContain('2026-12-28');
  });

  it('parses superscript-spaced ordinal dates (e.g. "Nov 20 th, 2026", "20 th November 2026", "3 rd Dec 2026")', () => {
    expect(parseDateString('Nov 20 th, 2026')).toBe('2026-11-20T09:00:00.000Z');
    expect(parseDateString('20 th November 2026 03:00 PM')).toBe('2026-11-20T10:00:00.000Z');
    expect(parseDateString('3 rd Dec, 2026')).toBe('2026-12-03T09:00:00.000Z');

    const extracted = extractDatesFromText('Last submission date: Nov 20 th, 2026', { nowMs: simulatedNowMs });
    expect(extracted.closingDate).toBe('2026-11-20T09:00:00.000Z');
  });

  it('preserves AM/PM & HHMM hrs, parses YYYY/MM/DD, rejects bare years/Feb 31, and never promotes NON_CLOSING_LABEL future dates (AUD-012)', () => {
    expect(parseDateString('2026-12-15 03:00 PM')).toBe('2026-12-15T10:00:00.000Z');
    expect(parseDateString('2026-02-31T10:00:00Z')).toBeNull();
    expect(parseDateString('2026')).toBeNull();

    const amPm = extractDatesFromText('Submission deadline: 20-12-2026 03:00 PM', { nowMs: simulatedNowMs });
    expect(amPm.closingDate).toBe('2026-12-20T10:00:00.000Z');

    const hrs = extractDatesFromText('Closing date: 20-12-2026 1100 hrs', { nowMs: simulatedNowMs });
    expect(hrs.closingDate).toBe('2026-12-20T06:00:00.000Z');

    const slashYmd = extractDatesFromText('Closing date: 2026/12/20', { nowMs: simulatedNowMs });
    expect(slashYmd.closingDate).toBe('2026-12-20T09:00:00.000Z');

    const preBidOnly = extractDatesFromText('Pre-bid meeting: 20-12-2026', { nowMs: simulatedNowMs });
    expect(preBidOnly.closingDate).toBeNull();

    const queryOnly = extractDatesFromText('Last date for submission of queries: 20-12-2026', {
      nowMs: simulatedNowMs
    });
    expect(queryOnly.closingDate).toBeNull();
  });

  it('preserves an explicit same-day listing time (11:00 AM) when a document only has a date (14:00 default)', () => {
    expect(parseDateWithPrecision('2026-12-22T11:00:00')).toEqual({
      iso: '2026-12-22T06:00:00.000Z',
      hasExplicitTime: true
    });
    expect(parseDateWithPrecision('22-12-2026')).toEqual({
      iso: '2026-12-22T09:00:00.000Z',
      hasExplicitTime: false
    });
    expect(isDefaultPktDeadlineTime('2026-12-22T09:00:00.000Z')).toBe(true);
    expect(isDefaultPktDeadlineTime('2026-12-22T06:00:00.000Z')).toBe(false);

    // Date-only document (default 14:00 PKT) must NOT overwrite explicit 11:00 AM PKT listing time
    const preserved = resolveCanonicalDeadline(
      { date: '2026-12-22T06:00:00.000Z', source: 'html_row', hasExplicitTime: true },
      [{ date: '2026-12-22T09:00:00.000Z', source: 'primary_doc', confidence: 'high', hasExplicitTime: false }],
      Date.parse('2026-12-14T00:00:00Z')
    );
    expect(preserved.closingDate).toBe('2026-12-22T06:00:00.000Z');

    // Explicit document time (11:00 AM PKT) still overrides a date-only listing (14:00 PKT default)
    const upgraded = resolveCanonicalDeadline(
      { date: '2026-12-22T09:00:00.000Z', source: 'html_row', hasExplicitTime: false },
      [{ date: '2026-12-22T06:00:00.000Z', source: 'primary_doc', confidence: 'high', hasExplicitTime: true }],
      Date.parse('2026-12-14T00:00:00Z')
    );
    expect(upgraded.closingDate).toBe('2026-12-22T06:00:00.000Z');
    expect(upgraded.source).toBe('primary_doc');

    expect(combineDateAndTimeWithPrecision('22-12-2026', 'before closing')).toEqual({
      iso: '2026-12-22T09:00:00.000Z',
      hasExplicitTime: false
    });
    expect(findSubmissionDeadlinesWithPrecision('Closing date: 22-12-2026')).toEqual([
      { iso: '2026-12-22T09:00:00.000Z', hasExplicitTime: false }
    ]);
  });
});
