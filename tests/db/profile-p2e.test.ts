import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, initDatabase, saveDomainTrack } from '../../src/server/db/index.js';
import { runWithProfile } from '../../src/server/db/profileContext.js';
import { dropExcludingHolderRows } from '../../src/server/db/repositories/exclusionSweepRepo.js';
import { recordFilteredTender } from '../../src/server/db/repositories/filteredTendersRepo.js';
import { setRulesForProfile } from '../../src/server/db/repositories/profileRulesRepo.js';
import { setTenderTracksAndRelease } from '../../src/server/db/repositories/tenderIngestRepo.js';
import { dropUntouchedProfileRow, upsertProfileState } from '../../src/server/db/repositories/profileStateRepo.js';
import { runValueRestore } from '../../src/server/services/valueRestore.js';
import { DEFAULT_PROFILE_ID } from '../../src/shared/profiles.js';

/** P-2e (P3R-5): a tender that stops matching a profile leaves that profile instead of hiding for everyone. */
const P1 = DEFAULT_PROFILE_ID;
const P2 = 'profile-2-p2e';
const PREFIX = 't-p2e-';
const T = (name: string) => `${PREFIX}${name}`;

function addTender(id: string, title: string, status: 'ready' | 'awaiting_scope' = 'ready') {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, closing_date,
       pipeline_status, ingestion_status, attachment_urls, domain_tracks, matched_keywords, match_score, description)
     VALUES (?, ?, 'sppra', 'SPPRA', ?, 'Works Dept', ?, '2099-01-15T09:00:00.000Z',
       'New Opportunity', ?, '[]', '[]', '[]', 0, ?)`
  ).run(id, id, title, `https://example.com/${id}`, status, title);
}

const status = (id: string) =>
  (db.prepare('SELECT ingestion_status AS s FROM tenders WHERE id = ?').get(id) as { s: string }).s;
const holders = (id: string): string[] =>
  (
    db.prepare('SELECT profile_id FROM tender_profile_state WHERE tender_id = ? ORDER BY profile_id').all(id) as {
      profile_id: string;
    }[]
  ).map(r => r.profile_id);

const cleanup = () => {
  db.prepare('DELETE FROM tenders WHERE id LIKE ?').run(`${PREFIX}%`);
  db.prepare('DELETE FROM filtered_tenders WHERE id LIKE ?').run(`${PREFIX}%`);
  db.prepare("DELETE FROM app_settings WHERE key LIKE '%:profile-2-p2e'").run();
  db.prepare("DELETE FROM domain_tracks WHERE name LIKE 'P2E %'").run();
  db.prepare('DELETE FROM profiles WHERE id = ?').run(P2);
};

