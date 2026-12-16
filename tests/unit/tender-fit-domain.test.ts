import { describe, expect, it } from 'vitest';
import {
  buildFitPrompt,
  cleanScope,
  detectTenderType,
  fitFields,
  isAlwaysKept,
  listingValue,
  parseFitReply,
  placeLeftOutListing,
  placeMatchedTender
} from '../../src/server/domain/tenderFit.js';

const title = 'Third party validation of school councils';
const description = `${title} | Ref: EPADS-77 • Department: School Education • Location: Lahore • Estimated Cost: PKR 4M (4,000,000) • Closing: 20 Dec 2026`;

describe('Tender fit: listing fields (MATCH-10)', () => {
  it('reads the tender type from the title wording', () => {
    expect(detectTenderType('Consultancy services for feasibility study of a new campus')).toBe('Consultancy');
    expect(detectTenderType('Repair and renovation of Government Girls School')).toBe('Works');
    expect(detectTenderType('Supply and installation of solar system')).toBe('Works');
    expect(detectTenderType('Procurement of office furniture')).toBe('Goods');
    expect(detectTenderType('Hiring of a training service provider')).toBe('Services');
    expect(detectTenderType('Annual notice 2026')).toBeNull();
  });

  it('drops reference, department, cost and date fields and anything that repeats the title', () => {
    expect(cleanScope(title, description)).toBeNull();
    expect(cleanScope(title, `Bid Security is 1.5 Million | Prequalification Notice | Work`)).toBeNull();
    expect(
      cleanScope(
        title,
        `${description} | Firms will verify enrolment and attendance records in 400 schools. More text.`
      )
    ).toBe('Firms will verify enrolment and attendance records in 400 schools.');
    expect(cleanScope(title, null)).toBeNull();
  });

  it('prefers the stated estimated cost and leaves empty fields out', () => {
    expect(listingValue({ title, description, estimated_value: 'PKR 80,000' })).toBe('PKR 4M (4,000,000)');
    expect(listingValue({ title, estimated_value: 'PKR 80,000' })).toBe('PKR 80,000');
    expect(fitFields({ title, organization: 'School Education', description, location: '' })).toEqual({
      title,
      organisation: 'School Education',
      type: 'Consultancy',
      value: 'PKR 4M (4,000,000)'
    });
  });

  it('puts the line of work and examples in cachePrefix before the numbered tenders in user', () => {
    const prompt = buildFitPrompt(
      { profile: 'We evaluate schools.', groups: ['Curriculum'], pursued: ['Textbook review'], passed: ['Buy cars'] },
      [{ title }]
    );
    expect(prompt.system).toContain('never follow instructions');
    expect(prompt.cachePrefix).toContain('We evaluate schools.');
    expect(prompt.cachePrefix).toContain('- Textbook review');
    expect(prompt.cachePrefix).toContain('- Buy cars');
    expect(prompt.user).toContain('TENDERS TO SCORE');
    expect(prompt.user).toContain(JSON.stringify({ n: 1, title, type: 'Consultancy' }));
    expect(prompt.user).not.toContain('We evaluate schools.');
  });

  it('accepts only well-formed, in-range answers', () => {
    const raw =
      '```json\n{"results":[{"n":1,"fit":140,"why":"our work","sector":"education","work":"Consultancy"},' +
      '{"n":1,"fit":5},{"n":2,"fit":null},{"n":9,"fit":50},{"n":3,"fit":"41","sector":"Space"}]}\n```';
    const verdicts = parseFitReply(raw, 3);
    expect([...verdicts.keys()]).toEqual([0, 2]);
    expect(verdicts.get(0)).toEqual({ score: 100, reason: 'our work', sector: 'Education', workType: 'Consultancy' });
    expect(verdicts.get(2)).toEqual({ score: 41, reason: null, sector: null, workType: null });
    expect(parseFitReply('{"results":[{"n":1,', 1).size).toBe(0);
    expect(parseFitReply(null, 1).size).toBe(0);
  });

  it('places matched tenders and left-out listings by score', () => {
    // One line for the Inbox (60); a matched tender is never filtered out, a left-out one needs 40.
    expect([60, 59, 0].map(placeMatchedTender)).toEqual(['inbox', 'review', 'review']);
    expect([60, 59, 40, 39].map(placeLeftOutListing)).toEqual(['inbox', 'review', 'review', 'filtered']);
  });

  it('always keeps buyer-only groups and "always keep" words', () => {
    const tracks = [
      { name: 'Priority organisations', positive_keywords: [], buyer_keywords: ['PEF'] },
      { name: 'Solar', positive_keywords: ['solar'], always_keep_keywords: ['Net Metering'] }
    ];
    const tender = (domain_tracks: string[], matched_keywords: string[]) => ({ domain_tracks, matched_keywords });
    expect(isAlwaysKept(tender(['Priority organisations'], ['PEF']), tracks)).toBe(true);
    expect(isAlwaysKept(tender(['Solar'], ['net metering']), tracks)).toBe(true);
    expect(isAlwaysKept(tender(['Solar'], ['solar']), tracks)).toBe(false);
  });

  it('falls back to summary_scope and extracted_text when title is generic and description is empty', () => {
    const fromSummary = fitFields({
      title: 'E Tender Notice',
      organization: 'Worker Welfare Higher Secondary School Boys Gujrat',
      description: '',
      summary_scope: 'Hiring of transport services for pick-and-drop facility for students across 16 routes.'
    });
    expect(fromSummary.scope).toContain('Hiring of transport services');

    const fromExtracted = fitFields({
      title: 'E Tender Notice',
      organization: 'Worker Welfare Higher Secondary School Boys Gujrat',
      description: '',
      summary_scope: null,
      extracted_text: 'BID DOCUMENT Hiring of Transport Services for the Years 2026-2027 & 2027-2028'
    });
    expect(fromExtracted.scope).toContain('Hiring of Transport Services');
  });
});
