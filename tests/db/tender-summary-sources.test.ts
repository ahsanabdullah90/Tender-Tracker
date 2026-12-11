import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const ai = vi.hoisted(() => ({ replies: [] as string[], prompts: [] as string[] }));

vi.mock('../../src/server/services/textAiClient.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../../src/server/services/textAiClient.js')>()),
  callTextAiCompletion: vi.fn(async (opts: { userPrompt: string }) => {
    ai.prompts.push(opts.userPrompt);
    return ai.replies.shift() ?? null;
  })
}));
vi.mock('../../src/server/services/ocrService.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../../src/server/services/ocrService.js')>()),
  hasTextAiEngine: () => true
}));
vi.mock('../../src/server/db/index.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../../src/server/db/index.js')>()),
  isAiToolEnabled: () => true,
  isAiToolCallAllowedNow: () => true
}));

import { db, initDatabase, getTenderById } from '../../src/server/db/index.js';
import { getTendersNeedingSummary } from '../../src/server/db/repositories/tenderSummaryRepo.js';
import { resetTenderSummaryStateForTests, runTenderSummaries } from '../../src/server/services/tenderSummary.js';

const PREFIX = 't-sumsrc-';
const PAY_ORDER =
  'NATIONAL BANK OF PAKISTAN PAY ORDER No. 0045123 Date 05-12-2026 Pay to Sukkur IBA University the sum of ' +
  'Rupees Two Lac Only (Rs. 200,000/-) Branch Code 0412 Authorised Signatory Not over Rs. 200,000. ' +
  'Valid for six months from the date of issue. Please present at any branch of the issuing bank. ' +
  'This instrument is not negotiable. Purchaser copy retained by the branch for record purposes only.';
const NIT =
  'NOTICE INVITING TENDER. Sukkur IBA University invites sealed bids for Supply and Installation of 40KW Hybrid ' +
  'Solar Power System at IBA Community College Khairpur. Bidding documents with specifications and bill of ' +
  'quantities can be downloaded. Bid security of 2% in the form of a pay order shall be attached. ' +
  'Closing date: 21 December 2026 at 2:30 PM. Instructions to bidders apply. Eligibility criteria: PEC C-4 or above.';
const GOOD_REPLY = JSON.stringify({
  scope: 'Supply and installation of a 40KW hybrid solar power system at IBA Community College Khairpur.',
  buyer: 'Sukkur IBA University',
  location: 'Khairpur',
  keyDates: ['Closing: 21 Dec 2026, 2:30 PM'],
  whoCanBid: ['PEC C-4 or above'],
  money: ['Bid security: 2%'],
  howToBid: [],
  documents: []
});
const NOT_A_TENDER_REPLY = JSON.stringify({
  scope: 'The provided document is a bank pay order and does not contain any tender details.',
  keyDates: [],
  whoCanBid: [],
  money: [],
  howToBid: [],
  documents: []
});

function insertTender(id: string, text: string, brief: object | null = null) {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, closing_date,
       closing_date_formatted, estimated_value, pipeline_status, ingestion_status, attachment_urls, domain_tracks,
       matched_keywords, extracted_text, bid_brief, created_at)
     VALUES (?, ?, 'sppra', 'SPPRA', '40KW Hybrid Solar Power System at IBA Community College Khairpur',
       'Sukkur IBA University', 'https://example.com/t', '2099-01-15T09:00:00.000Z', '15 Jan 2099',
       'PKR 9.74M', 'New Opportunity', 'ready', '[]', '["Solar"]', '[]', ?, ?, '2099-01-01')`
  ).run(id, id, text, brief ? JSON.stringify(brief) : null);
}

describe('Summary source check (SUM-1): non-tender files are left out', () => {
  const cleanup = () => db.prepare(`DELETE FROM tenders WHERE id LIKE '${PREFIX}%'`).run();
  beforeEach(() => {
    initDatabase();
    cleanup();
    resetTenderSummaryStateForTests();
    ai.replies = [];
    ai.prompts = [];
  });
  afterEach(cleanup);

  it('never calls the AI on a pay order alone, uses the listing, and does not retry each run', async () => {
    insertTender(`${PREFIX}junk`, PAY_ORDER, {
      deliverablesSummary: ['Stationery and printing'],
      bidSecurityAmount: 'PKR 1'
    });
    await runTenderSummaries({ limit: 500 });
    expect(ai.prompts).toEqual([]);
    const summary = getTenderById(`${PREFIX}junk`)?.structured_summary;
    expect(summary).toMatchObject({
      source: 'listing',
      sourceNote: 'The attached files are not tender documents (pay order).'
    });
    // The brief was read from the pay order too, so its stationery "deliverables" are not used.
    expect(summary?.scope).not.toMatch(/Stationery/);
    expect(getTendersNeedingSummary(500).some(t => t.id === `${PREFIX}junk`)).toBe(false);
  });

  it('sends only the real tender text, tender documents first, and notes the skipped file', async () => {
    insertTender(`${PREFIX}mixed`, `${PAY_ORDER}\n${NIT}`);
    ai.replies = [GOOD_REPLY];
    await runTenderSummaries({ limit: 500 });
    expect(ai.prompts).toHaveLength(1);
    expect(ai.prompts[0]).toContain('NOTICE INVITING TENDER');
    expect(ai.prompts[0]).not.toContain('PAY ORDER No.');
    expect(getTenderById(`${PREFIX}mixed`)?.structured_summary).toMatchObject({
      source: 'notice',
      buyer: 'Sukkur IBA University',
      sourceNote: 'Left out 1 attached file that is not a tender document (pay order).'
    });
  });

  it('never saves an AI reply that says the file is not a tender', async () => {
    insertTender(`${PREFIX}reply`, NIT);
    ai.replies = [NOT_A_TENDER_REPLY];
    const report = await runTenderSummaries({ limit: 500 });
    expect(report.error).toBeNull();
    const summary = getTenderById(`${PREFIX}reply`)?.structured_summary;
    expect(summary?.source).toBe('listing');
    expect(summary?.scope).not.toMatch(/pay order/i);
    expect(summary?.sourceNote).toMatch(/not a tender document/);
  });
});
