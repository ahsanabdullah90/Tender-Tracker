import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { db, initDatabase } from '../../src/server/db/index.js';
import { seedProfileStateSql } from '../../src/server/db/profileView.js';
import { DEFAULT_PROFILE_ID, PROFILE_STATE_COLUMN_MAP } from '../../src/shared/profiles.js';

/**
 * PR-3: with one profile the API answers exactly as it did before Profiles: the Profile 1 state rows the v31 migration
 * copies from the old per-tender columns hold the same values, and the API serves them. A tender is visible to a
 * profile only through its state row (P-2b), so "before" is the old columns themselves.
 */
const PREFIX = 't-api-diff-';
const ENDPOINTS = ['/api/tenders', '/api/tenders?fields=summary', '/api/kpis', '/api/system/digest'];

function insertTender(n: number, stage: string, extra: Record<string, string | number> = {}) {
  const cols = {
    id: `${PREFIX}${n}`,
    canonical_id: `${PREFIX}${n}`,
    portal_id: 'sppra',
    portal_name: 'SPPRA',
    title: `Solar pumps lot ${n}`,
    organization: 'Irrigation Department',
    direct_url: `https://example.com/${n}`,
    closing_date: '2099-01-15T09:00:00.000Z',
    pipeline_status: stage,
    ingestion_status: 'ready',
    attachment_urls: '[]',
    domain_tracks: '["Solar"]',
    matched_keywords: '["solar"]',
    match_score: 60 + n,
    ...extra
  };
  const keys = Object.keys(cols);
  db.prepare(`INSERT INTO tenders (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(
    ...Object.values(cols)
  );
}

async function snapshot(app: ReturnType<typeof createApp>): Promise<unknown[]> {
  const out: unknown[] = [];
  for (const url of ENDPOINTS) {
    const res = await request(app).get(url);
    expect(res.status, url).toBe(200);
    out.push(res.body);
  }
  return out;
}

describe('API output and the Profiles migration copy (PR-3)', () => {
  const app = createApp();
  beforeAll(() => {
    initDatabase();
    insertTender(1, 'New Opportunity');
    insertTender(2, 'Watching', { is_bookmarked: 1, status_notes: 'call the buyer' });
    insertTender(3, 'Under Review', { viewed: 1, fit_score: 82, fit_reason: 'Core solar work', fit_sector: 'Energy' });
    insertTender(4, 'Submitted', { has_corrigendum: 1 });
    insertTender(5, 'Passed', { passed_at: '2026-12-01T00:00:00.000Z' });
    insertTender(6, 'New Opportunity', { fit_review: 1, fit_score: 20 });
    insertTender(7, 'New Opportunity', { needs_review: 1, review_reason: 'deadline_moved_earlier: a' });
  });
  afterAll(() => {
    db.prepare(`DELETE FROM tenders WHERE id LIKE '${PREFIX}%'`).run();
  });

  it('copies the old columns into Profile 1 state unchanged and serves them', async () => {
    db.prepare(`DELETE FROM tender_profile_state WHERE tender_id LIKE '${PREFIX}%'`).run();
    db.prepare(seedProfileStateSql('?', `t.id LIKE '${PREFIX}%'`)).run(DEFAULT_PROFILE_ID);
    const copied = db
      .prepare(`SELECT COUNT(*) AS n FROM tender_profile_state WHERE tender_id LIKE '${PREFIX}%'`)
      .get() as { n: number };
    expect(copied.n).toBe(7);
    for (const [tenderCol, stateCol] of PROFILE_STATE_COLUMN_MAP) {
      const differing = db
        .prepare(
          `SELECT COUNT(*) AS n FROM tenders t JOIN tender_profile_state s ON s.tender_id = t.id AND s.profile_id = ?
           WHERE t.id LIKE '${PREFIX}%'
             AND COALESCE(CAST(t.${tenderCol} AS TEXT), '') != COALESCE(CAST(s.${stateCol} AS TEXT), '')`
        )
        .get(DEFAULT_PROFILE_ID) as { n: number };
      expect(differing.n, tenderCol).toBe(0);
    }

    const served = await snapshot(app);
    const list = (
      served[0] as { id: string; pipeline_status: string; is_bookmarked: number; fit_score: number | null }[]
    )
      .filter(t => t.id.startsWith(PREFIX))
      .sort((a, b) => a.id.localeCompare(b.id));
    expect(list.map(t => t.pipeline_status)).toEqual([
      'New Opportunity',
      'Watching',
      'Under Review',
      'Submitted',
      'Passed',
      'New Opportunity',
      'New Opportunity'
    ]);
    expect(list[1].is_bookmarked).toBe(1);
    expect(list[2].fit_score).toBe(82);
  });
});
