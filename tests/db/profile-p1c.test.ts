import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  db,
  deleteTenders,
  getExpiredUnreviewedTenderIds,
  initDatabase,
  mergeDuplicateTenders,
  toggleTenderBookmark,
  updateTenderStatus
} from '../../src/server/db/index.js';
import { openProfileAwareDatabase, runWithProfile } from '../../src/server/db/profileContext.js';
import { getProfileState, upsertProfileState } from '../../src/server/db/repositories/profileStateRepo.js';
import { DEFAULT_PROFILE_ID } from '../../src/shared/profiles.js';

const PREFIX = 't-profile-p1c-';
const P2 = 'profile-2-p1c';

function insertTender(id: string, stage = 'New Opportunity', extra: Record<string, string | number | null> = {}) {
  const cols = {
    id: `${PREFIX}${id}`,
    canonical_id: `${PREFIX}${id}`,
    portal_id: 'sppra',
    portal_name: 'SPPRA',
    title: `Tender ${id}`,
    organization: 'Works Dept',
    direct_url: `https://example.com/${id}`,
    closing_date: '2020-01-15T09:00:00.000Z',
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
const addSecondProfile = () =>
  db.prepare("INSERT INTO profiles (id, name, is_default) VALUES (?, 'Second', 0)").run(P2);

describe('Profiles follow-ups (P-1c)', () => {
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

  describe('P1B-1: automatic expiry', () => {
    it('with one profile an expired New Opportunity is picked and deleted as before', () => {
      const id = insertTender('solo');
      expect(getExpiredUnreviewedTenderIds(2, 500)).toContain(id);
      expect(deleteTenders([id], 'auto-expired').deletedCount).toBe(1);
    });

    it('leaves a tender another profile has starred, moved on, or put in its Review list', () => {
      addSecondProfile();
      const starred = insertTender('starred');
      const moved = insertTender('moved');
      const review = insertTender('review');
      const plain = insertTender('plain');
      runWithProfile(P2, () => {
        toggleTenderBookmark(starred);
        updateTenderStatus(moved, 'Under Review');
        // The profile holds the tender (a write to a tender it does not hold changes nothing, P2B-2).
        db.prepare('INSERT INTO tender_profile_state (tender_id, profile_id, fit_review) VALUES (?, ?, 1)').run(
          review,
          P2
        );
      });
      const picked = getExpiredUnreviewedTenderIds(2, 500);
      expect(picked).toContain(plain);
      for (const id of [starred, moved, review]) expect(picked).not.toContain(id);

      const result = deleteTenders([starred, moved, review, plain], 'auto-expired');
      expect(result.deletedCount).toBe(1);
      expect([...result.keptIds].sort()).toEqual([moved, review, starred].sort());
      expect(db.prepare('SELECT 1 FROM tenders WHERE id = ?').get(starred)).toBeTruthy();
      expect(db.prepare('SELECT 1 FROM tenders WHERE id = ?').get(plain)).toBeUndefined();
    });

    it('deletes when every other profile still has it as an untouched New Opportunity', () => {
      addSecondProfile();
      const id = insertTender('untouched');
      expect(getExpiredUnreviewedTenderIds(2, 500)).toContain(id);
      expect(deleteTenders([id], 'auto-expired').deletedCount).toBe(1);
    });
  });

  describe('P1B-2: duplicate merge keeps each profile its own state', () => {
    it('keeps the further stage, the star, joined notes, higher fit score and later Passed time per profile', () => {
      addSecondProfile();
      const winner = insertTender('mw', 'New Opportunity', { closing_date: '2099-01-15T09:00:00.000Z' });
      const dup = insertTender('md', 'New Opportunity', { closing_date: '2099-01-15T09:00:00.000Z' });
      // Profile 1: the winner is Passed earlier with a low fit score, the duplicate is Passed later and starred.
      upsertProfileState(winner, DEFAULT_PROFILE_ID, {
        stage: 'Passed',
        passed_at: '2020-01-01 10:00:00',
        notes: 'first note',
        fit_score: 30,
        fit_reason: 'low'
      });
      upsertProfileState(dup, DEFAULT_PROFILE_ID, {
        stage: 'Passed',
        passed_at: '2020-02-01 10:00:00',
        is_starred: 1,
        notes: 'second note',
        fit_score: 80,
        fit_reason: 'high'
      });
      // Profile 2: the duplicate is further along (Planned) than the winner (Watching).
      upsertProfileState(winner, P2, { stage: 'Watching', notes: '' });
      upsertProfileState(dup, P2, { stage: 'Planned', viewed: 1 });

      expect(mergeDuplicateTenders(winner, dup)).toBe(true);

      expect(getProfileState(winner, DEFAULT_PROFILE_ID)).toMatchObject({
        stage: 'Passed',
        passed_at: '2020-02-01 10:00:00',
        is_starred: 1,
        notes: 'first note; second note',
        fit_score: 80,
        fit_reason: 'high'
      });
      expect(getProfileState(winner, P2)).toMatchObject({ stage: 'Planned', viewed: 1, is_starred: 0 });
    });

    it('the winner takes the duplicate’s RFP key positions when it has none, and keeps its own otherwise', () => {
      const put = (id: string, json: string) =>
        db.prepare('INSERT INTO tender_key_positions (tender_id, positions_json) VALUES (?, ?)').run(id, json);
      const read = (id: string) =>
        (
          db.prepare('SELECT positions_json FROM tender_key_positions WHERE tender_id = ?').get(id) as
            { positions_json: string } | undefined
        )?.positions_json;
      const w1 = insertTender('kw1');
      const d1 = insertTender('kd1');
      put(d1, '["Team Leader"]');
      expect(mergeDuplicateTenders(w1, d1)).toBe(true);
      expect(read(w1)).toBe('["Team Leader"]');
      const w2 = insertTender('kw2');
      const d2 = insertTender('kd2');
      put(w2, '["Engineer"]');
      put(d2, '["Other"]');
      expect(mergeDuplicateTenders(w2, d2)).toBe(true);
      expect(read(w2)).toBe('["Engineer"]');
    });

    it('does not carry one profile’s star into another profile', () => {
      addSecondProfile();
      const winner = insertTender('xw');
      const dup = insertTender('xd');
      upsertProfileState(winner, P2, { notes: '' }); // a new tender only gets a row for the profile that matched it
      upsertProfileState(dup, DEFAULT_PROFILE_ID, { is_starred: 1 });
      mergeDuplicateTenders(winner, dup);
      expect(getProfileState(winner, DEFAULT_PROFILE_ID)?.is_starred).toBe(1);
      expect(getProfileState(winner, P2)?.is_starred).toBe(0);
    });
  });

  describe('P1B-4: other database connections', () => {
    it('a connection opened through the shared helper can read and update the profile view', () => {
      const id = insertTender('conn');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p1c-conn-'));
      const copy = path.join(dir, 'copy.db');
      db.prepare('VACUUM INTO ?').run(copy);
      const other = openProfileAwareDatabase(copy);
      try {
        expect(other.prepare('SELECT pipeline_status FROM tenders_ps WHERE id = ?').get(id)).toEqual({
          pipeline_status: 'New Opportunity'
        });
        other.prepare("UPDATE tenders_ps SET pipeline_status = 'Watching' WHERE id = ?").run(id);
        expect(
          other
            .prepare('SELECT stage FROM tender_profile_state WHERE tender_id = ? AND profile_id = ?')
            .get(id, DEFAULT_PROFILE_ID)
        ).toEqual({ stage: 'Watching' });
      } finally {
        other.close();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});
