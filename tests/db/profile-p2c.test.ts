import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  countAwaitingFit,
  db,
  getFitMonthSpendUsd,
  getListingsAwaitingFit,
  getTendersAwaitingFit,
  initDatabase,
  markTenderViewed,
  recordAiUsage,
  setAppSetting,
  toggleTenderBookmark,
  updateTenderStatus
} from '../../src/server/db/index.js';
import { listFilteredTenders, recordFilteredTender } from '../../src/server/db/repositories/filteredTendersRepo.js';
import { currentProfileId, runWithProfile } from '../../src/server/db/profileContext.js';
import { getAlertsDigestAllProfiles } from '../../src/server/services/profileDigest.js';
import { resetTenderFitStateForTests, runTenderFitCheck } from '../../src/server/services/tenderFit.js';
import { resetTextAiCooldownForTests, setTextAiFetchForTests } from '../../src/server/services/textAiState.js';
import { DEFAULT_PROFILE_ID } from '../../src/shared/profiles.js';

/** P-2c and the P-2b follow-ups (P2B-1, P2B-2, P2B-3): what a profile that does not hold a tender sees and does. */
const P1 = DEFAULT_PROFILE_ID;
const P2 = 'profile-2-p2c';

function addTender(id: string, title = 'Teacher training score 80') {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url, domain_tracks,
       matched_keywords, closing_date, ingestion_status)
     VALUES (?, ?, ?, 'Works Department', 'sppra', 'SPPRA', ?, '["Training"]', '["training"]',
       '2099-01-15T09:00:00.000Z', 'ready')`
  ).run(id, id, title, `https://example.com/${id}`);
}

const hold = (id: string, profile: string) =>
  db.prepare('INSERT OR IGNORE INTO tender_profile_state (tender_id, profile_id) VALUES (?, ?)').run(id, profile);

const holders = (id: string): string[] =>
  (
    db.prepare('SELECT profile_id FROM tender_profile_state WHERE tender_id = ? ORDER BY profile_id').all(id) as {
      profile_id: string;
    }[]
  ).map(r => r.profile_id);

function addListing(id: string, title: string) {
  recordFilteredTender({
    id,
    title,
    organization: 'Works Department',
    portal_id: 'sppra',
    portal_name: 'SPPRA',
    direct_url: `https://example.com/${id}`,
    closing_date: '2099-01-15T09:00:00.000Z',
    reason: 'no_keyword'
  });
}

function answerByTitle(fitFor?: (title: string, profileId: string) => number) {
  setTextAiFetchForTests(async (_url, init) => {
    const body = JSON.parse(String(init.body)) as { messages: { content: string }[] };
    const results = body.messages[body.messages.length - 1].content
      .split('\n')
      .filter(line => line.startsWith('{"n":'))
      .map(line => JSON.parse(line) as { n: number; title: string })
      .map(({ n, title }) => ({
        n,
        fit: fitFor ? fitFor(title, currentProfileId()) : Number(/score (\d+)/.exec(title)?.[1] ?? 0),
        why: 'test',
        sector: 'Education',
        work: 'Training'
      }));
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ results }) } }],
        usage: { prompt_tokens: 1000, completion_tokens: 100 }
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  });
}

