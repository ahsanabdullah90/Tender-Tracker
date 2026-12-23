import { beforeEach, describe, expect, it } from 'vitest';
import {
  createFirmProject,
  db,
  deleteFirmProject,
  deleteKnowledgeCard,
  getFirmProjectById,
  initDatabase,
  listFirmProjects,
  updateFirmProject,
  upsertCompany,
  upsertKnowledgeCard
} from '../../src/server/db/index.js';
import { FirmProjectError } from '../../src/server/db/repositories/firmProjectsRepo.js';
import { FIRM_PROJECT_MIGRATIONS } from '../../src/server/db/schemaFirmProjectsMigrations.js';
import { draftProjectFromCard, suggestProjectsFromCards } from '../../src/server/services/projectSuggest.js';

describe('Firm Vault projects register (V1)', () => {
  let companyId = '';
  let otherId = '';

  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM firm_projects').run();
    db.prepare('DELETE FROM knowledge_cards').run();
    db.prepare('DELETE FROM companies').run();
    companyId = upsertCompany({ legal_name: 'DNK Education Services', short_name: 'DNK' }).id;
    otherId = upsertCompany({ legal_name: 'Partner Consulting', short_name: 'PC' }).id;
  });

  it('creates the table once, and running the migration again changes nothing', () => {
    expect(FIRM_PROJECT_MIGRATIONS).toHaveLength(1);
    FIRM_PROJECT_MIGRATIONS[0].up(db);
    const cols = db.prepare('PRAGMA table_info(firm_projects)').all() as Array<{ name: string }>;
    expect(cols.map(c => c.name)).toEqual(
      expect.arrayContaining([
        'company_id',
        'client',
        'funder',
        'sector',
        'province',
        'value_pkr',
        'start_date',
        'end_date'
      ])
    );
    expect(cols.map(c => c.name)).toEqual(
      expect.arrayContaining(['role', 'jv_share_pct', 'certificate_item_id', 'source_card_id', 'confirmed_at'])
    );
  });

  it('creates, lists newest-finished first, updates and deletes a record', () => {
    const a = createFirmProject({
      company_id: companyId,
      title: 'LMS for teachers',
      client: ' Education Department ',
      value_pkr: 45_000_000.4,
      end_date: '2024-05-31',
      sector: 'Education'
    });
    const b = createFirmProject({
      company_id: companyId,
      title: 'Newer job',
      end_date: '2025-09-30',
      role: 'jv_partner',
      jv_share_pct: 40
    });
    createFirmProject({ company_id: otherId, title: 'Other firm job' });

    expect(a.client).toBe('Education Department');
    expect(a.value_pkr).toBe(45_000_000);
    expect(a.role).toBe('lead');
    expect(listFirmProjects(companyId).map(p => p.id)).toEqual([b.id, a.id]);
    expect(listFirmProjects()).toHaveLength(3);

    const changed = updateFirmProject(a.id, {
      title: 'LMS for teachers (phase 2)',
      client: null,
      value_pkr: 50_000_000,
      role: 'lead'
    });
    expect(changed).toMatchObject({
      title: 'LMS for teachers (phase 2)',
      client: null,
      value_pkr: 50_000_000,
      company_id: companyId
    });
    expect(updateFirmProject('missing', { title: 'x' })).toBeNull();

    expect(deleteFirmProject(a.id)).toBe(true);
    expect(getFirmProjectById(a.id)).toBeNull();
    expect(deleteFirmProject(a.id)).toBe(false);
  });

  it('refuses bad input in plain words', () => {
    const bad = (input: Parameters<typeof createFirmProject>[0]) => {
      try {
        createFirmProject(input);
      } catch (err) {
        expect(err).toBeInstanceOf(FirmProjectError);
        return (err as Error).message;
      }
      return '';
    };
    expect(bad({ company_id: companyId, title: '  ' })).toContain('title');
    expect(bad({ company_id: 'nobody', title: 'x' })).toContain('not in the Vault');
    expect(bad({ company_id: companyId, title: 'x', value_pkr: -5 })).toContain('contract value');
    expect(bad({ company_id: companyId, title: 'x', jv_share_pct: 140 })).toContain('JV share');
    expect(bad({ company_id: companyId, title: 'x', end_date: '31/05/2024' })).toContain('YYYY-MM-DD');
    expect(bad({ company_id: companyId, title: 'x', start_date: '2024-06-01', end_date: '2024-05-01' })).toContain(
      'before the start'
    );
  });

  it('keeps the record when its source card is deleted, and a card becomes only one record', () => {
    const card = upsertKnowledgeCard({ company_id: companyId, card_type: 'project_credential', title: 'Card A' });
    const rec = createFirmProject({ company_id: companyId, title: 'Card A', source_card_id: card.id });
    expect(() => createFirmProject({ company_id: companyId, title: 'Card A again', source_card_id: card.id })).toThrow(
      /already has a confirmed record/
    );
    deleteKnowledgeCard(card.id);
    expect(getFirmProjectById(rec.id)?.source_card_id).toBeNull();
  });

  it('lets only one record per card through at the database level, so a race ends in a 409 (V1-6)', () => {
    const card = upsertKnowledgeCard({ company_id: companyId, card_type: 'project_credential', title: 'Race card' });
    const insert = () =>
      db
        .prepare(`INSERT INTO firm_projects (id, company_id, title, source_card_id) VALUES (?, ?, 'x', ?)`)
        .run(`p-${Math.random()}`, companyId, card.id);
    insert();
    expect(insert).toThrow(/UNIQUE constraint failed: firm_projects\.source_card_id/);
  });

  it('removes a company’s records with the company', () => {
    createFirmProject({ company_id: otherId, title: 'Goes with company' });
    db.prepare('DELETE FROM companies WHERE id = ?').run(otherId);
    expect(listFirmProjects(otherId)).toHaveLength(0);
  });
});

