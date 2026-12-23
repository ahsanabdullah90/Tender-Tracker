import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { db, initDatabase, saveDomainTrack, setProfileBackfillState } from '../../src/server/db/index.js';
import { runWithProfile } from '../../src/server/db/profileContext.js';
import { getFitProfile } from '../../src/server/db/repositories/tenderFitRepo.js';
import { getProfileSetting } from '../../src/server/db/repositories/appSettingsRepo.js';
import { upsertProfileState } from '../../src/server/db/repositories/profileStateRepo.js';
import { DEFAULT_PROFILE_ID } from '../../src/shared/profiles.js';

/** P-3: adding a profile, the "Also in" tags, the back-fill question (PR-8) and the re-score with two profiles. */
const PREFIX = 't-p3-';
const SOLAR = `${PREFIX}solar`;
const ROADS = `${PREFIX}roads`;

function addTender(id: string, title: string) {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, closing_date,
       pipeline_status, ingestion_status, attachment_urls, domain_tracks, matched_keywords, match_score, description)
     VALUES (?, ?, 'sppra', 'SPPRA', ?, 'Works Dept', ?, '2099-01-15T09:00:00.000Z',
       'New Opportunity', 'ready', '[]', '[]', '[]', 0, ?)`
  ).run(id, id, title, `https://example.com/${id}`, title);
}

const cleanup = () => {
  db.prepare('DELETE FROM tenders WHERE id LIKE ?').run(`${PREFIX}%`);
  db.prepare(
    "DELETE FROM domain_tracks WHERE name LIKE 'P3 %' OR name LIKE '%(P3 Roads)%' OR name LIKE '%(Extra)%'"
  ).run();
  db.prepare("DELETE FROM app_settings WHERE key LIKE '%:profile-%' AND key NOT LIKE '%:profile-1'").run();
  db.prepare('DELETE FROM profiles WHERE id != ?').run(DEFAULT_PROFILE_ID);
};