describe('a profile that does not hold a tender (P2B-1, P2B-2)', () => {
  const cleanup = () => {
    db.prepare("DELETE FROM tenders WHERE id LIKE 't-p2c-%'").run();
    db.prepare('DELETE FROM profiles WHERE id = ?').run(P2);
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
    db.prepare("INSERT INTO profiles (id, name, is_default) VALUES (?, 'Second', 0)").run(P2);
  });
  afterEach(cleanup);

  it('P2B-1: sees defaults, and a first star starts from them, never from Profile 1 values', () => {
    addTender('t-p2c-a');
    runWithProfile(P1, () => {
      db.prepare(
        "UPDATE tenders_ps SET status_notes = 'private notes', pipeline_status = 'Under Review' WHERE id = ?"
      ).run('t-p2c-a');
    });
    const asP2 = () =>
      runWithProfile(P2, () =>
        db.prepare('SELECT pipeline_status, status_notes, is_bookmarked FROM tenders_ps WHERE id = ?').get('t-p2c-a')
      );
    expect(asP2()).toEqual({ pipeline_status: 'New Opportunity', status_notes: '', is_bookmarked: 0 });

    runWithProfile(P2, () => toggleTenderBookmark('t-p2c-a'));
    expect(holders('t-p2c-a')).toEqual([P1, P2].sort());
    expect(asP2()).toEqual({ pipeline_status: 'New Opportunity', status_notes: '', is_bookmarked: 1 });
    const p1 = runWithProfile(P1, () =>
      db.prepare('SELECT pipeline_status, status_notes, is_bookmarked FROM tenders_ps WHERE id = ?').get('t-p2c-a')
    );
    expect(p1).toEqual({ pipeline_status: 'Under Review', status_notes: 'private notes', is_bookmarked: 0 });
  });

  it('P2B-2: opening a tender does not add it to the profile; a stage change does', () => {
    addTender('t-p2c-b');
    runWithProfile(P2, () => markTenderViewed('t-p2c-b'));
    expect(holders('t-p2c-b')).toEqual([P1]);
    runWithProfile(P2, () => updateTenderStatus('t-p2c-b', 'Under Review'));
    expect(holders('t-p2c-b')).toEqual([P1, P2].sort());
    expect(
      runWithProfile(P2, () => db.prepare('SELECT pipeline_status FROM tenders_ps WHERE id = ?').get('t-p2c-b'))
    ).toEqual({ pipeline_status: 'Under Review' });
  });

  it('a fit check or a reset on a tender the profile does not hold adds nothing', () => {
    addTender('t-p2c-c');
    runWithProfile(P2, () => {
      db.prepare('UPDATE tenders_ps SET fit_review = 1, fit_checked_at = NULL WHERE id = ?').run('t-p2c-c');
      expect(getTendersAwaitingFit(10).map(t => t.id)).not.toContain('t-p2c-c');
    });
    expect(holders('t-p2c-c')).toEqual([P1]);
  });

  it('P2B-3: the tray counts a tender both profiles hold once', () => {
    addTender('t-p2c-d');
    addTender('t-p2c-e');
    hold('t-p2c-d', P2);
    const before = getAlertsDigestAllProfiles(24).newMatchesLast24hCount;
    // d is held by both profiles and e by Profile 1 only: three rows, two tenders.
    expect(before).toBeGreaterThanOrEqual(2);
    db.prepare('DELETE FROM tender_profile_state WHERE tender_id = ? AND profile_id = ?').run('t-p2c-d', P2);
    expect(getAlertsDigestAllProfiles(24).newMatchesLast24hCount).toBe(before);
  });
});

