import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { createRuntimeContext } from '../../src/server/runtime/context.js';
import { db, initDatabase, setTenderBidTeam, upsertCompany, upsertKnowledgeCard } from '../../src/server/db/index.js';

describe('Firm Vault projects register API (V1)', () => {
  const app = createApp(createRuntimeContext());
  let companyId = '';

  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM firm_projects').run();
    db.prepare('DELETE FROM tender_bid_teams').run();
    db.prepare('DELETE FROM knowledge_cards').run();
    db.prepare('DELETE FROM companies').run();
    db.prepare('DELETE FROM tenders').run();
    companyId = upsertCompany({ legal_name: 'DNK Education Services', short_name: 'DNK' }).id;
  });

  it('creates, lists, updates and deletes a project', async () => {
    const created = await request(app)
      .post('/api/vault/projects')
      .send({
        company_id: companyId,
        title: 'LMS for teachers',
        value_pkr: 40_000_000,
        end_date: '2025-06-30',
        role: 'lead'
      });
    expect(created.status).toBe(201);
    const id = created.body.project.id as string;

    const list = await request(app).get(`/api/vault/projects?companyId=${companyId}`);
    expect(list.status).toBe(200);
    expect(list.body.projects).toHaveLength(1);

    const updated = await request(app)
      .put(`/api/vault/projects/${id}`)
      .send({ title: 'LMS for teachers, phase 2', sector: 'Education', value_pkr: null });
    expect(updated.status).toBe(200);
    expect(updated.body.project).toMatchObject({
      title: 'LMS for teachers, phase 2',
      sector: 'Education',
      value_pkr: null
    });

    expect((await request(app).put('/api/vault/projects/nope').send({ title: 'x' })).status).toBe(404);
    expect((await request(app).delete(`/api/vault/projects/${id}`)).body.success).toBe(true);
    expect((await request(app).delete(`/api/vault/projects/${id}`)).status).toBe(404);
  });

  it('refuses bad records in plain words', async () => {
    expect((await request(app).post('/api/vault/projects').send({ company_id: 'nobody', title: 'x' })).status).toBe(
      404
    );
    const noTitle = await request(app).post('/api/vault/projects').send({ company_id: companyId });
    expect(noTitle.status).toBe(400);
    const badDate = await request(app)
      .post('/api/vault/projects')
      .send({ company_id: companyId, title: 'x', end_date: '31-05-2024' });
    expect(badDate.status).toBe(400);
    expect(badDate.body.error?.message ?? badDate.body.error).toContain('YYYY-MM-DD');
    const badShare = await request(app)
      .post('/api/vault/projects')
      .send({ company_id: companyId, title: 'x', jv_share_pct: 250 });
    expect(badShare.status).toBe(400);
    const badCert = await request(app)
      .post('/api/vault/projects')
      .send({ company_id: companyId, title: 'x', certificate_item_id: 'no-such-document' });
    expect(badCert.status).toBe(400);
  });

  it('suggests drafts from project cards and confirms each one only when asked', async () => {
    const card = upsertKnowledgeCard({
      company_id: companyId,
      card_type: 'project_credential',
      title: 'Teacher portal',
      fields: { client: 'Education Department', contract_value_pkr: 'PKR 20 million' }
    });
    const suggestions = await request(app).get('/api/vault/projects/suggestions');
    expect(suggestions.status).toBe(200);
    expect(suggestions.body.suggestions).toHaveLength(1);
    expect(suggestions.body.suggestions[0]).toMatchObject({
      source_card_id: card.id,
      missing: ['completion date', 'sector']
    });
    expect((await request(app).get('/api/vault/projects')).body.projects).toHaveLength(0);

    const draft = suggestions.body.suggestions[0].draft;
    const confirmed = await request(app)
      .post('/api/vault/projects')
      .send({ ...draft, sector: 'Education', end_date: '2025-01-31' });
    expect(confirmed.status).toBe(201);
    expect(confirmed.body.project.source_card_id).toBe(card.id);
    expect((await request(app).get('/api/vault/projects/suggestions')).body.suggestions).toHaveLength(0);
    expect((await request(app).post('/api/vault/projects').send(draft)).status).toBe(409);
  });

  it('ranks the bid team’s projects for a tender, using the RFP clause when the tender has one', async () => {
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, reference_no, title, organization, portal_id, portal_name, direct_url,
        domain_tracks, matched_keywords, match_score, pipeline_status, eligibility_report)
       VALUES ('t-rank', 'c-t-rank', 'R-1', 'Learning management system for education', 'HED KP', 'kppra', 'KPPRA',
        'https://example.test/t', '[]', '[]', 80, 'Under Review', ?)`
    ).run(
      JSON.stringify({
        generated_at: '2026-12-01T00:00:00Z',
        model: 'bid-brief',
        verdict: 'unclear',
        summary: '',
        lead: null,
        partner: null,
        clauses: [],
        rules: {
          clauses: [
            {
              kind: 'similar_projects',
              requirement: 'Two similar LMS assignments in the last 5 years',
              count: 2,
              minProjectValuePkr: 20_000_000,
              citation: null
            }
          ],
          jv: { allowed: null, maxPartners: null, leadSharePct: null, citation: null }
        }
      })
    );
    setTenderBidTeam('t-rank', [{ company_id: companyId, role: 'lead' }]);
    const other = upsertCompany({ legal_name: 'Not on the team', short_name: 'NOT' }).id;
    const now = new Date();
    const recent = `${now.getUTCFullYear() - 1}-06-30`;
    for (const [company, title, value] of [
      [companyId, 'LMS rollout', 30_000_000],
      [companyId, 'Road survey', 90_000_000],
      [other, 'LMS elsewhere', 99_000_000]
    ] as const) {
      await request(app)
        .post('/api/vault/projects')
        .send({ company_id: company, title, value_pkr: value, end_date: recent });
    }

    const ranked = await request(app).get('/api/vault/projects/rank/t-rank');
    expect(ranked.status).toBe(200);
    expect(ranked.body.considered).toBe(2);
    expect(ranked.body.criteria).toMatchObject({ count: 2, minValuePkr: 20_000_000, recentYears: 5 });
    expect(ranked.body.best[0].project.title).toBe('LMS rollout');
    expect(ranked.body.best[0].reasons.join(' ')).toContain('Same subject');
    expect((await request(app).get('/api/vault/projects/rank/missing')).status).toBe(404);
  });
});
