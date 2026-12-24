import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  db,
  deleteTenders,
  getAllTenders,
  getExpiredUnreviewedTenderIds,
  getKpiStats,
  initDatabase,
  setTenderTracksAndRelease,
  toggleTenderBookmark,
  upsertScrapedTender,
  type UpsertScrapedTenderInput
} from '../../src/server/db/index.js';
import {
  currentProfileId,
  runWithProfile,
  runWithoutProfile,
  setProfileCountProbe,
  setStrictNoProfileForTests
} from '../../src/server/db/profileContext.js';
import { assignTenderToProfiles } from '../../src/server/db/repositories/profileStateRepo.js';
import { getMatchTracks, getMatchTracksByProfile } from '../../src/server/db/repositories/trackRulesRepo.js';
import { runForEachProfileSync } from '../../src/server/runtime/profileJobs.js';
import { rescoreTenderForEveryProfile } from '../../src/server/services/profileRescore.js';
import { getAlertsDigestAllProfiles } from '../../src/server/services/profileDigest.js';
import { matchScopeForProfiles } from '../../src/server/scrapers/ingest/profileIngest.js';
import { DEFAULT_PROFILE_ID } from '../../src/shared/profiles.js';

/** P-2b: a listing belongs to the profiles whose keyword groups matched it, and each profile sees only its own. */
const PREFIX = 't-p2b-';
const P2 = 'profile-2-p2b';
const GROUP_IDS = ['t-p2b-group-1', 't-p2b-group-2', 't-p2b-group-null'];

function scraped(id: string, extra: Partial<UpsertScrapedTenderInput> = {}): UpsertScrapedTenderInput {
  return {
    id: `${PREFIX}${id}`,
    canonical_id: `${PREFIX}${id}`,
    reference_no: null,
    title: `Tender ${id}`,
    organization: 'Works Dept',
    portal_id: 'sppra',
    portal_name: 'SPPRA',
    direct_url: `https://example.com/${id}`,
    domain_tracks: ['Solar'],
    matched_keywords: ['solar'],
    match_score: 70,
    semantic_score: 0,
    embedding: null,
    publish_date: null,
    closing_date: '2099-01-15T09:00:00.000Z',
    closing_date_formatted: '15 Jan 2099',
    estimated_value: null,
    location: 'Pakistan',
    description: 'Solar pumps',
    cached_dossiers: [],
    attachment_urls: [],
    has_corrigendum: 0,
    ingestion_status: 'ready',
    deadline_source: null,
    deadline_confidence: null,
    doc_fetch_status: 'none',
    needs_review: 0,
    review_reason: null,
    ...extra
  };
}

const match = (profileId: string, tracks: string[] = ['Solar']) => ({
  profileId,
  matchedTracks: tracks,
  matchedKeywords: tracks.map(t => t.toLowerCase()),
  matchScore: 70
});

const holders = (id: string): string[] =>
  (
    db.prepare('SELECT profile_id FROM tender_profile_state WHERE tender_id = ? ORDER BY profile_id').all(id) as {
      profile_id: string;
    }[]
  ).map(r => r.profile_id);

const idsSeenBy = (profileId: string): string[] => runWithProfile(profileId, () => getAllTenders()).map(t => t.id);

function addGroup(id: string, name: string, profileId: string | null, words: string[]) {
  db.prepare(
    `INSERT INTO domain_tracks (id, name, positive_keywords, negative_keywords, is_active, profile_id)
     VALUES (?, ?, ?, '[]', 1, ?)`
  ).run(id, name, JSON.stringify(words), profileId);
}

const cleanup = () => {
  db.prepare(`DELETE FROM tenders WHERE id LIKE '${PREFIX}%'`).run();
  db.prepare(`DELETE FROM domain_tracks WHERE id LIKE '${PREFIX}%'`).run();
  db.prepare('DELETE FROM profiles WHERE id = ?').run(P2);
};