describe('a tender that stops matching a profile (P-2e)', () => {
  beforeEach(() => {
    initDatabase();
    cleanup();
    db.prepare("INSERT INTO profiles (id, name, is_default) VALUES (?, 'Second', 0)").run(P2);
    runWithProfile(P1, () =>
      saveDomainTrack({ name: 'P2E one', positive_keywords: ['p2eone'], negative_keywords: [] }, { rescore: false })
    );
    runWithProfile(P2, () =>
      saveDomainTrack({ name: 'P2E two', positive_keywords: ['p2etwo'], negative_keywords: [] }, { rescore: false })
    );
  });
  afterEach(cleanup);

  it('drops only the profile that stopped matching; the shared hidden flag is set only when nobody holds the tender', () => {
    const ALONE = T('alone');
    const SHARED = T('shared');
    const STARRED = T('starred');
    addTender(ALONE, 'p2eone works alone');
    addTender(SHARED, 'p2eone p2etwo works shared');
    addTender(STARRED, 'p2eone works starred');
    upsertProfileState(ALONE, P1, { stage: 'New Opportunity', domain_tracks: '["P2E one"]' });
    upsertProfileState(SHARED, P1, { stage: 'New Opportunity', domain_tracks: '["P2E one"]' });
    upsertProfileState(SHARED, P2, { stage: 'New Opportunity', domain_tracks: '["P2E two"]' });
    upsertProfileState(STARRED, P1, { stage: 'New Opportunity', is_starred: 1, domain_tracks: '["P2E one"]' });

    // Profile 1 no longer matches any of them.
    runWithProfile(P1, () =>
      saveDomainTrack({ name: 'P2E one', positive_keywords: ['p2enothing'], negative_keywords: [] })
    );

    expect(holders(ALONE)).toEqual([]); // nobody holds it, so it is hidden for everyone
    expect(status(ALONE)).toBe('awaiting_scope');
    expect(holders(SHARED)).toEqual([P2]); // only Profile 1 let go
    expect(status(SHARED)).toBe('ready'); // Profile 2 still sees it
    expect(holders(STARRED)).toEqual([P1]); // a starred row is touched: it stays visible to its profile
    expect(status(STARRED)).toBe('ready');

    // A profile that later matches the hidden tender takes it up and releases it.
    runWithProfile(P2, () =>
      saveDomainTrack({ name: 'P2E two', positive_keywords: ['p2etwo', 'p2eone'], negative_keywords: [] })
    );
    expect(holders(ALONE)).toEqual([P2]);
    expect(status(ALONE)).toBe('ready');
  });

  it('a hidden tender nobody holds gives the matching profile a row when it is released (P2E-2)', () => {
    const NOBODY = T('nobody-holds');
    addTender(NOBODY, 'p2etwo hidden with no holder', 'awaiting_scope');
    db.prepare('DELETE FROM tender_profile_state WHERE tender_id = ?').run(NOBODY); // the insert trigger gave Profile 1 a row
    expect(holders(NOBODY)).toEqual([]);
    const match = { profileId: P2, matchedTracks: ['P2E two'], matchedKeywords: ['p2etwo'], matchScore: 40 };
    expect(setTenderTracksAndRelease(NOBODY, ['P2E two'], ['p2etwo'], 40, [match])).toBe(true);
    expect(holders(NOBODY)).toEqual([P2]);
    expect(status(NOBODY)).toBe('ready');
  });

  it('a hidden tender Profile 1 held untouched (a migrated row) becomes visible to Profile 2 once it takes it up (P3R-5)', () => {
    const MIGRATED = T('migrated-hidden');
    const NOTED = T('noted-hidden');
    addTender(MIGRATED, 'p2etwo hidden tender', 'awaiting_scope');
    addTender(NOTED, 'p2etwo hidden noted tender', 'awaiting_scope');
    upsertProfileState(MIGRATED, P1, { stage: 'New Opportunity' });
    upsertProfileState(NOTED, P1, { stage: 'New Opportunity', notes: 'Profile 1 looked at it' });

    runWithProfile(P2, () =>
      saveDomainTrack({ name: 'P2E two', positive_keywords: ['p2etwo'], negative_keywords: [] })
    );

    expect(holders(MIGRATED)).toEqual([P2]); // Profile 1's untouched row went, it never saw the tender
    expect(status(MIGRATED)).toBe('ready');
    const visibleToP2 = runWithProfile(P2, () =>
      db
        .prepare('SELECT 1 AS x FROM tenders_ps AS tenders WHERE id = ? AND ingestion_status = ?')
        .get(MIGRATED, 'ready')
    );
    expect(visibleToP2).toBeDefined();
    // Profile 1 worked on this one, so the shared flag is left as it was and Profile 2 simply holds it too.
    expect(holders(NOTED)).toEqual([P1, P2]);
    expect(status(NOTED)).toBe('awaiting_scope');
  });

  it('the one-profile path is unchanged: the row stays and the tender is hidden', () => {
    db.prepare('DELETE FROM profiles WHERE id = ?').run(P2);
    const ONLY = T('only');
    addTender(ONLY, 'p2eone works only');
    upsertProfileState(ONLY, P1, { stage: 'New Opportunity', domain_tracks: '["P2E one"]' });
    runWithProfile(P1, () =>
      saveDomainTrack({ name: 'P2E one', positive_keywords: ['p2enothing'], negative_keywords: [] })
    );
    expect(status(ONLY)).toBe('awaiting_scope');
    expect(holders(ONLY)).toEqual([P1]);
  });

  it('dropUntouchedProfileRow never removes a touched row', () => {
    const X = T('x');
    addTender(X, 'p2eone x');
    upsertProfileState(X, P1, { stage: 'Under Review' });
    expect(dropUntouchedProfileRow(X, P1)).toBe(false);
    upsertProfileState(X, P2, { stage: 'New Opportunity' });
    expect(dropUntouchedProfileRow(X, P2)).toBe(true);
    expect(holders(X)).toEqual([P1]);
  });

  it('the sweep: a holder whose rules exclude a tender another holder wants lets go of its untouched row (P4A-3)', () => {
    const A = T('repair-a');
    const B = T('repair-b');
    const C = T('repair-c');
    for (const id of [A, B, C]) addTender(id, 'Repair of p2eone school');
    for (const id of [A, B, C]) upsertProfileState(id, P2, { stage: 'New Opportunity' });
    upsertProfileState(A, P1, { stage: 'New Opportunity' });
    upsertProfileState(B, P1, { stage: 'New Opportunity', is_starred: 1 });
    upsertProfileState(C, P1, { stage: 'New Opportunity' });

    // Profile 1 has no M&R rule, Profile 2 does: Profile 2 lets go of every repair tender Profile 1 wants.
    setRulesForProfile(P1, { excludeRepairMaintenance: false, minTenderValuePkr: 0 });
    setRulesForProfile(P2, { excludeRepairMaintenance: true, minTenderValuePkr: 0 });
    expect(dropExcludingHolderRows()).toBe(3);
    for (const id of [A, B, C]) expect(holders(id)).toEqual([P1]);

    // Both profiles exclude: a tender nobody worked on is left to the sweep, one Profile 1 starred is kept for Profile 1.
    for (const id of [B, C]) upsertProfileState(id, P2, { stage: 'New Opportunity' });
    setRulesForProfile(P1, { excludeRepairMaintenance: true });
    expect(dropExcludingHolderRows()).toBe(1);
    expect(holders(B)).toEqual([P1]);
    expect(holders(C)).toEqual([P1, P2]);
  });

  it('the value restore judges each profile by its own rules and groups (P4A-3)', async () => {
    setRulesForProfile(P1, { excludeRepairMaintenance: true, minTenderValuePkr: 25_000_000 });
    setRulesForProfile(P2, { excludeRepairMaintenance: true, minTenderValuePkr: 0 });
    const list = (id: string, title: string) =>
      recordFilteredTender({
        id,
        title,
        portal_id: 'punjab_eproc',
        organization: 'Energy Department',
        closing_date: '2099-01-15T09:00:00.000Z',
        estimated_value: 'PKR 1,500,000 (pay order)',
        attachment_urls: [`https://example.com/${id}.pdf`],
        reason: 'under_value'
      });
    const SMALL = T('small');
    const BIG = T('big');
    list(SMALL, 'p2eone p2etwo supply of equipment, phase 1');
    list(BIG, 'p2eone p2etwo supply of equipment, phase 2');
    const reader = async (urls: string[]) => (urls[0].includes('big') ? 'PKR 120 million' : 'PKR 8 million');
    await runValueRestore({ apply: true, nowMs: Date.parse('2026-12-16T09:00:00Z'), readValue: reader });

    expect(holders(SMALL)).toEqual([P2]); // Profile 1's 25M floor keeps it out; Profile 2 has no floor
    expect(holders(BIG)).toEqual([P1, P2]);
    const listed = (id: string) => db.prepare('SELECT 1 AS x FROM filtered_tenders WHERE id = ?').get(id) !== undefined;
    expect(listed(SMALL)).toBe(true); // still on the Filtered out list for Profile 1
    expect(listed(BIG)).toBe(false); // every profile took it
  });
});
