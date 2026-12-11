import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { db, initDatabase, getTenderById } from '../../src/server/db/index.js';
import { getTendersNeedingSummary, saveTenderSummary } from '../../src/server/db/repositories/tenderSummaryRepo.js';
import { resetTenderSummaryStateForTests, runTenderSummaries } from '../../src/server/services/tenderSummary.js';

const PREFIX = 't-sum-';
const FUTURE = '2099-01-15T09:00:00.000Z';

function insertTender(id: string, extra: { text?: string; closing?: string } = {}) {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, closing_date,
       closing_date_formatted, estimated_value, pipeline_status, ingestion_status, attachment_urls, domain_tracks,
       matched_keywords, extracted_text, created_at)
     VALUES (?, ?, 'sppra', 'SPPRA', 'Solarization of BHUs', 'Health Department', 'https://example.com/t', ?,
       '25 Dec 2099', 'PKR 40 million', 'New Opportunity', 'ready', '[]', '["Solar"]', '[]', ?, '2099-01-01')`
  ).run(id, id, extra.closing ?? FUTURE, extra.text ?? null);
}

describe('structured Summary storage (SUM-1)', () => {
  const cleanup = () => db.prepare(`DELETE FROM tenders WHERE id LIKE '${PREFIX}%'`).run();
  beforeEach(() => {
    initDatabase();
    cleanup();
    resetTenderSummaryStateForTests();
  });
  afterEach(cleanup);

  it('lists open tenders without a Summary and rebuilds listing Summaries once text arrives', () => {
    insertTender(`${PREFIX}open`);
    insertTender(`${PREFIX}closed`, { closing: '2001-01-01T00:00:00.000Z' });
    const ids = () =>
      getTendersNeedingSummary(500)
        .map(t => t.id)
        .filter(id => id.startsWith(PREFIX));
    expect(ids()).toEqual([`${PREFIX}open`]);

    saveTenderSummary(
      `${PREFIX}open`,
      {
        scope: 'Solarization of BHUs',
        buyer: null,
        location: null,
        keyDates: [],
        whoCanBid: [],
        money: [],
        howToBid: [],
        documents: [],
        source: 'listing',
        generatedAt: '2026-12-11T00:00:00.000Z'
      },
      0
    );
    expect(ids()).toEqual([]);
    db.prepare('UPDATE tenders SET extracted_text = ? WHERE id = ?').run('x'.repeat(2000), `${PREFIX}open`);
    expect(ids()).toEqual([`${PREFIX}open`]);
    expect(getTendersNeedingSummary(500, { onlyMissing: true }).some(t => t.id === `${PREFIX}open`)).toBe(false);
  });

  it('writes a listing Summary without AI when the tender has no text', async () => {
    insertTender(`${PREFIX}plain`);
    const report = await runTenderSummaries({ limit: 500 });
    expect(report.fromListing).toBeGreaterThanOrEqual(1);
    const summary = getTenderById(`${PREFIX}plain`)?.structured_summary;
    expect(summary).toMatchObject({
      scope: 'Solarization of BHUs.',
      buyer: 'Health Department',
      money: ['Estimated cost: PKR 40 million'],
      source: 'listing'
    });
  });
});
