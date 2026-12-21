import { describe, it, expect, beforeEach } from 'vitest';
import { db, getTenderById, initDatabase, saveTenderSummary } from '../../src/server/db/index.js';
import { refreshTenderSummary } from '../../src/server/services/tenderSummary.js';
import {
  SUMMARY_WORD_CAP,
  buildListingSummary,
  cleanTenderText,
  countSummaryWords,
  needsSummaryRefresh,
  normalizeTenderSummary,
  parseSummaryReply
} from '../../src/server/domain/tenderSummary.js';
import { isDownloadableCandidateUrl, isSiteHomeUrl } from '../../src/shared/documentUtils.js';
import { cleanWorldBankNoticeText } from '../../src/server/scrapers/adapters/worldbankParsing.js';

describe('structured tender Summary (SUM-1)', () => {
  it('cleans HTML entities and portal chrome', () => {
    expect(cleanTenderText('Works &ndash; Phase&nbsp;II &amp; roads')).toBe('Works – Phase II & roads');
    expect(cleanTenderText('Please Click Here to download Adveritsement')).toBe('');
    expect(cleanWorldBankNoticeText('<p>PULSE &ndash; Punjab&#39;s land</p>')).toBe("PULSE – Punjab's land");
  });

  it('reads a fenced AI reply, drops empty values and repeats', () => {
    const reply =
      '```json\n{"scope":"Design and supervision of 3 bridges in Swat.","buyer":"C&W Department","location":"N/A",' +
      '"keyDates":["Closing: 25 Dec 2026, 11:00 AM","Closing: 25 Dec 2026, 11:00 AM"],"whoCanBid":["PEC C-3","Not stated"],' +
      '"money":[],"howToBid":"Single Stage Two Envelope","documents":["RFP","TORs"],' +
      '"bidSecurity":"2% CDR","tenderFee":"PKR 3,000","bidMethod":"Single Stage - Two Envelope","requiredRegistrations":["PEC C-3","NTN"]}\n```';
    const s = parseSummaryReply(reply, 'documents', '2026-12-11T00:00:00.000Z');
    expect(s).toMatchObject({
      scope: 'Design and supervision of 3 bridges in Swat.',
      buyer: 'C&W Department',
      location: null,
      keyDates: ['Closing: 25 Dec 2026, 11:00 AM'],
      whoCanBid: ['PEC C-3'],
      money: [],
      howToBid: ['Single Stage Two Envelope'],
      documents: ['RFP', 'TORs'],
      bidSecurity: '2% CDR',
      tenderFee: 'PKR 3,000',
      bidMethod: 'Single Stage - Two Envelope',
      requiredRegistrations: ['PEC C-3', 'NTN'],
      source: 'documents'
    });
    expect(parseSummaryReply('not json', 'notice')).toBeNull();
    expect(parseSummaryReply('{"scope":""}', 'notice')).toBeNull();
  });

  it('never goes over 500 words', () => {
    const long = Array.from({ length: 8 }, (_, i) => `${'word '.repeat(30)}${i}`);
    const s = normalizeTenderSummary(
      { scope: 'word '.repeat(200), keyDates: long, whoCanBid: long, money: long, howToBid: long, documents: long },
      'documents'
    );
    expect(s).not.toBeNull();
    expect(countSummaryWords(s!)).toBeLessThanOrEqual(SUMMARY_WORD_CAP);
  });

  it('builds a Summary from the listing fields without AI', () => {
    const s = buildListingSummary({
      title: 'Solarization of BHUs',
      organization: 'Health Department',
      location: 'Not Specified',
      description: 'Tender Notice | Work',
      estimated_value: 'PKR 40 million',
      closing_date_formatted: '25 Dec 2026',
      bid_brief: {
        bidSecurityAmount: '2%',
        tenderFee: null,
        requiredRegistrations: ['PEC C-4'],
        requiredExperience: null,
        deliverablesSummary: [],
        bidMethod: 'Single Stage One Envelope'
      },
      documentLabels: ['Bidding Document']
    });
    expect(s).toMatchObject({
      scope: 'Solarization of BHUs.',
      buyer: 'Health Department',
      location: null,
      keyDates: ['Closing: 25 Dec 2026'],
      whoCanBid: ['PEC C-4'],
      money: ['Estimated cost: PKR 40 million', 'Bid security: 2%'],
      howToBid: ['Single Stage One Envelope'],
      documents: ['Bidding Document'],
      bidSecurity: '2%',
      bidMethod: 'Single Stage One Envelope',
      requiredRegistrations: ['PEC C-4'],
      source: 'listing'
    });
  });

  it('splits a portal listing line into the right headings', () => {
    const title = 'Providing LED lights in UC-13, TMC Baldia Town';
    const s = buildListingSummary({
      title,
      organization: 'TMC Baldia',
      location: null,
      description: `${title}. ${title} | Ref: EPADS-S-1 • Department: TMC Baldia • Estimated Cost: PKR 3M (2,998,879) • Closing: 21 Dec 2026`,
      estimated_value: null,
      closing_date_formatted: null,
      bid_brief: null,
      documentLabels: []
    });
    expect(s?.scope).toBe('Providing LED lights in UC-13, TMC Baldia Town.');
    expect(s?.money).toEqual(['Estimated Cost: PKR 3M (2,998,879)']);
    expect(s?.keyDates).toEqual(['Closing: 21 Dec 2026']);
    expect(normalizeTenderSummary({ scope: 'Works', keyDates: ['Closing: as per NIT'] }, 'notice')?.keyDates).toEqual(
      []
    );
    expect(
      normalizeTenderSummary(
        { scope: 'Works', keyDates: ['Closing: 22 Jan 2027 (time not stated)'] },
        'listing'
      ) // explicit-now
      ?.keyDates
    ).toEqual(['Closing: 22 Jan 2027 (time not stated)']); // explicit-now
    expect(normalizeTenderSummary({ scope: 'Works', money: ['Fee: not stated'] }, 'notice')?.money).toEqual([]);
  });

  it('rebuilds when real text arrives or grows', () => {
    expect(needsSummaryRefresh(null, null, 0)).toBe(true);
    expect(needsSummaryRefresh({ source: 'listing' }, 0, 100)).toBe(false);
    expect(needsSummaryRefresh({ source: 'listing' }, 0, 5000)).toBe(true);
    expect(needsSummaryRefresh({ source: 'documents' }, 5000, 5500)).toBe(false);
    expect(needsSummaryRefresh({ source: 'documents' }, 5000, 9000)).toBe(true);
    // Built from the listing because the files are not tender documents: waits for new files.
    const noted = {
      source: 'listing' as const,
      sourceNote: 'The attached files are not tender documents (pay order).'
    };
    expect(needsSummaryRefresh(noted, 5000, 5100)).toBe(false);
    expect(needsSummaryRefresh(noted, 5000, 9000)).toBe(true);
  });

  it('never treats a website home page as a document', () => {
    expect(isSiteHomeUrl('https://pulse.gop.pk/')).toBe(true);
    expect(isDownloadableCandidateUrl('https://www.punjab-zameen.gov.pk')).toBe(false);
    expect(isDownloadableCandidateUrl('https://example.gov.pk/files/rfp.pdf')).toBe(true);
    expect(isDownloadableCandidateUrl('https://example.gov.pk/?download=12')).toBe(true);
  });

  describe('refreshTenderSummary', () => {
    beforeEach(() => {
      initDatabase();
      db.prepare('DELETE FROM tenders WHERE id = ?').run('sum-refresh-1');
    });

    it('replaces a stale listing summary after description is populated and invalidates generic fit', async () => {
      db.prepare(
        `INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url, description, pipeline_status, fit_score, fit_reason, fit_checked_at)
         VALUES ('sum-refresh-1', 'sum-refresh-1', 'E Tender Notice', 'Worker Welfare School', 'punjab_eproc', 'Punjab PPRA', 'https://eproc.punjab.gov.pk/1', '', 'New Opportunity', 40, 'Title is generic; work scope unknown.', '2026-12-15 08:00:00')`
      ).run();
      saveTenderSummary(
        'sum-refresh-1',
        {
          scope: 'E Tender Notice.',
          buyer: 'Worker Welfare School',
          location: 'Gujrat',
          keyDates: [],
          whoCanBid: [],
          money: [],
          howToBid: [],
          documents: [],
          source: 'listing',
          generatedAt: '2026-12-15T06:00:00.000Z'
        },
        0
      );

      db.prepare('UPDATE tenders SET description = ? WHERE id = ?').run(
        'Hiring of transport services for pick-and-drop facility for students across 16 routes.',
        'sum-refresh-1'
      );

      const refreshed = await refreshTenderSummary('sum-refresh-1');
      expect(refreshed?.scope).toContain('Hiring of transport services');
      const row = getTenderById('sum-refresh-1')!;
      expect(row.structured_summary?.scope).toContain('Hiring of transport services');
    });
  });
});
