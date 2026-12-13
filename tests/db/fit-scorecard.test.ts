import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, getFitScorecard, initDatabase, rescueFilteredListing } from '../../src/server/db/index.js';
import { recordFilteredTender } from '../../src/server/db/repositories/filteredTendersRepo.js';

const NOW = new Date().toISOString();

/** SQLite timestamp text `days` ago, as CURRENT_TIMESTAMP writes it. */
const ago = (days: number) =>
  new Date(Date.parse(NOW) - days * 86_400_000).toISOString().slice(0, 19).replace('T', ' ');

function addTender(id: string, extra: Record<string, string | number | null> = {}) {
  const row: Record<string, string | number | null> = {
    id,
    canonical_id: id,
    title: `Tender ${id}`,
    organization: 'Works Department',
    portal_id: 'sppra',
    portal_name: 'SPPRA',
    direct_url: `https://example.com/${id}`,
    domain_tracks: '[]',
    matched_keywords: '[]',
    pipeline_status: 'New Opportunity',
    ingestion_status: 'ready',
    created_at: ago(1),
    ...extra
  };
  const cols = Object.keys(row);
  db.prepare(`INSERT INTO tenders (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(
    ...Object.values(row)
  );
}

let decisionNo = 0;
function addDecision(tenderId: string, decision: string, extra: Record<string, string | null> = {}) {
  const row: Record<string, string | null> = {
    id: `sc-decision-${++decisionNo}`,
    tender_id: tenderId,
    decision,
    new_status: decision === 'pass' ? 'Passed' : 'Under Review',
    source: 'inbox',
    decided_at: ago(1),
    ...extra
  };
  const cols = Object.keys(row);
  db.prepare(`INSERT INTO triage_decisions (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(
    ...Object.values(row)
  );
}

describe('Today fit scorecard (getFitScorecard)', () => {
  const cleanup = () => {
    for (const table of ['tenders', 'filtered_tenders', 'deleted_tenders', 'triage_decisions']) {
      db.prepare(`DELETE FROM ${table}`).run();
    }
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
  });
  afterEach(cleanup);

  it('is all zeros on an empty database', () => {
    expect(getFitScorecard(NOW)).toEqual({
      tracked: { keywords: 0, aiOnly: 0, manual: 0 },
      inbox: { passed: 0, tracked: 0 },
      newPerDay: 0
    });
  });

  it('splits tracked tenders by how they were found, each tender once', () => {
    addTender('keyword', { pipeline_status: 'Under Review' });
    addDecision('keyword', 'track');
    addDecision('keyword', 'keep');
    addTender('ai', { fit_rescued: 1 });
    addDecision('ai', 'keep');
    addTender('hand', { portal_id: 'manual', pipeline_status: 'Preparing Bid' });
    // Tracked long ago, undone, or only watched: not counted.
    addTender('old', { created_at: ago(60), pipeline_status: 'Submitted' });
    addDecision('old', 'track', { decided_at: ago(45) });
    addTender('undone');
    addDecision('undone', 'track', { undone_at: ago(1) });
    addTender('watched', { pipeline_status: 'Watching' });
    addDecision('watched', 'watch');

    expect(getFitScorecard(NOW).tracked).toEqual({ keywords: 1, aiOnly: 1, manual: 1 });
  });

  it('counts Pass against Track decisions, without bulk clean-ups or undone ones', () => {
    addDecision('a', 'pass');
    addDecision('b', 'pass', { source: 'top_picks' });
    addDecision('c', 'track');
    addDecision('d', 'keep');
    addDecision('e', 'pass', { source: 'bulk' });
    addDecision('f', 'pass', { undone_at: ago(1) });
    addDecision('g', 'pass', { decided_at: ago(31) });
    addDecision('h', 'watch');

    expect(getFitScorecard(NOW).inbox).toEqual({ passed: 2, tracked: 2 });
  });

  it('averages new Inbox tenders over 7 days, counting an AI rescue from the day it arrived', () => {
    addTender('fresh');
    addTender('passed-since', { pipeline_status: 'Passed' });
    addTender('review', { fit_review: 1 });
    addTender('hidden', { ingestion_status: 'awaiting_scope' });
    addTender('hand', { portal_id: 'manual' });
    addTender('last-month', { created_at: ago(20) });
    // Re-checked today, but it arrived three weeks ago.
    addTender('old-rescue', { created_at: ago(20), fit_rescued: 1, fit_checked_at: ago(0) });
    recordFilteredTender({
      id: 'rescued',
      title: 'Teacher training programme',
      organization: 'Education Department',
      portal_id: 'sppra',
      portal_name: 'SPPRA',
      direct_url: 'https://example.com/rescued',
      closing_date: '2099-01-15T09:00:00.000Z',
      reason: 'no_keyword'
    });
    rescueFilteredListing('rescued', { score: 80, reason: 'fits', sector: 'Education', workType: 'Training' }, false);

    // fresh, passed-since and rescued: 3 in 7 days.
    expect(getFitScorecard(new Date().toISOString()).newPerDay).toBe(0.4);
  });
});
