import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addTenderRequirement,
  countProvenProjects,
  createFirmFact,
  createFirmProject,
  db,
  deleteFirmFact,
  getFirmFact,
  initDatabase,
  listFirmFacts,
  replaceTenderRequirements,
  setRequirementScoring,
  updateFirmFact,
  upsertCompany
} from '../../src/server/db/index.js';
import { runWithProfile } from '../../src/server/db/profileContext.js';
import { FirmFactError } from '../../src/server/db/repositories/firmFactsRepo.js';
import { DEFAULT_PROFILE_ID } from '../../src/shared/profiles.js';

const P2 = 'profile-2-facts';
const TENDER = 't-facts-1';
const run = {
  complete: true,
  fingerprint: 'f1',
  model: 'm',
  parts_read: 1,
  parts_total: 1,
  pages_read: 1,
  pages_total: 1
};

function proof(companyId: string, id: string): string {
  db.prepare(
    `INSERT INTO knowledge_base_items (id, company_id, title, doc_kind, filename, local_path, mime_type, size_bytes)
     VALUES (?, ?, 'Audit letter', 'past_proposal', 'a.pdf', 'a.pdf', 'application/pdf', 1)`
  ).run(id, companyId);
  return id;
}

describe('Fact register storage (EX-1a)', () => {
  let companyId = '';

  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM profiles WHERE id = ?').run(P2);
    db.prepare('DELETE FROM firm_facts').run();
    db.prepare('DELETE FROM firm_projects').run();
    db.prepare('DELETE FROM knowledge_base_items').run();
    db.prepare('DELETE FROM companies').run();
    db.prepare('DELETE FROM tenders WHERE id = ?').run(TENDER);
    companyId = upsertCompany({ legal_name: 'Example Assessments', short_name: 'EA' }).id;
  });
  afterAll(() => {
    db.prepare('DELETE FROM profiles WHERE id = ?').run(P2);
  });

  const staff = () => ({
    company_id: companyId,
    fact_key: 'professional_staff',
    value_number: 12,
    period_year: 2020
  });

  it('keeps one value per fact, year and status, so a figure cannot be two numbers', () => {
    const fact = createFirmFact(staff());
    expect(fact).toMatchObject({ label: 'Professional staff', unit: 'staff' });
    expect(() => createFirmFact({ ...staff(), value_number: 20 })).toThrow(/already recorded/);
    expect(() => createFirmFact({ ...staff(), period_start: '2019-07-01', value_number: 20 })).toThrow(
      /already recorded/
    );
    // One staff count a year, whatever status is sent (G-1); another year is another figure.
    expect(() => createFirmFact({ ...staff(), completion: 'ongoing', value_number: 3 })).toThrow(/already recorded/);
    createFirmFact({ ...staff(), period_year: 2021 });
    // Ongoing and completed work are two different figures (L5).
    const students = { ...staff(), fact_key: 'students_assessed' };
    expect(() => createFirmFact(students)).toThrow(/completed or ongoing/);
    createFirmFact({ ...students, completion: 'completed' });
    createFirmFact({ ...students, completion: 'ongoing', value_number: 3 });
    expect(updateFirmFact(fact.id, { ...staff(), value_number: 30 }).value_number).toBe(30);
    expect(listFirmFacts(companyId)).toHaveLength(4);
    expect(deleteFirmFact(fact.id)).toBe(true);
    expect(getFirmFact(fact.id)).toBeNull();
  });

  it('gives identity facts one value per company, whatever the date', () => {
    const legal = { company_id: companyId, fact_key: 'legal_form', value_text: 'Private limited company' };
    createFirmFact(legal);
    expect(() => createFirmFact({ ...legal, value_text: 'Partnership', period_year: 2020 })).toThrow(/already/);
  });

  it('reads "60 million" as a number and refuses words, pointers and bad dates', () => {
    const students = { ...staff(), fact_key: 'students_assessed', completion: 'completed' as const };
    const big = createFirmFact({ ...students, value_number: null, value_text: '6 lakh' });
    expect(big.value_number).toBe(600_000);
    const other = upsertCompany({ legal_name: 'Partner Example', short_name: 'PE' }).id;
    const foreign = proof(other, 'kb-other');
    for (const bad of [
      { ...staff(), value_number: null },
      { ...staff(), value_number: -4 },
      { ...students, period_year: 2019, value_number: null, value_text: 'PKR 60 million' },
      { ...staff(), value_text: 'about twelve' },
      { ...staff(), value_number: null, value_text: 'about twelve' },
      { ...staff(), period_year: null },
      { ...staff(), period_start: '2024-13-45' },
      { ...staff(), period_start: '2021-07-01' },
      { ...staff(), proof_item_id: foreign },
      { company_id: companyId, fact_key: 'legal_form', value_text: 'See annex B' },
      { company_id: companyId, fact_key: 'registration_date', value_text: '2024-13-45' },
      { company_id: companyId, fact_key: 'annual_turnover', value_number: 1 }
    ]) {
      expect(() => createFirmFact(bad)).toThrow(FirmFactError);
    }
    const own = proof(companyId, 'kb-own');
    const fact = createFirmFact({ ...staff(), proof_item_id: own, proof_page: '4' });
    expect(fact).toMatchObject({ proof_title: 'Audit letter', proof_page: '4' });
    db.prepare('DELETE FROM knowledge_base_items WHERE id = ?').run(own);
    expect(getFirmFact(fact.id)?.proof_item_id).toBeNull();
  });

  it('keeps only what was typed, so a later reading still fills the rest (F-3)', () => {
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, pipeline_status,
         ingestion_status, attachment_urls, domain_tracks, matched_keywords, match_score)
       VALUES (?, ?, 'sppra', 'SPPRA', 'Assessment services', 'Example Dept', 'https://example.com/f',
         'New Opportunity', 'ready', '[]', '[]', '[]', 60)`
    ).run(TENDER, TENDER);
    const plain = [{ text: 'Years of experience', kind: 'criterion' as const, source: 'p' }];
    const [first] = replaceTenderRequirements(TENDER, plain, run);
    setRequirementScoring(first.id, { scoring: 'counted' });
    const read = [{ ...plain[0], scoring: 'judged' as const, score_unit: 'years' as const, per_item_marks: 2 }];
    const [filled] = replaceTenderRequirements(TENDER, read, run);
    expect(filled).toMatchObject({ scoring: 'counted', score_unit: 'years', per_item_marks: 2, scoring_by_hand: true });
    // Clearing what was typed releases the line.
    expect(setRequirementScoring(first.id, { scoring: null })?.scoring_by_hand).toBe(false);
    expect(replaceTenderRequirements(TENDER, read, run)[0].scoring).toBe('judged');
  });

  it("never shows one profile the facts or project counts of another profile's firm", () => {
    db.prepare("INSERT INTO profiles (id, name, is_default) VALUES (?, 'Second', 0)").run(P2);
    const mine = runWithProfile(DEFAULT_PROFILE_ID, () => {
      createFirmProject({
        company_id: companyId,
        title: 'Testing project',
        certificate_item_id: proof(companyId, 'c')
      });
      createFirmProject({ company_id: companyId, title: 'Project without a certificate' });
      expect(countProvenProjects(companyId)).toEqual([{ company_id: companyId, with_certificate: 1, total: 2 }]);
      return createFirmFact(staff());
    });
    runWithProfile(P2, () => {
      expect(listFirmFacts()).toEqual([]);
      expect(countProvenProjects()).toEqual([]);
      expect(getFirmFact(mine.id)).toBeNull();
      expect(deleteFirmFact(mine.id)).toBe(false);
      expect(() => createFirmFact({ ...staff(), period_year: 2019 })).toThrow('Company not found');
    });
    runWithProfile(DEFAULT_PROFILE_ID, () => expect(listFirmFacts()).toHaveLength(1));
  });

  it("keeps the operator's scoring and bands when the RFP is read again, even worded differently", () => {
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, pipeline_status,
         ingestion_status, attachment_urls, domain_tracks, matched_keywords, match_score)
       VALUES (?, ?, 'sppra', 'SPPRA', 'Assessment services', 'Example Dept', 'https://example.com/f',
         'New Opportunity', 'ready', '[]', '[]', '[]', 60)`
    ).run(TENDER, TENDER);
    const items = [
      {
        text: 'Years of experience in assessments',
        kind: 'criterion' as const,
        scoring: 'judged' as const,
        source: 'p'
      }
    ];
    const [first] = replaceTenderRequirements(TENDER, items, run);
    expect(first).toMatchObject({ scoring: 'judged', scoring_by_hand: false });
    setRequirementScoring(first.id, {
      scoring: 'counted',
      score_unit: 'years',
      bands: [{ min: 5, max: null, points: 5 }]
    });
    const [again] = replaceTenderRequirements(TENDER, items, run);
    expect(again).toMatchObject({ scoring: 'counted', score_unit: 'years', scoring_by_hand: true });
    expect(again.bands).toEqual([{ min: 5, max: null, points: 5 }]);
    // A later reading words the line differently: the typed bands stay, marked as from the earlier reading.
    const reworded = replaceTenderRequirements(
      TENDER,
      [{ text: 'Length of experience in the field', kind: 'criterion', source: 'p' }],
      run
    );
    expect(reworded.find(r => r.id === first.id)).toMatchObject({ scoring_by_hand: true, from_earlier: true });
    const typed = addTenderRequirement(TENDER, { text: 'Typed criterion with bands', scoring: 'counted' });
    expect(typed?.scoring).toBe('counted');
  });
});