describe('listings belong to the profiles that matched them (P-2b)', () => {
  beforeAll(() => {
    initDatabase();
  });
  beforeEach(() => {
    cleanup();
    db.prepare("INSERT INTO profiles (id, name, is_default) VALUES (?, 'Second', 0)").run(P2);
  });
  afterAll(cleanup);

  it('a listing only profile 2 matched gets one state row and is invisible in profile 1', () => {
    upsertScrapedTender(scraped('only2', { profile_matches: [match(P2)] }));
    const id = `${PREFIX}only2`;
    expect(holders(id)).toEqual([P2]);
    expect(idsSeenBy(P2)).toContain(id);
    expect(idsSeenBy(DEFAULT_PROFILE_ID)).not.toContain(id);
  });

  it('a listing both profiles matched gets two rows, each with its own tracks', () => {
    upsertScrapedTender(
      scraped('both', { profile_matches: [match(DEFAULT_PROFILE_ID, ['Solar']), match(P2, ['Water'])] })
    );
    const id = `${PREFIX}both`;
    expect(holders(id)).toEqual([DEFAULT_PROFILE_ID, P2].sort());
    expect(runWithProfile(P2, () => getAllTenders()).find(t => t.id === id)?.domain_tracks).toEqual(['Water']);
    expect(getAllTenders().find(t => t.id === id)?.domain_tracks).toEqual(['Solar']);
  });

  it('with no profile list the active profile gets the listing, as before Profiles', () => {
    runWithoutProfile(() => upsertScrapedTender(scraped('legacy')));
    expect(holders(`${PREFIX}legacy`)).toEqual([DEFAULT_PROFILE_ID]);
    expect(idsSeenBy(P2)).not.toContain(`${PREFIX}legacy`);
  });

  it('a re-run of a staged listing moves it to the profiles that match now and keeps work a profile already did', () => {
    const id = `${PREFIX}restage`;
    upsertScrapedTender(
      scraped('restage', { ingestion_status: 'staging', profile_matches: [match(DEFAULT_PROFILE_ID)] })
    );
    expect(holders(id)).toEqual([DEFAULT_PROFILE_ID]);
    // Profile 1 starred it while it was staged (a touched row), then the final write says only profile 2 matched.
    runWithProfile(DEFAULT_PROFILE_ID, () => toggleTenderBookmark(id));
    upsertScrapedTender(scraped('restage', { ingestion_status: 'ready', profile_matches: [match(P2)] }));
    expect(holders(id)).toEqual([DEFAULT_PROFILE_ID, P2].sort());
    // An untouched row of a profile that no longer matches is removed instead.
    upsertScrapedTender(scraped('swap', { ingestion_status: 'staging', profile_matches: [match(DEFAULT_PROFILE_ID)] }));
    upsertScrapedTender(scraped('swap', { ingestion_status: 'ready', profile_matches: [match(P2)] }));
    expect(holders(`${PREFIX}swap`)).toEqual([P2]);
  });

  it('a held listing keeps its seeded row, and its release names the matching profiles', () => {
    const id = `${PREFIX}held`;
    upsertScrapedTender(
      scraped('held', { ingestion_status: 'awaiting_scope', domain_tracks: [], matched_keywords: [] })
    );
    expect(idsSeenBy(DEFAULT_PROFILE_ID)).not.toContain(id);
    expect(setTenderTracksAndRelease(id, ['Water'], ['water'], 60, [match(P2, ['Water'])])).toBe(true);
    expect(holders(id)).toEqual([P2]);
    expect(idsSeenBy(P2)).toContain(id);
    expect(idsSeenBy(DEFAULT_PROFILE_ID)).not.toContain(id);
  });

  it('assigning to no profile changes nothing', () => {
    runWithoutProfile(() => upsertScrapedTender(scraped('none')));
    assignTenderToProfiles(`${PREFIX}none`, []);
    expect(holders(`${PREFIX}none`)).toEqual([DEFAULT_PROFILE_ID]);
  });

  it('counts and the profile-1 expiry sweep ignore a listing profile 1 never had', () => {
    const before = getKpiStats().totalTracked;
    upsertScrapedTender(scraped('kpi', { closing_date: '2020-01-15T09:00:00.000Z', profile_matches: [match(P2)] }));
    expect(getKpiStats().totalTracked).toBe(before);
    expect(getExpiredUnreviewedTenderIds(2, 500)).not.toContain(`${PREFIX}kpi`);
    expect(runWithProfile(P2, () => getExpiredUnreviewedTenderIds(2, 500))).toContain(`${PREFIX}kpi`);
  });

  it("P2A-3: each profile's retention pass leaves a tender another profile has starred", () => {
    const id = `${PREFIX}starred`;
    upsertScrapedTender(
      scraped('starred', {
        closing_date: '2020-01-15T09:00:00.000Z',
        profile_matches: [match(DEFAULT_PROFILE_ID), match(P2)]
      })
    );
    runWithProfile(DEFAULT_PROFILE_ID, () => toggleTenderBookmark(id));
    // Profile 2 sees it as an untouched, expired New Opportunity, but profile 1 starred it.
    expect(runWithProfile(P2, () => getExpiredUnreviewedTenderIds(2, 500))).not.toContain(id);
    // The retention cycle picks ids per profile and deletes them; none of the passes may take this tender.
    const results = runForEachProfileSync('test pass', () => {
      const picked = getExpiredUnreviewedTenderIds(2, 500).filter(picked => picked === id);
      if (picked.length > 0) deleteTenders(picked, 'auto-expired');
    });
    expect(results.every(r => r.ok)).toBe(true);
    expect(db.prepare('SELECT 1 FROM tenders WHERE id = ?').get(id)).toBeTruthy();
  });
});

