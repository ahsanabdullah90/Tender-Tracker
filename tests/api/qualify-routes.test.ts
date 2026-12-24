import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { createFirmFact, db, initDatabase, upsertCompany } from '../../src/server/db/index.js';
import { runWithProfile } from '../../src/server/db/profileContext.js';

const P1 = 'profile-1';
const P2 = 'profile-2-qualify-api';
const TENDER = 't-qualify-api';

describe('Qualify page API (EX-1b)', () => {
  const app = createApp();
  const as = (profile: string) => ({ 'X-Profile-Id': profile });
  const cleanup = () => {
    db.prepare('DELETE FROM tender_requirements').run();
    db.prepare('DELETE FROM firm_facts').run();
    db.prepare('DELETE FROM companies').run();
    db.prepare('DELETE FROM tenders WHERE id = ?').run(TENDER);
    db.prepare('DELETE FROM profiles WHERE id = ?').run(P2);
  };

  beforeEach(() => {
    initDatabase();
    cleanup();
    db.prepare("INSERT INTO profiles (id, name, is_default) VALUES (?, 'Second', 0)").run(P2);
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, pipeline_status)
       VALUES (?, ?, 'sppra', 'SPPRA', 'Assessment services', 'Example Dept', 'https://example.com/q',
         'New Opportunity')`
    ).run(TENDER, TENDER);
  });
  afterEach(cleanup);

  const addLine = (profile: string, text: string, category: string) =>
    request(app).post(`/api/compliance/tender/${TENDER}/requirements`).set(as(profile)).send({ text, category });

  // The RFP's lines are shared by all profiles; the records they are checked against are not.
  it('checks the lines against each profile’s own records', async () => {
    runWithProfile(P1, () => {
      const company = upsertCompany({ legal_name: 'Example Assessments', short_name: 'EA' });
      createFirmFact({ company_id: company.id, fact_key: 'years_in_business', value_number: 9, period_year: 2020 });
    });
    runWithProfile(P2, () => upsertCompany({ legal_name: 'Other Works', short_name: 'OW' }));
    await addLine(P1, 'The firm must be in business for at least 5 years', 'eligibility');

    const first = await request(app).get(`/api/compliance/tender/${TENDER}/qualify`).set(as(P1));
    expect(first.status).toBe(200);
    expect(first.body.team).toEqual(['EA']);
    // The fact has no proof file, so it only counts if the client accepts the claim.
    expect(first.body.conditions).toHaveLength(1);
    expect(first.body.conditions[0]).toMatchObject({ result: 'claimed' });

    const second = await request(app).get(`/api/compliance/tender/${TENDER}/qualify`).set(as(P2));
    expect(second.body.team).toEqual(['OW']);
    expect(second.body.conditions[0]).toMatchObject({ result: 'check', claims: [] });
  });

  it('answers an unknown tender with 404 and an unread one with no lines', async () => {
    expect((await request(app).get('/api/compliance/tender/nope/qualify').set(as(P1))).status).toBe(404);
    const empty = await request(app).get(`/api/compliance/tender/${TENDER}/qualify`).set(as(P1));
    expect(empty.body).toMatchObject({ conditions: [], criteria: [], verdict: 'unknown' });
  });
});