describe('profiles (P-3)', () => {
  const app = createApp();
  beforeAll(() => {
    initDatabase();
  });
  beforeEach(cleanup);
  afterAll(cleanup);

  it('lists Profile 1 alone, and a rename keeps names unique', async () => {
    const list = (await request(app).get('/api/profiles')).body;
    expect(list.profiles).toHaveLength(1);
    expect(list.default_id).toBe(DEFAULT_PROFILE_ID);
    expect(list.profiles[0]).toMatchObject({ id: DEFAULT_PROFILE_ID, is_default: 1, backfill_pending: false });
    const renamed = await request(app)
      .patch(`/api/profiles/${DEFAULT_PROFILE_ID}`)
      .send({ name: 'Education & training' });
    expect(renamed.body.profiles[0].name).toBe('Education & training');
    await request(app).patch(`/api/profiles/${DEFAULT_PROFILE_ID}`).send({ name: 'Profile 1' });
  });

  it('creates a profile with its own fit description, rules, folder and copied keyword groups', async () => {
    runWithProfile(DEFAULT_PROFILE_ID, () =>
      saveDomainTrack({ name: 'P3 Solar', positive_keywords: ['solar'], negative_keywords: [] }, { rescore: false })
    );
    const defaults = (await request(app).get('/api/profiles/new-defaults')).body;
    expect(defaults.rules).toEqual({ excludeRepairMaintenance: true, minTenderValuePkr: 25_000_000 });
    expect(
      defaults.keyword_sources.find((s: { id: string }) => s.id === DEFAULT_PROFILE_ID).group_count
    ).toBeGreaterThan(0);

    const created = await request(app)
      .post('/api/profiles')
      .send({
        name: 'P3 Roads',
        fit_description: 'Road and bridge works.',
        opportunities_folder: 'D:\\Bids\\Roads',
        rules: { excludeRepairMaintenance: false, minTenderValuePkr: 0 },
        copy_keywords_from: DEFAULT_PROFILE_ID
      });
    expect(created.status).toBe(201);
    const id: string = created.body.id;
    expect(created.body.profiles.find((p: { id: string }) => p.id === id)).toMatchObject({
      name: 'P3 Roads',
      backfill_pending: true
    });
    expect(runWithProfile(id, () => getFitProfile())).toBe('Road and bridge works.');
    expect(runWithProfile(id, () => getProfileSetting('bid_folders_root'))).toBe('D:\\Bids\\Roads');
    expect((await request(app).get(`/api/profiles/${id}/rules`)).body).toEqual({
      excludeRepairMaintenance: false,
      minTenderValuePkr: 0
    });
    // Profile 1 keeps its own rules.
    expect((await request(app).get(`/api/profiles/${DEFAULT_PROFILE_ID}/rules`)).body.minTenderValuePkr).toBe(
      25_000_000
    );
    const copied = db.prepare('SELECT name FROM domain_tracks WHERE profile_id = ?').all(id) as { name: string }[];
    expect(copied.map(c => c.name)).toContain('P3 Solar'); // same name, so this needs group names unique per profile (P-4m)

    const dup = await request(app).post('/api/profiles').send({ name: 'p3 roads' });
    expect(dup.status).toBe(409);
    expect((await request(app).post('/api/profiles').send({ name: '   ' })).status).toBe(400);
  });

  it('shows "Also in" for tenders another profile still works on, and not once it Passed them', async () => {
    addTender(SOLAR, 'Solar pumps');
    const id = (await request(app).post('/api/profiles').send({ name: 'P3 Roads' })).body.id as string;
    upsertProfileState(SOLAR, DEFAULT_PROFILE_ID, { stage: 'New Opportunity' });
    upsertProfileState(SOLAR, id, { stage: 'New Opportunity' });
    const seen = (await request(app).get('/api/profiles/also-in').set('X-Profile-Id', DEFAULT_PROFILE_ID)).body;
    expect(seen[SOLAR]).toEqual(['P3 Roads']);
    upsertProfileState(SOLAR, id, { stage: 'Passed' });
    expect(
      (await request(app).get('/api/profiles/also-in').set('X-Profile-Id', DEFAULT_PROFILE_ID)).body[SOLAR]
    ).toBeUndefined();
  });

  it("saving the new profile's group neither back-fills old tenders nor hides any tender from Profile 1", async () => {
    addTender(SOLAR, 'Solar pumps for irrigation');
    addTender(ROADS, 'Road repair and bridges');
    upsertProfileState(SOLAR, DEFAULT_PROFILE_ID, { stage: 'New Opportunity', domain_tracks: '["Solar"]' });
    upsertProfileState(ROADS, DEFAULT_PROFILE_ID, { stage: 'New Opportunity', domain_tracks: '["Solar"]' });
    const id = (await request(app).post('/api/profiles').send({ name: 'P3 Roads' })).body.id as string;

    // Saving Profile 2's group re-scores for Profile 2 only.
    runWithProfile(id, () =>
      saveDomainTrack({ name: 'P3 Roads group', positive_keywords: ['road', 'bridges'], negative_keywords: [] })
    );
    const holds = (profile: string) =>
      (
        db
          .prepare('SELECT tender_id FROM tender_profile_state WHERE profile_id = ? AND tender_id LIKE ?')
          .all(profile, `${PREFIX}%`) as { tender_id: string }[]
      )
        .map(r => r.tender_id)
        .sort();
    expect(holds(id)).toEqual([]); // no back-fill without the yes
    expect(holds(DEFAULT_PROFILE_ID)).toEqual([ROADS, SOLAR]);
    const status = (tid: string) =>
      (db.prepare('SELECT ingestion_status AS s FROM tenders WHERE id = ?').get(tid) as { s: string }).s;
    expect([status(SOLAR), status(ROADS)]).toEqual(['ready', 'ready']); // Solar does not match Profile 2 but stays shared-visible

    // The question: the preview counts what would be added, with a rough cost, and changes nothing.
    const preview = (await request(app).get(`/api/profiles/${id}/backfill-preview`)).body;
    expect(preview).toMatchObject({ group_count: 1, open_listings: 2, matching_listings: 1, fit_checks: 1 });
    expect(preview.estimated_cost_usd).toBeGreaterThanOrEqual(0);
    expect(holds(id)).toEqual([]);

    // Yes: only the matching tender is taken up, shared columns untouched, and the profile is no longer pending.
    const applied = await request(app).post(`/api/profiles/${id}/backfill`).send({ action: 'apply' });
    expect(applied.body).toEqual({ profile_id: id, added: 1 });
    expect(holds(id)).toEqual([ROADS]);
    expect([status(SOLAR), status(ROADS)]).toEqual(['ready', 'ready']);
    expect((await request(app).post(`/api/profiles/${id}/backfill`).send({ action: 'apply' })).status).toBe(409);
    expect(
      (await request(app).get('/api/profiles')).body.profiles.find((p: { id: string }) => p.id === id).backfill_pending
    ).toBe(false);

    // Once the profile no longer matches a tender that Profile 1 also holds, only Profile 2 lets go of it.
    runWithProfile(id, () =>
      saveDomainTrack({ name: 'P3 Roads group', positive_keywords: ['zzz-nothing'], negative_keywords: [] })
    );
    expect(holds(id)).toEqual([]);
    expect(holds(DEFAULT_PROFILE_ID)).toEqual([ROADS, SOLAR]);
    expect(status(ROADS)).toBe('ready');
  });

  it('a profile that already took up old tenders gets its own row for a new match and never changes what another profile sees (P3R-1, P3R-2)', async () => {
    const READY = `${PREFIX}ready-wide`;
    const HIDDEN = `${PREFIX}hidden-wide`;
    const OWN = `${PREFIX}own-hidden`;
    addTender(READY, 'Wide road works');
    addTender(HIDDEN, 'Wide road survey');
    addTender(OWN, 'Wide road signage');
    db.prepare("UPDATE tenders SET ingestion_status = 'awaiting_scope' WHERE id IN (?, ?)").run(HIDDEN, OWN);
    upsertProfileState(READY, DEFAULT_PROFILE_ID, { stage: 'New Opportunity', domain_tracks: '["Solar"]' });
    upsertProfileState(HIDDEN, DEFAULT_PROFILE_ID, { stage: 'New Opportunity', domain_tracks: '["Solar"]' });
    const id = (await request(app).post('/api/profiles').send({ name: 'P3 Roads' })).body.id as string;
    db.prepare('DELETE FROM tender_profile_state WHERE tender_id = ? AND profile_id = ?').run(OWN, DEFAULT_PROFILE_ID);
    upsertProfileState(OWN, id, { stage: 'New Opportunity' }); // only Profile 2 holds this hidden one
    setProfileBackfillState(id, 'done');

    runWithProfile(id, () =>
      saveDomainTrack({ name: 'P3 Wide group', positive_keywords: ['wide'], negative_keywords: [] })
    );

    const holds = (profile: string) =>
      (
        db
          .prepare('SELECT tender_id FROM tender_profile_state WHERE profile_id = ? AND tender_id LIKE ?')
          .all(profile, `${PREFIX}%`) as { tender_id: string }[]
      )
        .map(r => r.tender_id)
        .sort();
    const status = (tid: string) =>
      (db.prepare('SELECT ingestion_status AS s FROM tenders WHERE id = ?').get(tid) as { s: string }).s;
    // Profile 2 now holds every tender its group matches; Profile 1 keeps exactly what it had.
    expect(holds(id)).toEqual([HIDDEN, OWN, READY].sort());
    expect(holds(DEFAULT_PROFILE_ID)).toEqual([HIDDEN, READY].sort());
    // The shared status changes only for the tender no other profile holds; the one Profile 1 holds stays as it was.
    expect([status(READY), status(HIDDEN), status(OWN)]).toEqual(['ready', 'awaiting_scope', 'ready']);
  });

  it('"not now" keeps old tenders out even when keyword groups are saved later', async () => {
    addTender(ROADS, 'Road repair and bridges');
    upsertProfileState(ROADS, DEFAULT_PROFILE_ID, { stage: 'New Opportunity' });
    const id = (await request(app).post('/api/profiles').send({ name: 'P3 Roads' })).body.id as string;
    await request(app).post(`/api/profiles/${id}/backfill`).send({ action: 'skip' });
    runWithProfile(id, () =>
      saveDomainTrack({ name: 'P3 Roads group', positive_keywords: ['road'], negative_keywords: [] })
    );
    const n = (
      db.prepare('SELECT COUNT(*) AS n FROM tender_profile_state WHERE profile_id = ?').get(id) as { n: number }
    ).n;
    expect(n).toBe(0);
    expect(
      (await request(app).get('/api/profiles')).body.profiles.find((p: { id: string }) => p.id === id).backfill_pending
    ).toBe(true);
  });
});