describe('keyword groups by profile (P-2b)', () => {
  beforeAll(() => {
    initDatabase();
  });
  beforeEach(() => {
    cleanup();
    db.prepare("INSERT INTO profiles (id, name, is_default) VALUES (?, 'Second', 0)").run(P2);
  });
  afterAll(cleanup);

  it('a group with no profile belongs to the default profile; each profile matches with its own groups', () => {
    addGroup(GROUP_IDS[0], 'P2B Solar', DEFAULT_PROFILE_ID, ['solar']);
    addGroup(GROUP_IDS[1], 'P2B Water', P2, ['water']);
    addGroup(GROUP_IDS[2], 'P2B Roads', null, ['road']);
    const ours = (profile: string) => getMatchTracks(profile).filter(t => t.name.startsWith('P2B'));
    expect(
      ours(DEFAULT_PROFILE_ID)
        .map(t => t.name)
        .sort()
    ).toEqual(['P2B Roads', 'P2B Solar']);
    expect(ours(P2).map(t => t.name)).toEqual(['P2B Water']);
    expect(runWithProfile(P2, () => getMatchTracks()).some(t => t.name === 'P2B Water')).toBe(true);
    const byProfile = getMatchTracksByProfile();
    expect([...byProfile.keys()][0]).toBe(DEFAULT_PROFILE_ID);
    expect(byProfile.get(P2)?.map(t => t.name)).toContain('P2B Water');
  });

  it('a held listing is released to every profile whose groups match its documents', () => {
    addGroup(GROUP_IDS[0], 'P2B Solar', DEFAULT_PROFILE_ID, ['solar']);
    addGroup(GROUP_IDS[1], 'P2B Water', P2, ['water']);
    const tracks = [...getMatchTracksByProfile().values()].flat();
    const listing = {
      title: 'Notice',
      organization: 'Works Dept',
      description: '',
      directUrl: 'https://example.com/n'
    };
    const matches = matchScopeForProfiles(listing, 'Supply of water pumps for villages', tracks);
    expect(matches.map(m => m.profileId)).toEqual([P2]);
    expect(matches[0].matchedTracks).toEqual(['P2B Water']);
  });

  it('document scope re-scores each profile with its own groups', () => {
    addGroup(GROUP_IDS[0], 'P2B Solar', DEFAULT_PROFILE_ID, ['solar']);
    addGroup(GROUP_IDS[1], 'P2B Water', P2, ['water']);
    upsertScrapedTender(
      scraped('rescore', {
        title: 'General works notice',
        description: '',
        domain_tracks: ['P2B Solar'],
        matched_keywords: ['solar'],
        profile_matches: [match(DEFAULT_PROFILE_ID, ['P2B Solar']), match(P2, ['P2B Water'])]
      })
    );
    const item = {
      title: 'General works notice',
      organization: 'Works Dept',
      description: '',
      directUrl: 'https://example.com/r'
    };
    expect(() => rescoreTenderForEveryProfile(`${PREFIX}rescore`, item, 'solar panels and water pumps')).not.toThrow();
    const rows = db
      .prepare('SELECT profile_id, domain_tracks FROM tender_profile_state WHERE tender_id = ? ORDER BY profile_id')
      .all(`${PREFIX}rescore`) as { profile_id: string; domain_tracks: string }[];
    // Each profile's result only ever names groups of that profile.
    for (const row of rows) {
      const names = JSON.parse(row.domain_tracks) as string[];
      if (row.profile_id === P2) expect(names).toEqual(['P2B Water']);
      else expect(names).not.toContain('P2B Water');
    }
  });
});

