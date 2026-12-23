import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  db,
  getAgedOutPassedTenderIds,
  getExcludedTenderIds,
  getPassedTendersPendingSlim,
  getTenderById,
  initDatabase,
  mergeDuplicateTenders,
  toggleTenderBookmark,
  updateTenderStatus
} from '../../src/server/db/index.js';
import { runWithProfile } from '../../src/server/db/profileContext.js';
import { getProfileState } from '../../src/server/db/repositories/profileStateRepo.js';
import { DEFAULT_PROFILE_ID } from '../../src/shared/profiles.js';

const PREFIX = 't-profile-repos-';
const P2 = 'profile-2-test';

/** Gives the profile a state row for the tender, as a scan does when that profile's keywords match it (P-2b). */
function holdIn(id: string, profileId: string) {
  db.prepare(
    'INSERT OR IGNORE INTO tender_profile_state (tender_id, profile_id, domain_tracks, matched_keywords) SELECT id, ?, domain_tracks, matched_keywords FROM tenders WHERE id = ?'
  ).run(profileId, id);
}

function insertTender(id: string, stage = 'New Opportunity', extra: Record<string, string | number | null> = {}) {
  const cols = {
    id: `${PREFIX}${id}`,
    canonical_id: `${PREFIX}${id}`,
    portal_id: 'sppra',
    portal_name: 'SPPRA',
    title: `Tender ${id}`,
    organization: 'Works Dept',
    direct_url: `https://example.com/${id}`,
    closing_date: '2099-01-15T09:00:00.000Z',
    pipeline_status: stage,
    ingestion_status: 'ready',
    attachment_urls: '[]',
    domain_tracks: '[]',
    matched_keywords: '[]',
    match_score: 60,
    ...extra
  };
  const keys = Object.keys(cols);
  db.prepare(`INSERT INTO tenders (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(
    ...Object.values(cols)
  );
  return `${PREFIX}${id}`;
}

const cleanup = () => db.prepare(`DELETE FROM tenders WHERE id LIKE '${PREFIX}%'`).run();

describe('per-profile state in the repositories (P-1b)', () => {
  beforeAll(() => {
    initDatabase();
  });
  beforeEach(() => {
    cleanup();
    db.prepare('DELETE FROM profiles WHERE id = ?').run(P2);
  });
  afterAll(() => {
    cleanup();
    db.prepare('DELETE FROM profiles WHERE id = ?').run(P2);
  });

  it('PR-7: a stage or star change writes the state row and leaves the old tenders columns alone', () => {
    const id = insertTender('frozen');
    expect(updateTenderStatus(id, 'Watching')).toBe(true);
    toggleTenderBookmark(id);
    expect(getTenderById(id)).toMatchObject({ pipeline_status: 'Watching', is_bookmarked: 1 });
    expect(getProfileState(id, DEFAULT_PROFILE_ID)).toMatchObject({ stage: 'Watching', is_starred: 1 });
    expect(db.prepare('SELECT pipeline_status, is_bookmarked FROM tenders WHERE id = ?').get(id)).toEqual({
      pipeline_status: 'New Opportunity',
      is_bookmarked: 0
    });
  });

  it('each profile has its own stage and star for the same tender', () => {
    db.prepare("INSERT INTO profiles (id, name, is_default) VALUES (?, 'Second', 0)").run(P2);
    const id = insertTender('two');
    updateTenderStatus(id, 'Passed');
    runWithProfile(P2, () => {
      expect(getTenderById(id)?.pipeline_status).toBe('New Opportunity');
      updateTenderStatus(id, 'Under Review');
      toggleTenderBookmark(id);
    });
    expect(getTenderById(id)).toMatchObject({ pipeline_status: 'Passed', is_bookmarked: 0 });
    runWithProfile(P2, () => {
      expect(getTenderById(id)).toMatchObject({ pipeline_status: 'Under Review', is_bookmarked: 1 });
    });
  });

  it('PR-2: retention takes a tender only when every profile has passed it', () => {
    db.prepare("INSERT INTO profiles (id, name, is_default) VALUES (?, 'Second', 0)").run(P2);
    const id = insertTender('retain', 'New Opportunity', { closing_date: null });
    holdIn(id, P2);
    updateTenderStatus(id, 'Passed');
    db.prepare(`UPDATE tender_profile_state SET passed_at = '2020-01-01' WHERE tender_id = ?`).run(id);
    expect(getPassedTendersPendingSlim(2, 500)).not.toContain(id);
    runWithProfile(P2, () => updateTenderStatus(id, 'Passed'));
    db.prepare(`UPDATE tender_profile_state SET passed_at = '2020-01-01' WHERE tender_id = ?`).run(id);
    expect(getPassedTendersPendingSlim(2, 500)).toContain(id);
    db.prepare('UPDATE tenders SET slimmed_at = ? WHERE id = ?').run('2020-01-02', id);
    expect(getAgedOutPassedTenderIds(10, 500)).toContain(id);
    runWithProfile(P2, () => updateTenderStatus(id, 'Watching'));
    expect(getAgedOutPassedTenderIds(10, 500)).not.toContain(id);
  });

  it('PR-2: the M&R and low-value sweep keeps a tender another profile has engaged with', () => {
    db.prepare("INSERT INTO profiles (id, name, is_default) VALUES (?, 'Second', 0)").run(P2);
    const mine = insertTender('mr-1', 'New Opportunity', { title: 'Repair and maintenance of roads' });
    const kept = insertTender('mr-2', 'New Opportunity', { title: 'Repair and maintenance of roads' });
    runWithProfile(P2, () => toggleTenderBookmark(kept));
    const all = Object.values(getExcludedTenderIds(500)).flat();
    expect(all).toContain(mine);
    expect(all).not.toContain(kept);
  });

  it('PR-2: a duplicate merge adds its tracks and keywords to the winner in every profile', () => {
    db.prepare("INSERT INTO profiles (id, name, is_default) VALUES (?, 'Second', 0)").run(P2);
    const winner = insertTender('win', 'New Opportunity', {
      domain_tracks: '["Solar"]',
      matched_keywords: '["solar"]'
    });
    const dup = insertTender('dup', 'New Opportunity', { domain_tracks: '["Water"]', matched_keywords: '["pump"]' });
    holdIn(winner, P2);
    holdIn(dup, P2);
    runWithProfile(P2, () => {
      db.prepare('UPDATE tenders_ps SET domain_tracks = ? WHERE id = ?').run('["Roads"]', dup);
    });
    expect(mergeDuplicateTenders(winner, dup)).toBe(true);
    expect(db.prepare('SELECT 1 FROM tenders WHERE id = ?').get(dup)).toBeUndefined();
    expect(JSON.parse(getProfileState(winner, DEFAULT_PROFILE_ID)?.domain_tracks ?? '[]')).toEqual(['Solar', 'Water']);
    expect(JSON.parse(getProfileState(winner, P2)?.domain_tracks ?? '[]')).toEqual(['Solar', 'Roads']);
    expect(JSON.parse(getProfileState(winner, DEFAULT_PROFILE_ID)?.matched_keywords ?? '[]')).toEqual([
      'solar',
      'pump'
    ]);
  });
});
