import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildFitSpendReportForTests, cleanupP4a, P1, P2, PREFIX, seedTender } from './profile-p4a-helpers.js';
import {
  db,
  getAllDomainTracks,
  getExcludedTenderIds,
  getRulesForEveryProfile,
  getRulesForProfile,
  initDatabase,
  listKeywordChanges,
  listTriageDecisions,
  listTriageTrainingData,
  recordAiUsage,
  recordKeywordHistoryEntry,
  saveDomainTrack,
  deleteDomainTrack,
  setRulesForProfile
} from '../../src/server/db/index.js';
import { runWithProfile } from '../../src/server/db/profileContext.js';
import { getMatchTracksByProfile } from '../../src/server/db/repositories/trackRulesRepo.js';
import { matchScopeForProfiles } from '../../src/server/scrapers/ingest/profileIngest.js';
import { DEFAULT_PROFILE_RULES } from '../../src/shared/profileAdmin.js';

/** P-4a: each profile has its own exclusion rules, keyword groups and history, Track/Pass log and fit spend. */
describe('per-profile rules (P-4a)', () => {
  beforeAll(() => {
    initDatabase();
  });
  beforeEach(() => {
    cleanupP4a();
    db.prepare("INSERT INTO profiles (id, name, is_default) VALUES (?, 'Second', 0)").run(P2);
  });
  afterAll(cleanupP4a);

  it('an unset rule means the default and each profile keeps its own', () => {
    expect(getRulesForProfile(P2)).toEqual(DEFAULT_PROFILE_RULES);
    setRulesForProfile(P2, { excludeRepairMaintenance: false, minTenderValuePkr: 100_000_000 });
    expect(getRulesForProfile(P2)).toEqual({ excludeRepairMaintenance: false, minTenderValuePkr: 100_000_000 });
    expect(getRulesForProfile(P1)).toEqual(DEFAULT_PROFILE_RULES);
    expect(getRulesForEveryProfile().get(P2)?.minTenderValuePkr).toBe(100_000_000);
    setRulesForProfile(P2, { minTenderValuePkr: 0 });
    expect(getRulesForProfile(P2)).toEqual({ excludeRepairMaintenance: false, minTenderValuePkr: 0 });
  });

  it('a profile whose own rules exclude a listing does not get it, another profile still does', () => {
    db.prepare(
      `INSERT INTO domain_tracks (id, name, positive_keywords, negative_keywords, is_active, profile_id)
       VALUES (?, 'P4A Water', '["water"]', '[]', 1, ?), (?, 'P4A Water 2', '["water"]', '[]', 1, ?)`
    ).run(`${PREFIX}g1`, P1, `${PREFIX}g2`, P2);
    const tracks = [...getMatchTracksByProfile().values()].flat();
    const listing = {
      title: 'Supply of water pumps',
      organization: 'Works Dept',
      description: '',
      directUrl: 'https://example.com/p4a',
      estimatedValue: 'PKR 40 million'
    };
    const both = matchScopeForProfiles(listing, 'Supply of water pumps for villages', tracks);
    expect(both.map(m => m.profileId).sort()).toEqual([P1, P2].sort());
    setRulesForProfile(P2, { minTenderValuePkr: 100_000_000 });
    const onlyFirst = matchScopeForProfiles(listing, 'Supply of water pumps for villages', tracks);
    expect(onlyFirst.map(m => m.profileId)).toEqual([P1]);
  });

  it('the clean-up moves a listing only when every profile holding it excludes it', () => {
    seedTender('mr', 'Repair of district road', [P1, P2]);
    expect(getExcludedTenderIds(5000).repair_maintenance).toContain(`${PREFIX}mr`);
    setRulesForProfile(P2, { excludeRepairMaintenance: false });
    expect(getExcludedTenderIds(5000).repair_maintenance).not.toContain(`${PREFIX}mr`);
    // Only profile 1 holds this one, so only profile 1's rules count.
    seedTender('mr1', 'Repair of school building', [P1]);
    expect(getExcludedTenderIds(5000).repair_maintenance).toContain(`${PREFIX}mr1`);
  });

  it("keyword groups, history, the Track/Pass log and learned priority are each profile's own", () => {
    const own = (profileId: string) => runWithProfile(profileId, () => getAllDomainTracks().map(t => t.name));
    runWithProfile(P1, () =>
      saveDomainTrack({ name: 'P4A Solar', positive_keywords: ['solar'], negative_keywords: [] }, { rescore: false })
    );
    expect(own(P2).filter(n => n.startsWith('P4A'))).toEqual([]); // a new profile starts empty
    // A group name is unique across profiles, so the second profile is told plainly to pick another.
    expect(() =>
      runWithProfile(P2, () =>
        saveDomainTrack({ name: 'p4a solar', positive_keywords: ['pv'], negative_keywords: [] }, { rescore: false })
      )
    ).toThrow(/already exists in another profile/);
    const p2Id = runWithProfile(P2, () =>
      saveDomainTrack({ name: 'P4A Wind', positive_keywords: ['wind'], negative_keywords: [] }, { rescore: false })
    );
    expect(own(P1).filter(n => n.startsWith('P4A'))).toEqual(['P4A Solar']);
    expect(own(P2).filter(n => n.startsWith('P4A'))).toEqual(['P4A Wind']);
    // One profile cannot edit or delete the other's group.
    const p1Id = getAllDomainTracks().find(t => t.name === 'P4A Solar')?.id as string;
    expect(p1Id).not.toBe(p2Id);
    expect(() =>
      runWithProfile(P2, () =>
        saveDomainTrack(
          { id: p1Id, name: 'Hijack', positive_keywords: ['x'], negative_keywords: [] },
          { rescore: false }
        )
      )
    ).toThrow(/another profile/);
    runWithProfile(P2, () => deleteDomainTrack(p1Id, { rescore: false }));
    expect(own(P1).filter(n => n.startsWith('P4A'))).toEqual(['P4A Solar']);
    runWithProfile(P2, () => deleteDomainTrack(p2Id, { rescore: false }));
    expect(own(P2).filter(n => n.startsWith('P4A'))).toEqual([]);

    const note = (profileId: string, summary: string) =>
      runWithProfile(profileId, () =>
        recordKeywordHistoryEntry({
          changedAt: new Date().toISOString(),
          summary,
          items: [{ trackId: 'x', trackName: 'x', action: 'update', changes: [], recorded: true } as never]
        })
      );
    note(P1, 'P4A one');
    note(P2, 'P4A two');
    const seen = (profileId: string) =>
      runWithProfile(profileId, () => listKeywordChanges(200).map(e => e.summary)).filter(s => s.startsWith('P4A'));
    expect(seen(P1)).toEqual(['P4A one']);
    expect(seen(P2)).toEqual(['P4A two']);

    const decide = (id: string, profileId: string, decision: string) =>
      db
        .prepare(
          `INSERT INTO triage_decisions (id, tender_id, decision, new_status, profile_id) VALUES (?, ?, ?, 'Passed', ?)`
        )
        .run(`${PREFIX}${id}`, `${PREFIX}t-${id}`, decision, profileId);
    decide('d1', P1, 'pass');
    decide('d2', P2, 'track');
    const log = (profileId: string) =>
      runWithProfile(profileId, () => listTriageDecisions().map(d => d.id)).filter(i => i.startsWith(PREFIX));
    expect(log(P1)).toEqual([`${PREFIX}d1`]);
    expect(log(P2)).toEqual([`${PREFIX}d2`]);
    const learned = (profileId: string) =>
      runWithProfile(profileId, () => listTriageTrainingData().map(d => d.tenderId)).filter(i => i.startsWith(PREFIX));
    expect(learned(P1)).toEqual([`${PREFIX}t-d1`]);
    expect(learned(P2)).toEqual([`${PREFIX}t-d2`]);
  });

  it('fit spend is reported per profile and warns over $1 a day without stopping anything', () => {
    const day = '2099-02-03';
    recordAiUsage({
      toolId: 'tender_fit',
      provider: 'openai',
      model: 'deepseek-flash',
      promptTokens: 1000,
      pktDate: day
    });
    runWithProfile(P2, () =>
      recordAiUsage({
        toolId: 'tender_fit',
        provider: 'openai',
        model: 'deepseek-flash',
        promptTokens: 1000,
        pktDate: day
      })
    );
    db.prepare('UPDATE ai_usage_logs SET estimated_cost_usd = 0.4 WHERE pkt_date = ? AND profile_id = ?').run(day, P1);
    db.prepare('UPDATE ai_usage_logs SET estimated_cost_usd = 1.6 WHERE pkt_date = ? AND profile_id = ?').run(day, P2);
    const report = buildFitSpendReportForTests(day);
    const byId = Object.fromEntries(report.profiles.map(p => [p.profileId, p]));
    expect(report.warningUsd).toBe(1);
    expect(byId[P1]).toMatchObject({ todayUsd: 0.4, overWarning: false });
    expect(byId[P2]).toMatchObject({ todayUsd: 1.6, overWarning: true });
    db.prepare('DELETE FROM ai_usage_logs WHERE pkt_date = ?').run(day);
  });
});
