import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import {
  db,
  getTenderKeyPositions,
  initDatabase,
  listFirmPersonnel,
  setTenderBidTeam,
  upsertCompany,
  upsertKnowledgeCard
} from '../../src/server/db/index.js';
import { buildTeamCvRows } from '../../src/server/services/personnel/personnelService.js';
import { parseKeyPositionsJson } from '../../src/server/services/personnel/keyPositionExtractor.js';
import { createRuntimeContext } from '../../src/server/runtime/context.js';

const TENDER = 'tender-personnel-1';

describe('Firm Vault personnel database (V2)', () => {
  const app = createApp(createRuntimeContext());
  let companyId = '';

  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM firm_personnel').run();
    db.prepare('DELETE FROM tender_key_positions').run();
    db.prepare('DELETE FROM tender_bid_teams').run();
    db.prepare('DELETE FROM knowledge_cards').run();
    db.prepare('DELETE FROM companies').run();
    db.prepare('DELETE FROM tenders WHERE id = ?').run(TENDER);
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, reference_no, title, organization, portal_id, portal_name, direct_url, pipeline_status)
       VALUES (?, ?, 'REF-P-1', 'Personnel tender', 'HED KP', 'kppra', 'KPPRA', 'https://example.com/p', 'Planned')`
    ).run(TENDER, TENDER);
    companyId = upsertCompany({ legal_name: 'DNK Education Services', short_name: 'DNK' }).id;
  });

  const body = (over: Record<string, unknown> = {}) => ({
    company_id: companyId,
    full_name: 'Ayesha Khan',
    degrees: [{ level: 'masters', title: 'MSc Environmental Engineering' }],
    total_years: 16,
    languages: ['English', 'Urdu'],
    availability: 'available',
    confirmed: true,
    notes: '',
    roles: [
      { title: 'Team Leader', organization: 'UNDP', project: 'KP Water', start_date: '2018-01-01', end_date: null }
    ],
    ...over
  });

  it('saves, lists, confirms and deletes a person with their positions', async () => {
    const created = await request(app)
      .post('/api/personnel')
      .send(body({ confirmed: false }));
    expect(created.status).toBe(201);
    expect(created.body.confirmed).toBe(0);
    expect(created.body.roles).toHaveLength(1);
    expect(created.body.degrees[0].level).toBe('masters');

    const id = created.body.id as string;
    expect((await request(app).get('/api/personnel?confirmedOnly=true')).body).toEqual([]);

    const confirmed = await request(app).post(`/api/personnel/${id}/confirm`).send({ confirmed: true });
    expect(confirmed.body.confirmed).toBe(1);
    expect((await request(app).get(`/api/personnel?companyId=${companyId}&confirmedOnly=true`)).body).toHaveLength(1);

    const edited = await request(app)
      .post('/api/personnel')
      .send(body({ id, total_years: 17, roles: [] }));
    expect(edited.status).toBe(200);
    expect(edited.body.total_years).toBe(17);
    expect(edited.body.roles).toEqual([]);

    expect((await request(app).delete(`/api/personnel/${id}`)).status).toBe(200);
    expect((await request(app).delete(`/api/personnel/${id}`)).status).toBe(404);
  });

  it('rejects an unknown company and an unknown person to edit', async () => {
    expect(
      (
        await request(app)
          .post('/api/personnel')
          .send(body({ company_id: 'nope' }))
      ).status
    ).toBe(404);
    expect(
      (
        await request(app)
          .post('/api/personnel')
          .send(body({ id: 'ghost' }))
      ).status
    ).toBe(404);
    expect((await request(app).post('/api/personnel').send({ company_id: companyId })).status).toBe(400);
  });

  it('suggests drafts from CV cards without saving anything', async () => {
    upsertKnowledgeCard({
      company_id: companyId,
      card_type: 'personnel_cv',
      title: 'Bilal Raza — Procurement Expert',
      source_item_id: null,
      verified: 0,
      valid_until: null,
      fields: { full_name: 'Bilal Raza', proposed_role: 'Procurement Expert', experience: '12 years' }
    });
    const res = await request(app).get(`/api/personnel/suggestions?companyId=${companyId}`);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject({ full_name: 'Bilal Raza', total_years: 12 });
    expect(listFirmPersonnel()).toEqual([]);

    // Once saved from the draft, the card is no longer suggested.
    const draft = res.body[0];
    await request(app)
      .post('/api/personnel')
      .send(body({ full_name: draft.full_name, source_card_id: draft.source_card_id, roles: draft.roles }));
    expect((await request(app).get(`/api/personnel/suggestions?companyId=${companyId}`)).body).toEqual([]);
    expect((await request(app).get('/api/personnel/suggestions?companyId=nope')).status).toBe(404);
  });

  it('keeps hand-typed key positions, cleans them, and matches people to them', async () => {
    await request(app).post('/api/personnel').send(body());
    const put = await request(app)
      .put(`/api/personnel/tender/${TENDER}/key-positions`)
      .send({
        positions: [
          { title: 'Team Leader', min_years: 15, min_degree: 'masters' },
          { title: 'Hydrologist', min_years: 10, min_degree: 'nonsense', similar_roles: ['Water Expert'] },
          { title: '   ' }
        ]
      });
    expect(put.status).toBe(200);
    expect(put.body.source).toBe('manual');
    expect(put.body.positions).toHaveLength(2);
    expect(put.body.positions[1].min_degree).toBeNull();
    expect(getTenderKeyPositions(TENDER)?.positions).toHaveLength(2);

    const match = await request(app).get(`/api/personnel/tender/${TENDER}/match`);
    expect(match.status).toBe(200);
    expect(match.body.matches[0].assigned.full_name).toBe('Ayesha Khan');
    expect(match.body.matches[1].assigned).toBeNull();
    expect(match.body.gap_count).toBe(1);
  });

  it('answers 404 for an unknown tender and 422 when the AI cannot read the RFP', async () => {
    expect((await request(app).get('/api/personnel/tender/missing/match')).status).toBe(404);
    expect((await request(app).get('/api/personnel/tender/missing/key-positions')).status).toBe(404);
    const noText = await request(app).post(`/api/personnel/tender/${TENDER}/key-positions/extract`).send({});
    expect(noText.status).toBe(422);
  });

  it('builds TECH-5/6 rows from the assigned confirmed person and leaves gaps explicit', async () => {
    setTenderBidTeam(TENDER, [{ company_id: companyId, role: 'lead' }]);
    await request(app).post('/api/personnel').send(body());
    await request(app)
      .put(`/api/personnel/tender/${TENDER}/key-positions`)
      .send({
        positions: [
          { title: 'Team Leader', min_years: 15, min_degree: 'masters' },
          { title: 'Hydrologist', min_years: 10 }
        ]
      });
    const rows = buildTeamCvRows(TENDER);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      position: 'Team Leader',
      full_name: 'Ayesha Khan',
      qualification: 'MSc Environmental Engineering',
      experience: '16 years'
    });
    expect(rows[1].full_name).toBe('');
    expect(rows[1].flags.length).toBeGreaterThan(0);
    expect(rows[0].company_name).toBe('DNK');
  });

  it('with no bid team, considers only the Primary company people and names the firm (V2-2)', async () => {
    const sister = upsertCompany({
      legal_name: 'Sister Consulting',
      short_name: 'Sister',
      firm_role: 'own_sister'
    } as Parameters<typeof upsertCompany>[0]).id;
    await request(app)
      .post('/api/personnel')
      .send(body({ full_name: 'Primary Person' }));
    await request(app)
      .post('/api/personnel')
      .send(body({ company_id: sister, full_name: 'Sister Person' }));
    await request(app)
      .put(`/api/personnel/tender/${TENDER}/key-positions`)
      .send({ positions: [{ title: 'Team Leader' }, { title: 'Expert' }] });
    const rows = buildTeamCvRows(TENDER);
    expect(rows.map(r => r.full_name)).toEqual(['Primary Person', '']);
    expect(rows[0].company_name).toBe('DNK');
    expect(rows[0].company_id).toBe(companyId);
  });
});

describe('reading key positions from the AI answer', () => {
  it('accepts an object or a bare list, and drops unusable entries', () => {
    const fromObject = parseKeyPositionsJson(
      '{"positions":[{"title":"Team Leader","min_years":15,"min_degree":"masters","similar_roles":["Project Manager"]},{"min_years":3}]}'
    );
    expect(fromObject).toHaveLength(1);
    expect(fromObject[0]).toMatchObject({ title: 'Team Leader', min_years: 15, min_degree: 'masters' });
    expect(parseKeyPositionsJson('[{"title":"Expert"}]')).toHaveLength(1);
    expect(parseKeyPositionsJson('not json')).toEqual([]);
    expect(parseKeyPositionsJson(null)).toEqual([]);
  });
});