describe('the fit check per profile (P-2c)', () => {
  const cleanup = () => {
    for (const table of ['tenders', 'filtered_tenders', 'ai_usage_logs']) db.prepare(`DELETE FROM ${table}`).run();
    db.prepare('DELETE FROM filtered_listing_fit').run();
    db.prepare('DELETE FROM profiles WHERE id = ?').run(P2);
    setTextAiFetchForTests(null);
    resetTextAiCooldownForTests();
    resetTenderFitStateForTests();
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
    setAppSetting('deepseek_api_key', 'sk-fit-test');
    db.prepare("INSERT INTO profiles (id, name, is_default) VALUES (?, 'Second', 0)").run(P2);
    answerByTitle();
  });
  afterEach(() => {
    cleanup();
    setAppSetting('deepseek_api_key', null);
  });

  it('scores a tender only for the profile that holds it, into that profile row', async () => {
    addTender('t-p2c-fit1', 'Teacher training score 85');
    expect(runWithProfile(P2, () => countAwaitingFit())).toBe(0);
    const report = await runWithProfile(P2, () => runTenderFitCheck({ force: true }));
    expect(report.checked).toBe(0);
    await runWithProfile(P1, () => runTenderFitCheck({ force: true }));
    const state = db
      .prepare('SELECT profile_id, fit_score FROM tender_profile_state WHERE tender_id = ?')
      .all('t-p2c-fit1');
    expect(state).toEqual([{ profile_id: P1, fit_score: 85 }]);
  });

  it('a tender two profiles hold is scored once for each, with its own verdict row', async () => {
    addTender('t-p2c-fit2', 'Teacher training score 70');
    hold('t-p2c-fit2', P2);
    await runWithProfile(P1, () => runTenderFitCheck({ force: true }));
    await runWithProfile(P2, () => runTenderFitCheck({ force: true }));
    const rows = db
      .prepare('SELECT profile_id, fit_score FROM tender_profile_state WHERE tender_id = ? ORDER BY profile_id')
      .all('t-p2c-fit2');
    expect(rows).toEqual([
      { profile_id: P1, fit_score: 70 },
      { profile_id: P2, fit_score: 70 }
    ]);
  });

  it('counts the month spend per profile', async () => {
    runWithProfile(P1, () =>
      recordAiUsage({ toolId: 'tender_fit', provider: 'openai', model: 'deepseek-flash', promptTokens: 1_000_000 })
    );
    runWithProfile(P2, () =>
      recordAiUsage({ toolId: 'tender_fit', provider: 'openai', model: 'deepseek-flash', promptTokens: 3_000_000 })
    );
    const p1 = runWithProfile(P1, () => getFitMonthSpendUsd());
    const p2 = runWithProfile(P2, () => getFitMonthSpendUsd());
    expect(p1).toBeGreaterThan(0);
    expect(p2).toBeGreaterThan(p1);
  });

  it('P2C-1: a listing comes back for a profile as soon as its own verdict fits, and the other profile still gets its turn', async () => {
    addListing('t-p2c-list', 'Student assessment score 85');
    const first = await runWithProfile(P1, () => runTenderFitCheck({ force: true }));
    // Profile 1 settles on its own: nothing waits for Profile 2.
    expect(first.broughtBack).toBe(1);
    expect(holders('t-p2c-list')).toEqual([P1]);
    // The listing stays on the Filtered out list for Profile 2, which has not scored it.
    expect(runWithProfile(P1, () => getListingsAwaitingFit(10))).toHaveLength(0);
    expect(runWithProfile(P2, () => getListingsAwaitingFit(10)).map(l => l.id)).toEqual(['t-p2c-list']);
    expect(runWithProfile(P2, () => listFilteredTenders().items.map(l => l.id))).toEqual(['t-p2c-list']);
    expect(runWithProfile(P1, () => listFilteredTenders().items)).toHaveLength(0);

    const second = await runWithProfile(P2, () => runTenderFitCheck({ force: true }));
    expect(second.broughtBack).toBe(1);
    expect(holders('t-p2c-list')).toEqual([P1, P2].sort());
    const rows = db
      .prepare(
        'SELECT profile_id, fit_rescued, fit_score FROM tender_profile_state WHERE tender_id = ? ORDER BY profile_id'
      )
      .all('t-p2c-list');
    expect(rows).toEqual([
      { profile_id: P1, fit_rescued: 1, fit_score: 85 },
      { profile_id: P2, fit_rescued: 1, fit_score: 85 }
    ]);
    // Every profile has settled, so the listing and its verdicts are gone from the list.
    expect(db.prepare('SELECT 1 FROM filtered_tenders WHERE id = ?').get('t-p2c-list')).toBeUndefined();
    expect(db.prepare('SELECT COUNT(*) AS c FROM filtered_listing_fit').get()).toEqual({ c: 0 });
  });

  it('a profile that never scores blocks nothing, and one that finds no fit gets no row', async () => {
    answerByTitle((_title, profileId) => (profileId === P2 ? 10 : 90));
    addListing('t-p2c-one', 'Student assessment');
    // Profile 2 never runs: Profile 1 still gets the listing.
    const report = await runWithProfile(P1, () => runTenderFitCheck({ force: true }));
    expect(report.broughtBack).toBe(1);
    expect(holders('t-p2c-one')).toEqual([P1]);
    // Profile 2 scores it later, finds no fit, and ends with no row; the listing is then closed.
    await runWithProfile(P2, () => runTenderFitCheck({ force: true }));
    expect(holders('t-p2c-one')).toEqual([P1]);
    expect(db.prepare('SELECT 1 FROM filtered_tenders WHERE id = ?').get('t-p2c-one')).toBeUndefined();
  });
});
