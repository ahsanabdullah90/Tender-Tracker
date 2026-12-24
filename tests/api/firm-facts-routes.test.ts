import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { createRuntimeContext } from '../../src/server/runtime/context.js';
import { db, initDatabase, upsertCompany } from '../../src/server/db/index.js';

describe('Fact register API (EX-1a)', () => {
  const app = createApp(createRuntimeContext());
  let companyId = '';

  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM firm_facts').run();
    db.prepare('DELETE FROM companies').run();
    db.prepare('DELETE FROM tenders').run();
    companyId = upsertCompany({ legal_name: 'Example Assessments', short_name: 'EA' }).id;
  });

  const fact = () => ({
    company_id: companyId,
    fact_key: 'years_in_business',
    value_number: 9,
    period_year: 2020
  });

  it('records, lists, edits and deletes a fact', async () => {
    const created = await request(app).post('/api/vault/facts').send(fact());
    expect(created.status).toBe(201);
    const id = created.body.id as string;

    const list = await request(app).get(`/api/vault/facts?companyId=${companyId}`);
    expect(list.body).toHaveLength(1);

    const edited = await request(app)
      .put(`/api/vault/facts/${id}`)
      .send({ ...fact(), company_id: undefined, value_number: 10 });
    expect(edited.status).toBe(200);
    expect(edited.body.value_number).toBe(10);

    expect((await request(app).delete(`/api/vault/facts/${id}`)).status).toBe(200);
    expect((await request(app).delete(`/api/vault/facts/${id}`)).status).toBe(404);
  });

  it('answers a second value with 409 and a fact without a value with 400', async () => {
    await request(app).post('/api/vault/facts').send(fact());
    const second = await request(app)
      .post('/api/vault/facts')
      .send({ ...fact(), value_number: 11 });
    expect(second.status).toBe(409);
    expect(second.body.message).toContain('9 years');
    const empty = await request(app)
      .post('/api/vault/facts')
      .send({ ...fact(), fact_key: 'professional_staff', value_number: null });
    expect(empty.status).toBe(400);
    const unknown = await request(app)
      .post('/api/vault/facts')
      .send({ ...fact(), fact_key: 'annual_turnover' });
    expect(unknown.status).toBe(400);
    expect((await request(app).get('/api/vault/facts/project-counts')).body).toEqual([]);
  });

  it('lets the operator set the scoring and bands of a matrix line', async () => {
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, pipeline_status,
         ingestion_status, attachment_urls, domain_tracks, matched_keywords, match_score)
       VALUES ('t-facts-api', 't-facts-api', 'sppra', 'SPPRA', 'Assessment services', 'Example Dept',
         'https://example.com/a', 'New Opportunity', 'ready', '[]', '[]', '[]', 60)`
    ).run();
    const added = await request(app)
      .post('/api/compliance/tender/t-facts-api/requirements')
      .send({ text: 'Number of similar assignments completed', category: 'technical' });
    expect(added.status).toBeLessThan(300);
    const id = added.body.rows[0].id as string;

    const set = await request(app)
      .patch(`/api/compliance/requirements/${id}`)
      .send({ scoring: 'counted', score_unit: 'contracts', band_lines: '1-3 = 10\n4+ = 20' });
    expect(set.status).toBe(200);
    expect(set.body.rows[0]).toMatchObject({ scoring: 'counted' });
    expect(set.body.rows[0].bands).toHaveLength(2);
    expect(set.body.rows[0]).toMatchObject({ score_unit: 'contracts', scoring_by_hand: true });

    const rule = await request(app)
      .patch(`/api/compliance/requirements/${id}`)
      .send({ band_lines: '2 per contract, up to 10' });
    expect(rule.body.rows[0]).toMatchObject({ per_item_marks: 2, per_item_cap: 10, bands: [] });

    const bad = await request(app).patch(`/api/compliance/requirements/${id}`).send({ band_lines: 'plenty' });
    expect(bad.status).toBe(400);
  });
});
