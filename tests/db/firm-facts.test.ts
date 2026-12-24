import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addTenderRequirement,
  createFirmFact,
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
    db.prepare('DELETE FROM knowledge_base_items').run();
    db.prepare('DELETE FROM companies').run();
    db.prepare('DELETE FROM tenders WHERE id = ?').run(TENDER);
    companyId = upsertCompany({ legal_name: 'Example Assessments', short_name: 'EA' }).id;
  });
  afterAll(() => {
    db.prepare('DELETE FROM profiles WHERE id = ?').run(P2);
  });

  const turnover = () => ({
    company_id: companyId,
    fact_key: 'annual_turnover',
    label: 'Annual turnover',
    value_number: 1_000_000,
    unit: 'PKR' as const,
    period_end: '2020-06-30'
  });

  it('keeps one value per fact, unit and period, so a figure cannot be two numbers', () => {
    const fact = createFirmFact(turnover());
    expect(() => createFirmFact({ ...turnover(), value_number: 2_000_000 })).toThrow(/already recorded/);
    expect(createFirmFact({ ...turnover(), period_end: '2021-06-30' }).id).not.toBe(fact.id);
    const edited = updateFirmFact(fact.id, { ...turnover(), value_number: 3_000_000 });
    expect(edited.value_number).toBe(3_000_000);
    expect(listFirmFacts(companyId)).toHaveLength(2);
    expect(deleteFirmFact(fact.id)).toBe(true);
    expect(getFirmFact(fact.id)).toBeNull();
  });

  it("refuses a fact with no value, two values, or another company's proof", () => {
    const other = upsertCompany({ legal_name: 'Partner Example', short_name: 'PE' }).id;
    const foreign = proof(other, 'kb-other');
    for (const bad of [
      { ...turnover(), value_number: null },
      { ...turnover(), value_text: 'about a million' },
      { ...turnover(), period_start: '2021-01-01' },
      { ...turnover(), proof_item_id: foreign }
    ]) {
      expect(() => createFirmFact(bad)).toThrow(FirmFactError);
    }
    const own = proof(companyId, 'kb-own');
    const fact = createFirmFact({ ...turnover(), proof_item_id: own, proof_page: '4' });
    expect(fact).toMatchObject({ proof_title: 'Audit letter', proof_page: '4' });
    db.prepare('DELETE FROM knowledge_base_items WHERE id = ?').run(own);
    expect(getFirmFact(fact.id)?.proof_item_id).toBeNull();
  });

  it("never shows one profile the facts of another profile's firm", () => {
    db.prepare("INSERT INTO profiles (id, name, is_default) VALUES (?, 'Second', 0)").run(P2);
    const mine = runWithProfile(DEFAULT_PROFILE_ID, () => createFirmFact(turnover()));
    runWithProfile(P2, () => {
      expect(listFirmFacts()).toEqual([]);
      expect(getFirmFact(mine.id)).toBeNull();
      expect(deleteFirmFact(mine.id)).toBe(false);
      expect(() => createFirmFact({ ...turnover(), fact_key: 'staff', label: 'Staff' })).toThrow('Company not found');
    });
    runWithProfile(DEFAULT_PROFILE_ID, () => expect(listFirmFacts()).toHaveLength(1));
  });

  it("keeps the operator's scoring and bands when the RFP is read again", () => {
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, pipeline_status,
         ingestion_status, attachment_urls, domain_tracks, matched_keywords, match_score)
       VALUES (?, ?, 'sppra', 'SPPRA', 'Assessment services', 'Example Dept', 'https://example.com/f',
         'New Opportunity', 'ready', '[]', '[]', '[]', 60)`
    ).run(TENDER, TENDER);
    const items = [
      { text: 'Years of experience in assessments', kind: 'criterion' as const, scoring: 'judged' as const }
    ];
    const [first] = replaceTenderRequirements(TENDER, items, run);
    expect(first.scoring).toBe('judged');
    setRequirementScoring(first.id, { scoring: 'counted', bands: [{ min: 5, max: null, points: 5 }] });
    const [again] = replaceTenderRequirements(TENDER, items, run);
    expect(again).toMatchObject({ scoring: 'counted', bands: [{ min: 5, max: null, points: 5 }] });
    const typed = addTenderRequirement(TENDER, { text: 'Typed criterion with bands', scoring: 'counted' });
    expect(typed?.scoring).toBe('counted');
  });
});