describe('Suggest from cards (V1)', () => {
  let companyId = '';

  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM firm_projects').run();
    db.prepare('DELETE FROM knowledge_cards').run();
    db.prepare('DELETE FROM companies').run();
    companyId = upsertCompany({ legal_name: 'DNK Education Services', short_name: 'DNK' }).id;
  });

  it('drafts a record from card fields, never inventing a missing fact', () => {
    const rich = upsertKnowledgeCard({
      company_id: companyId,
      card_type: 'project_credential',
      title: 'Teacher training portal',
      fields: {
        client: 'School Education Department KP',
        contract_value_pkr: 'PKR 35 million',
        reference_no: 'WO-2023-11',
        role: 'JV partner',
        summary: 'World Bank funded portal in Khyber Pakhtunkhwa',
        end_date: '2024-03-31'
      }
    });
    const thin = upsertKnowledgeCard({ company_id: companyId, card_type: 'project_credential', title: 'Thin card' });

    const draft = draftProjectFromCard(rich);
    expect(draft.draft).toMatchObject({
      company_id: companyId,
      title: 'Teacher training portal',
      client: 'School Education Department KP',
      value_pkr: 35_000_000,
      reference_no: 'WO-2023-11',
      role: 'jv_partner',
      funder: 'World Bank',
      province: 'Khyber Pakhtunkhwa',
      end_date: '2024-03-31',
      source_card_id: rich.id
    });
    expect(draft.missing).toEqual(['sector']);

    const bare = draftProjectFromCard(thin).draft;
    expect(bare).toMatchObject({ client: null, value_pkr: null, end_date: null, sector: null, role: 'lead' });
    expect(draftProjectFromCard(thin).missing).toEqual(['client', 'contract value', 'completion date', 'sector']);
  });

  it('lists only project cards without a confirmed record, and saves nothing itself', () => {
    const a = upsertKnowledgeCard({ company_id: companyId, card_type: 'project_credential', title: 'A' });
    upsertKnowledgeCard({ company_id: companyId, card_type: 'project_credential', title: 'B' });
    upsertKnowledgeCard({ company_id: companyId, card_type: 'personnel_cv', title: 'Not a project' });

    expect(
      suggestProjectsFromCards()
        .map(s => s.card_title)
        .sort()
    ).toEqual(['A', 'B']);
    expect(listFirmProjects()).toHaveLength(0);

    createFirmProject({ company_id: companyId, title: 'A', source_card_id: a.id });
    expect(suggestProjectsFromCards().map(s => s.card_title)).toEqual(['B']);
    expect(suggestProjectsFromCards('someone-else')).toEqual([]);
  });
});
