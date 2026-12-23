import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { db, initDatabase } from '../../src/server/db/index.js';
import { DEFAULT_PROFILE_ID } from '../../src/shared/profiles.js';

/** P-4b: the Vault shows each profile only its own firms; a JV partner can be shared with another profile. */
const P1 = DEFAULT_PROFILE_ID;
const P2 = 'profile-2-vault-routes';

function cleanup() {
  db.prepare(
    "DELETE FROM company_profiles WHERE company_id IN (SELECT id FROM companies WHERE legal_name LIKE 'P4B %')"
  ).run();
  db.prepare("DELETE FROM companies WHERE legal_name LIKE 'P4B %'").run();
  db.prepare('DELETE FROM profiles WHERE id = ?').run(P2);
}

describe('Firm Vault per profile (P-4b)', () => {
  const app = createApp();
  beforeAll(() => {
    initDatabase();
  });
  beforeEach(() => {
    cleanup();
    db.prepare("INSERT INTO profiles (id, name, is_default) VALUES (?, 'Second', 0)").run(P2);
  });
  afterAll(cleanup);

  const as = (profile: string) => ({ 'X-Profile-Id': profile });
  const namesFor = async (profile: string) =>
    ((await request(app).get('/api/vault/companies').set(as(profile))).body as { legal_name: string }[])
      .map(c => c.legal_name)
      .filter(n => n.startsWith('P4B '));

  it("lists only the profile's own firms and refuses to edit another profile's firm", async () => {
    const created = await request(app)
      .post('/api/vault/companies')
      .set(as(P1))
      .send({ legal_name: 'P4B Alpha', short_name: 'Alpha' });
    expect(created.status).toBe(201);
    expect(await namesFor(P1)).toEqual(['P4B Alpha']);
    expect(await namesFor(P2)).toEqual([]);

    const edit = await request(app)
      .post('/api/vault/companies')
      .set(as(P2))
      .send({ id: created.body.company.id, legal_name: 'P4B Hijack', short_name: 'H' });
    expect(edit.status).toBe(404);
    const del = await request(app).delete(`/api/vault/companies/${created.body.company.id}`).set(as(P2));
    expect(del.status).toBe(404);
    expect(await namesFor(P1)).toEqual(['P4B Alpha']);
  });

  it('shares a JV partner with another profile, but never an own firm', async () => {
    const partner = await request(app)
      .post('/api/vault/companies')
      .set(as(P1))
      .send({ legal_name: 'P4B Partner', short_name: 'Partner', firm_role: 'jv_partner' });
    const own = await request(app)
      .post('/api/vault/companies')
      .set(as(P1))
      .send({ legal_name: 'P4B Own', short_name: 'Own' });

    const bad = await request(app)
      .post(`/api/vault/companies/${own.body.company.id}/share`)
      .set(as(P1))
      .send({ profile_id: P2 });
    expect(bad.status).toBe(404);
    const unknown = await request(app)
      .post(`/api/vault/companies/${partner.body.company.id}/share`)
      .set(as(P1))
      .send({ profile_id: 'no-such-profile' });
    expect(unknown.status).toBe(404);

    const ok = await request(app)
      .post(`/api/vault/companies/${partner.body.company.id}/share`)
      .set(as(P1))
      .send({ profile_id: P2 });
    expect(ok.status).toBe(200);
    expect(await namesFor(P2)).toEqual(['P4B Partner']);
  });
});
