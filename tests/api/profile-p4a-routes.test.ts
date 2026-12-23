import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { db, initDatabase, recordAiUsage } from '../../src/server/db/index.js';
import { recordFilteredTender } from '../../src/server/db/repositories/filteredTendersRepo.js';
import { rescueListingForProfile } from '../../src/server/db/repositories/listingFitRepo.js';
import { getPktDateKey } from '../../src/shared/pktDate.js';
import { runWithProfile } from '../../src/server/db/profileContext.js';

const P1 = 'profile-1';
const P2 = 'profile-2-p4a-api';
const ID = 't-p4a-api-listing';

describe('P-4a routes: profile rules, fit spend, Filtered list per profile', () => {
  const app = createApp();
  const as = (profile: string) => ({ 'X-Profile-Id': profile });
  const cleanup = () => {
    db.prepare('DELETE FROM tenders WHERE id = ?').run(ID);
    db.prepare('DELETE FROM filtered_tenders WHERE id = ?').run(ID);
    db.prepare('DELETE FROM filtered_listing_fit WHERE listing_id = ?').run(ID);
    db.prepare(`DELETE FROM app_settings WHERE key LIKE '%:${P2}'`).run();
    db.prepare('DELETE FROM ai_usage_logs WHERE profile_id = ?').run(P2);
    db.prepare('DELETE FROM profiles WHERE id = ?').run(P2);
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
    db.prepare("INSERT INTO profiles (id, name, is_default) VALUES (?, 'Second', 0)").run(P2);
  });
  afterEach(cleanup);

  it("GET and PUT /api/profile-rules read and save only the requesting profile's rules", async () => {
    const first = await request(app).get('/api/profile-rules').set(as(P2));
    expect(first.status).toBe(200);
    expect(first.body).toEqual({
      profileId: P2,
      rules: { excludeRepairMaintenance: true, minTenderValuePkr: 25_000_000 }
    });
    const saved = await request(app)
      .put('/api/profile-rules')
      .set(as(P2))
      .send({ excludeRepairMaintenance: false, minTenderValuePkr: 5_000_000 });
    expect(saved.status).toBe(200);
    expect(saved.body.rules).toEqual({ excludeRepairMaintenance: false, minTenderValuePkr: 5_000_000 });
    const other = await request(app).get('/api/profile-rules').set(as(P1));
    expect(other.body.rules).toEqual({ excludeRepairMaintenance: true, minTenderValuePkr: 25_000_000 });
    expect((await request(app).put('/api/profile-rules').set(as(P2)).send({ minTenderValuePkr: -1 })).status).toBe(400);
    expect((await request(app).put('/api/profile-rules').set(as(P2)).send({ minTenderValuePkr: 0 })).status).toBe(200);
  });

  it('GET /api/ai/fit-spend lists each profile with a warning flag and marks the profile asking', async () => {
    runWithProfile(P2, () =>
      recordAiUsage({ toolId: 'tender_fit', provider: 'openai', model: 'deepseek-flash', promptTokens: 1000 })
    );
    db.prepare('UPDATE ai_usage_logs SET estimated_cost_usd = 1.25 WHERE profile_id = ? AND pkt_date = ?').run(
      P2,
      getPktDateKey()
    );
    const res = await request(app).get('/api/ai/fit-spend').set(as(P2));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ warningUsd: 1, activeProfileId: P2 });
    const second = res.body.profiles.find((p: { profileId: string }) => p.profileId === P2);
    expect(second).toMatchObject({ todayUsd: 1.25, overWarning: true });
    const first = res.body.profiles.find((p: { profileId: string }) => p.profileId === P1);
    expect(first.overWarning).toBe(false);
  });

  it("P2D-1: a listing leaves a profile's Filtered list, count and KPI once that profile holds the tender", async () => {
    recordFilteredTender({
      id: ID,
      title: 'Supply of solar panels',
      organization: 'Works Department',
      portal_id: 'sppra',
      portal_name: 'SPPRA',
      direct_url: 'https://example.com/p4a',
      closing_date: '2099-01-15T09:00:00.000Z',
      reason: 'no_keyword'
    });
    const listed = async (profile: string) => {
      const res = await request(app).get('/api/tenders/filtered').set(as(profile));
      const kpi = await request(app).get('/api/kpis').set(as(profile));
      return { ids: res.body.items.map((i: { id: string }) => i.id), total: res.body.total, kpi: kpi.body.filteredOut };
    };
    expect((await listed(P1)).ids).toContain(ID);
    expect((await listed(P2)).ids).toContain(ID);
    const verdict = { score: 80, reason: 'fits', sector: 'Energy', workType: 'Supply' };
    expect(rescueListingForProfile(ID, { profileId: P1, verdict, review: false })).toBe(true);
    const one = await listed(P1);
    expect(one.ids).not.toContain(ID);
    expect(one.kpi.total).toBe(one.total);
    const two = await listed(P2);
    expect(two.ids).toContain(ID);
    expect(two.kpi.total).toBe(two.total);
  });
});
