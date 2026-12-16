import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';
import { parsePortalHtml } from '../../src/server/scrapers/portalParsers.js';
import { PORTAL_DEFINITIONS } from '../../src/server/domain/portalList.js';
import { resolveCanonicalDeadline } from '../../src/server/domain/dateParser.js';
import { daysFromNow } from '../setup/dates.js';

// D-7a: parsers fixed after the 16 Dec live-portal check (D7-3, D7-4, D7-13, D7-16). The saved pages are
// trimmed copies of the live pages from that day; no test calls a live portal.
const FIXTURES = path.resolve(__dirname, '../fixtures/portals');
const read = (id: string, file: string) => fs.readFileSync(path.join(FIXTURES, id, file), 'utf8');
const portal = (id: string) => PORTAL_DEFINITIONS.find(p => p.id === id)!;

describe('PSDF tender cards (D7-3)', () => {
  const items = parsePortalHtml(read('psdf', 'dated-cards.html'), portal('psdf')).items;

  it('skips the cards the portal marks "(closed)"', () => {
    expect(items.length).toBe(2);
    expect(items.map(i => i.title).join(' ')).not.toMatch(/Round III/);
  });

  it('reads the "Closing Date: ..." line of each open card', () => {
    const dates = items.map(i => i.closingDate?.slice(0, 10)).sort();
    expect(dates).toEqual(['2026-12-28', '2026-12-29']); // explicit-now: dates printed on the saved page
  });

  it('keeps every document link of the card as an attachment', () => {
    for (const item of items) {
      expect(item.attachmentUrls!.length).toBeGreaterThan(0);
      expect(item.attachmentUrls![0]).toMatch(/psdf\.org\.pk\/wp-content\/uploads\//);
    }
  });
});

describe('PSEB cards (D7-4)', () => {
  const items = parsePortalHtml(read('pseb', 'dated-cards.html'), portal('pseb')).items;

  it('reads Submission Date and Submission Time (Pakistan time) from each card', () => {
    expect(items.length).toBeGreaterThanOrEqual(1);
    const first = items.find(i => /Rent-a-Car|Rent a Car/i.test(`${i.title} ${i.directUrl}`));
    expect(first?.closingDate).toBe('2026-12-28T10:00:00.000Z'); // explicit-now: date printed on the saved page
    for (const item of items) expect(item.closingDate).toBeTruthy();
  });
});

describe('Tender Services rows (D7-13)', () => {
  const items = parsePortalHtml(read('tender_services', 'listing-rows.html'), portal('tender_services')).items;

  it('says the closing date is only in the printed notice instead of leaving silence', () => {
    expect(items.length).toBe(3);
    for (const item of items) {
      expect(item.closingDate).toBeNull();
      expect(item.description).toMatch(/closing date is in the printed ad/i);
    }
  });
});

describe('a closing date more than a year away is flagged (D7-16)', () => {
  it('flags an RFQ dated far ahead for review but keeps the date', () => {
    const far = daysFromNow(500);
    const res = resolveCanonicalDeadline(null, [{ date: far, source: 'html_row' }]);
    expect(res.closingDate).toBe(far);
    expect(res.needsReview).toBe(true);
    expect(res.reviewReason).toMatch(/^implausible_future_deadline:/);
  });

  it('does not flag an ordinary deadline', () => {
    const res = resolveCanonicalDeadline(null, [{ date: daysFromNow(30), source: 'html_row' }]);
    expect(res.needsReview).toBe(false);
  });
});
