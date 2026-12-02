import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../server.js';
import {
  CardMergeError,
  db,
  diceSimilarity,
  findDuplicateKnowledgeCardGroups,
  getKnowledgeCardById,
  initDatabase,
  mergeKnowledgeCards,
  upsertCompany,
  upsertKnowledgeCard
} from '../../src/server/db/index.js';

describe('Upgrade 4.4: Firm Vault duplicate card detection & merge', () => {
  const app = createApp();
  let compA: string;
  let compB: string;

  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM knowledge_cards').run();
    db.prepare('DELETE FROM companies').run();
    compA = upsertCompany({ legal_name: 'Apex Engineering Pvt Ltd', short_name: 'Apex' } as never).id;
    compB = upsertCompany({ legal_name: 'Beta Consultants', short_name: 'Beta' } as never).id;
  });

  it('computes Dice similarity over character bigrams', () => {
    expect(diceSimilarity('night', 'nacht')).toBeCloseTo(0.25, 2);
    expect(diceSimilarity('same', 'same')).toBe(1);
    expect(diceSimilarity('', 'x')).toBe(0);
  });

  it('pairs same/similar titles and same personnel names within a company only', () => {
    const p1 = upsertKnowledgeCard({
      company_id: compA,
      card_type: 'project_credential',
      title: 'Solar Microgrid for PESCO 2024',
      verified: 1,
      fields: { client: 'PESCO' }
    });
    const p2 = upsertKnowledgeCard({
      company_id: compA,
      card_type: 'project_credential',
      title: 'Solar Microgrid for PESCO (2024)',
      fields: { client: '', contract_value: 'PKR 50M' }
    });
    upsertKnowledgeCard({
      company_id: compA,
      card_type: 'project_credential',
      title: 'Water Supply Scheme Gwadar'
    });
    const cv1 = upsertKnowledgeCard({
      company_id: compA,
      card_type: 'personnel_cv',
      title: 'Team Leader CV',
      fields: { full_name: 'Engr. Ayesha Khan' }
    });
    const cv2 = upsertKnowledgeCard({
      company_id: compA,
      card_type: 'personnel_cv',
      title: 'Ayesha Khan resume (2025)',
      fields: { full_name: 'Ayesha Khan', years_experience: 14 }
    });
    // Same title in another company is never paired across the company boundary.
    upsertKnowledgeCard({ company_id: compB, card_type: 'project_credential', title: 'Water Supply Scheme Gwadar' });
    // Statutory proofs are not merge candidates.
    upsertKnowledgeCard({ company_id: compA, card_type: 'statutory_proof', title: 'PEC C4' });
    upsertKnowledgeCard({ company_id: compA, card_type: 'statutory_proof', title: 'PEC C4' });

    const pairs = findDuplicateKnowledgeCardGroups();
    expect(pairs).toHaveLength(2);
    const project = pairs.find(p => p.primary.card_type === 'project_credential')!;
    expect(project.primary.id).toBe(p1.id); // verified card is the primary
    expect(project.duplicate.id).toBe(p2.id);
    expect(['same_title', 'similar_title']).toContain(project.reason);
    const cv = pairs.find(p => p.primary.card_type === 'personnel_cv')!;
    expect(cv.reason).toBe('same_person');
    expect([cv.primary.id, cv.duplicate.id].sort()).toEqual([cv1.id, cv2.id].sort());

    expect(findDuplicateKnowledgeCardGroups(compB)).toEqual([]);
  });

  it('merges fields transactionally, keeps the later valid_until and the primary verification', () => {
    const primary = upsertKnowledgeCard({
      company_id: compA,
      card_type: 'project_credential',
      title: 'Metro Bus Feasibility',
      verified: 0,
      valid_until: '2026-01-01',
      fields: { client: 'TransPeshawar', summary: '' }
    });
    const dup = upsertKnowledgeCard({
      company_id: compA,
      card_type: 'project_credential',
      title: 'Metro Bus Feasibility Study',
      verified: 1,
      valid_until: '2027-06-30',
      fields: { client: 'Other', summary: 'Feasibility of BRT corridor', year: 2023 }
    });

    const merged = mergeKnowledgeCards(primary.id, dup.id);
    expect(merged.fields).toEqual({ client: 'TransPeshawar', summary: 'Feasibility of BRT corridor', year: 2023 });
    expect(merged.valid_until).toBe('2027-06-30');
    expect(merged.verified).toBe(0);
    expect(getKnowledgeCardById(dup.id)).toBeNull();
  });

  it('rolls back the whole merge if the delete step fails', () => {
    const primary = upsertKnowledgeCard({ company_id: compA, card_type: 'personnel_cv', title: 'A', fields: {} });
    const dup = upsertKnowledgeCard({
      company_id: compA,
      card_type: 'personnel_cv',
      title: 'A copy',
      fields: { full_name: 'X' }
    });
    const realPrepare = db.prepare.bind(db);
    const spy = vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
      if (sql.startsWith('DELETE FROM knowledge_cards')) throw new Error('disk I/O error');
      return realPrepare(sql);
    }) as typeof db.prepare);
    try {
      expect(() => mergeKnowledgeCards(primary.id, dup.id)).toThrow('disk I/O error');
    } finally {
      spy.mockRestore();
    }
    expect(getKnowledgeCardById(primary.id)!.fields).toEqual({});
    expect(getKnowledgeCardById(dup.id)).not.toBeNull();
  });

  it('rejects cross-company, cross-type, missing and self merges', () => {
    const a = upsertKnowledgeCard({ company_id: compA, card_type: 'personnel_cv', title: 'Ali' });
    const b = upsertKnowledgeCard({ company_id: compB, card_type: 'personnel_cv', title: 'Ali' });
    const c = upsertKnowledgeCard({ company_id: compA, card_type: 'project_credential', title: 'Ali' });
    expect(() => mergeKnowledgeCards(a.id, b.id)).toThrow(CardMergeError);
    expect(() => mergeKnowledgeCards(a.id, c.id)).toThrow(/same type/);
    expect(() => mergeKnowledgeCards(a.id, 'nope')).toThrow(/exist/);
    expect(() => mergeKnowledgeCards(a.id, a.id)).toThrow(/itself/);
    expect(getKnowledgeCardById(b.id)).not.toBeNull();
  });

  it('exposes GET /api/vault/cards/duplicates and POST /api/vault/cards/merge with 400 guards', async () => {
    const a = upsertKnowledgeCard({ company_id: compA, card_type: 'project_credential', title: 'Hydro Plant Swat' });
    const a2 = upsertKnowledgeCard({ company_id: compA, card_type: 'project_credential', title: 'Hydro plant, Swat' });
    const b = upsertKnowledgeCard({ company_id: compB, card_type: 'project_credential', title: 'Hydro Plant Swat' });

    const list = await request(app).get('/api/vault/cards/duplicates');
    expect(list.status).toBe(200);
    expect(list.body.pairs).toHaveLength(1);
    expect((await request(app).get(`/api/vault/cards/duplicates?companyId=${compB}`)).body.pairs).toEqual([]);

    expect((await request(app).post('/api/vault/cards/merge').send({ primaryId: a.id })).status).toBe(400);
    const cross = await request(app).post('/api/vault/cards/merge').send({ primaryId: a.id, duplicateId: b.id });
    expect(cross.status).toBe(400);
    expect(cross.body.error).toMatch(/different companies/);

    const ok = await request(app).post('/api/vault/cards/merge').send({ primaryId: a.id, duplicateId: a2.id });
    expect(ok.status).toBe(200);
    expect(ok.body.card.id).toBe(a.id);
    expect(getKnowledgeCardById(a2.id)).toBeNull();
    expect((await request(app).get('/api/vault/cards/duplicates')).body.pairs).toEqual([]);
  });
});
