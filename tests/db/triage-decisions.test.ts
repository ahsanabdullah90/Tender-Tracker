import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, getTenderById, initDatabase } from '../../src/server/db/index.js';
import {
  deriveTriageDecision,
  listTriageDecisions,
  recordTriageDecision
} from '../../src/server/db/repositories/triageDecisionsRepo.js';

const PREFIX = 't-triage-';
const NOW = Date.parse('2026-12-06T09:00:00Z');

function insertTender(id: string, status = 'New Opportunity') {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, closing_date,
       pipeline_status, ingestion_status, attachment_urls, domain_tracks, matched_keywords, match_score, estimated_value)
     VALUES (?, ?, 'sppra', 'SPPRA', 'Solar street lights', 'Works Department', 'https://example.com/t',
       '2026-12-16T09:00:00.000Z', ?, 'ready', '[]', '["Solar"]', '["solar"]', 88, 'PKR 5,000,000')`
  ).run(id, id, status);
}

describe('triage decision log', () => {
  const cleanup = () => {
    db.prepare(`DELETE FROM triage_decisions WHERE tender_id LIKE '${PREFIX}%'`).run();
    db.prepare(`DELETE FROM tenders WHERE id LIKE '${PREFIX}%'`).run();
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
  });
  afterEach(cleanup);

  it('names Inbox decisions and ignores Pipeline moves', () => {
    expect(deriveTriageDecision('New Opportunity', 'Under Review')).toBe('track');
    expect(deriveTriageDecision('Watching', 'Preparing Bid')).toBe('track');
    expect(deriveTriageDecision('New Opportunity', 'Passed')).toBe('pass');
    expect(deriveTriageDecision('New Opportunity', 'Watching')).toBe('watch');
    expect(deriveTriageDecision('Watching', 'New Opportunity')).toBe('restore');
    expect(deriveTriageDecision('Passed', 'New Opportunity')).toBe('restore');
    expect(deriveTriageDecision('Under Review', 'Preparing Bid')).toBeNull();
    expect(deriveTriageDecision('Under Review', 'Passed')).toBeNull();
    expect(deriveTriageDecision('Passed', 'Passed')).toBeNull();
  });

  it('records a snapshot of the tender as it was when decided', () => {
    insertTender(`${PREFIX}1`);
    const before = getTenderById(`${PREFIX}1`)!;
    const id = recordTriageDecision(
      before,
      'Passed',
      { source: 'top_picks', priority_score: 77, was_top_pick: true },
      NOW
    );
    expect(id).toBeTruthy();
    const [row] = listTriageDecisions({ tenderId: `${PREFIX}1` });
    expect(row).toMatchObject({
      decision: 'pass',
      previous_status: 'New Opportunity',
      new_status: 'Passed',
      source: 'top_picks',
      title: 'Solar street lights',
      match_score: 88,
      priority_score: 77,
      domain_tracks: ['Solar'],
      matched_keywords: ['solar'],
      portal_id: 'sppra',
      organization: 'Works Department',
      days_to_deadline: 10,
      estimated_value: 'PKR 5,000,000',
      was_top_pick: true
    });
  });

  it('defaults the source to inbox, skips non-decisions and keeps the log after the tender is deleted', () => {
    insertTender(`${PREFIX}2`, 'Under Review');
    const tracked = getTenderById(`${PREFIX}2`)!;
    expect(recordTriageDecision(tracked, 'Preparing Bid')).toBeNull();
    expect(recordTriageDecision({ ...tracked, pipeline_status: 'New Opportunity' }, 'Under Review')).toBeTruthy();
    db.prepare('DELETE FROM tenders WHERE id = ?').run(`${PREFIX}2`);
    const rows = listTriageDecisions({ tenderId: `${PREFIX}2` });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ decision: 'track', source: 'inbox', priority_score: null, was_top_pick: false });
  });
});