describe('the tray shows every profile (P-2b)', () => {
  beforeAll(() => {
    initDatabase();
  });
  beforeEach(() => {
    cleanup();
  });
  afterAll(cleanup);

  it("with one profile the digest is the profile's own, with two it lists each tender once and names its profiles", () => {
    const soon = new Date(Date.now() + 5 * 3_600_000).toISOString();
    upsertScrapedTender(scraped('soon-1', { closing_date: soon }));
    const solo = getAlertsDigestAllProfiles(48);
    expect(solo.closingSoon.find(t => t.id === `${PREFIX}soon-1`)?.title).toBe('Tender soon-1');

    db.prepare("INSERT INTO profiles (id, name, is_default) VALUES (?, 'Second', 0)").run(P2);
    upsertScrapedTender(
      scraped('soon-both', { closing_date: soon, profile_matches: [match(DEFAULT_PROFILE_ID), match(P2)] })
    );
    upsertScrapedTender(scraped('soon-2', { closing_date: soon, profile_matches: [match(P2)] }));
    const union = getAlertsDigestAllProfiles(48);
    const titles = Object.fromEntries(union.closingSoon.map(t => [t.id, t.title]));
    expect(titles[`${PREFIX}soon-1`]).toBe('Tender soon-1 (Profile 1)');
    expect(titles[`${PREFIX}soon-2`]).toBe('Tender soon-2 (Second)');
    expect(titles[`${PREFIX}soon-both`]).toBe('Tender soon-both (Profile 1, Second)');
    expect(union.closingSoon.filter(t => t.id === `${PREFIX}soon-both`)).toHaveLength(1);
  });
});

describe("shared work does not keep a request's profile (P2A-2, P2A-4)", () => {
  it('runWithoutProfile drops the profile of the surrounding request, also across awaits', async () => {
    await runWithProfile(P2, async () => {
      expect(currentProfileId()).toBe(P2);
      const inside = await runWithoutProfile(async () => {
        await new Promise(resolve => setTimeout(resolve, 1));
        return currentProfileId();
      });
      expect(inside).toBe(DEFAULT_PROFILE_ID);
      expect(currentProfileId()).toBe(P2);
    });
  });

  it('warns once when work with no profile falls back to Profile 1 while two or more profiles exist', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    setStrictNoProfileForTests(false);
    try {
      setProfileCountProbe(() => true);
      currentProfileId(); // schedules the count
      await Promise.resolve();
      currentProfileId();
      currentProfileId();
      expect(warn.mock.calls.filter(c => String(c[0]).includes('[Profiles]'))).toHaveLength(1);

      setProfileCountProbe(() => true);
      currentProfileId();
      await Promise.resolve();
      runWithoutProfile(() => currentProfileId()); // shared work on purpose: no warning
      runWithProfile(P2, () => currentProfileId());
      expect(warn.mock.calls.filter(c => String(c[0]).includes('[Profiles]'))).toHaveLength(1);
    } finally {
      setProfileCountProbe(null);
      setStrictNoProfileForTests();
      warn.mockRestore();
    }
  });
});
