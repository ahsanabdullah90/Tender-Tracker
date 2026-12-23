import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { db, initDatabase } from '../../src/server/db/index.js';
import { seedProfileStateSql } from '../../src/server/db/profileView.js';
import { DEFAULT_PROFILE_ID } from '../../src/shared/profiles.js';

/**
 * PR-3: with one profile the API answers exactly as it did before Profiles. "Before" is the old per-tender columns
 * (the view falls back to them while a tender has no state row); "after" is the Profile 1 state rows the v31
 * migration copies from them. The two must give the same answers.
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
    out.push(
      JSON.parse(JSON.stringify(res.body, (k, v) => (k === 'generated_at' || k === 'generatedAt' ? undefined : v)))
    );
  }
  return out;
}

describe('API output before and after the Profiles migration copy (PR-3)', () => {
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

  it('gives the same answers from the old columns and from the copied Profile 1 state', async () => {
    db.prepare(`DELETE FROM tender_profile_state WHERE tender_id LIKE '${PREFIX}%'`).run();
    const before = await snapshot(app);
    db.prepare(seedProfileStateSql('?', `t.id LIKE '${PREFIX}%'`)).run(DEFAULT_PROFILE_ID);
    expect(
      (
        db.prepare(`SELECT COUNT(*) AS n FROM tender_profile_state WHERE tender_id LIKE '${PREFIX}%'`).get() as {
          n: number;
        }
      ).n
    ).toBe(7);
    const after = await snapshot(app);
    expect(after).toEqual(before);
  });
});
