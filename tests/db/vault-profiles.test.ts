import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  db,
  deleteCompany,
  deleteKnowledgeCard,
  getCompanyById,
  getTenderBidTeam,
  initDatabase,
  listCompanies,
  listKnowledgeCards,
  setTenderBidTeam,
  upsertCompany,
  upsertKnowledgeCard
} from '../../src/server/db/index.js';
import { linkCompanyToProfile } from '../../src/server/db/repositories/profileCompaniesRepo.js';
import { mergeKnowledgeCards } from '../../src/server/db/repositories/vaultCardMergeRepo.js';
import { runWithProfile } from '../../src/server/db/profileContext.js';
import { DEFAULT_PROFILE_ID } from '../../src/shared/profiles.js';
import type { CompanyProfile } from '../../src/shared/types.js';

const P1 = DEFAULT_PROFILE_ID;
const P2 = 'profile-2-p4b';
const TENDER = 't-p4b-vault';

function firm(name: string, role: 'own_primary' | 'jv_partner' = 'own_primary', id?: string) {
  return {
    id,
    legal_name: name,
    short_name: name,
    firm_role: role,
    registrations: []
  } as unknown as Omit<CompanyProfile, 'id' | 'created_at' | 'updated_at'> & { id?: string };
}

function cleanup() {
  db.prepare("DELETE FROM knowledge_cards WHERE title LIKE 'P4B %'").run();
  db.prepare('DELETE FROM tender_bid_teams WHERE tender_id = ?').run(TENDER);
  db.prepare(
    "DELETE FROM company_profiles WHERE company_id IN (SELECT id FROM companies WHERE legal_name LIKE 'P4B %')"
  ).run();
  db.prepare("DELETE FROM companies WHERE legal_name LIKE 'P4B %'").run();
  db.prepare('DELETE FROM tenders WHERE id = ?').run(TENDER);
  db.prepare('DELETE FROM profiles WHERE id = ?').run(P2);
}

/** P-4b: each profile has its own firms; a JV partner is shared by link and is deleted with its last link. */
describe('companies per profile (P-4b)', () => {
  beforeAll(() => {
    initDatabase();
  });
  beforeEach(() => {
    cleanup();
    db.prepare("INSERT INTO profiles (id, name, is_default) VALUES (?, 'Second', 0)").run(P2);
  });
  afterAll(cleanup);

  const names = (profile: string) =>
    runWithProfile(profile, () => listCompanies().map(c => c.legal_name)).filter(n => n.startsWith('P4B '));

  it('an own firm belongs to one profile, and a new profile starts with none', () => {
    const mine = runWithProfile(P1, () => upsertCompany(firm('P4B Alpha')));
    runWithProfile(P2, () => upsertCompany(firm('P4B Beta')));
    expect(names(P1)).toEqual(['P4B Alpha']);
    expect(names(P2)).toEqual(['P4B Beta']);
    expect(runWithProfile(P2, () => getCompanyById(mine.id))).toBeNull();
    expect(() => runWithProfile(P2, () => upsertCompany(firm('P4B Hijack', 'own_primary', mine.id)))).toThrow(
      /another profile/
    );
    expect(runWithProfile(P2, () => deleteCompany(mine.id))).toBe(false);
    expect(runWithProfile(P1, () => getCompanyById(mine.id))).not.toBeNull();
  });

  it('cards follow their company and another profile cannot read, change or delete them', () => {
    const mine = runWithProfile(P1, () => upsertCompany(firm('P4B Cards')));
    const card = runWithProfile(P1, () =>
      upsertKnowledgeCard({ company_id: mine.id, card_type: 'statutory_proof', title: 'P4B NTN' })
    );
    const cards = (p: string) =>
      runWithProfile(p, () => listKnowledgeCards().map(c => c.title)).filter(t => t.startsWith('P4B '));
    expect(cards(P1)).toEqual(['P4B NTN']);
    expect(cards(P2)).toEqual([]);
    expect(() =>
      runWithProfile(P2, () =>
        upsertKnowledgeCard({ id: card.id, company_id: mine.id, card_type: 'statutory_proof', title: 'P4B X' })
      )
    ).toThrow(/another profile/);
    expect(runWithProfile(P2, () => deleteKnowledgeCard(card.id))).toBe(false);
    expect(cards(P1)).toEqual(['P4B NTN']);
  });

  it('a JV partner is shared by link: only unlinked by one profile, deleted by the last', () => {
    const partner = runWithProfile(P1, () => upsertCompany(firm('P4B Partner', 'jv_partner')));
    expect(names(P2)).toEqual([]);
    runWithProfile(P2, () => linkCompanyToProfile(partner.id));
    expect(names(P1)).toEqual(['P4B Partner']);
    expect(names(P2)).toEqual(['P4B Partner']);

    expect(runWithProfile(P2, () => deleteCompany(partner.id))).toBe(true);
    expect(names(P2)).toEqual([]);
    expect(names(P1)).toEqual(['P4B Partner']);

    expect(runWithProfile(P1, () => deleteCompany(partner.id))).toBe(true);
    expect(db.prepare('SELECT 1 FROM companies WHERE id = ?').get(partner.id)).toBeUndefined();
  });

  it("a bid team can only use the profile's own companies", () => {
    db.prepare(
      `INSERT OR IGNORE INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url,
         pipeline_status, ingestion_status, attachment_urls, domain_tracks, matched_keywords)
       VALUES (?, ?, 'punjab_eproc', 'Punjab', 'P4B tender', 'Works', 'https://example.com/t', 'New Opportunity',
         'ready', '[]', '[]', '[]')`
    ).run(TENDER, TENDER);
    const mine = runWithProfile(P1, () => upsertCompany(firm('P4B Lead')));
    const theirs = runWithProfile(P2, () => upsertCompany(firm('P4B Other')));
    runWithProfile(P1, () => setTenderBidTeam(TENDER, [{ company_id: mine.id, role: 'lead' }]));
    expect(runWithProfile(P1, () => getTenderBidTeam(TENDER)).map(m => m.company_id)).toEqual([mine.id]);
    expect(() => runWithProfile(P1, () => setTenderBidTeam(TENDER, [{ company_id: theirs.id, role: 'lead' }]))).toThrow(
      /Unknown company_id/
    );
    expect(runWithProfile(P2, () => getTenderBidTeam(TENDER))).toEqual([]);
  });

  it("two profiles' teams on one tender both survive, and a shared partner cannot sit on both (P4B-1)", () => {
    db.prepare(
      `INSERT OR IGNORE INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url,
         pipeline_status, ingestion_status, attachment_urls, domain_tracks, matched_keywords)
       VALUES (?, ?, 'punjab_eproc', 'Punjab', 'P4B tender', 'Works', 'https://example.com/t', 'New Opportunity',
         'ready', '[]', '[]', '[]')`
    ).run(TENDER, TENDER);
    const mine = runWithProfile(P1, () => upsertCompany(firm('P4B Lead One')));
    const theirs = runWithProfile(P2, () => upsertCompany(firm('P4B Lead Two')));
    const partner = runWithProfile(P1, () => upsertCompany(firm('P4B Shared Partner', 'jv_partner')));
    runWithProfile(P2, () => linkCompanyToProfile(partner.id));

    runWithProfile(P1, () => setTenderBidTeam(TENDER, [{ company_id: mine.id, role: 'lead' }]));
    runWithProfile(P2, () => setTenderBidTeam(TENDER, [{ company_id: theirs.id, role: 'lead' }]));
    // Saving one profile's team again leaves the other profile's team alone.
    runWithProfile(P1, () => setTenderBidTeam(TENDER, [{ company_id: mine.id, role: 'lead' }]));
    expect(runWithProfile(P1, () => getTenderBidTeam(TENDER)).map(m => m.company_id)).toEqual([mine.id]);
    expect(runWithProfile(P2, () => getTenderBidTeam(TENDER)).map(m => m.company_id)).toEqual([theirs.id]);

    runWithProfile(P1, () =>
      setTenderBidTeam(TENDER, [
        { company_id: mine.id, role: 'lead' },
        { company_id: partner.id, role: 'jv_partner' }
      ])
    );
    expect(() =>
      runWithProfile(P2, () =>
        setTenderBidTeam(TENDER, [
          { company_id: theirs.id, role: 'lead' },
          { company_id: partner.id, role: 'jv_partner' }
        ])
      )
    ).toThrow(/another profile/);
    expect(
      runWithProfile(P1, () => getTenderBidTeam(TENDER))
        .map(m => m.company_id)
        .sort()
    ).toEqual([mine.id, partner.id].sort());
    expect(runWithProfile(P2, () => getTenderBidTeam(TENDER)).map(m => m.company_id)).toEqual([theirs.id]);
  });

  it('a JV partner another profile uses cannot become an own firm, and the message names the profile (P4B-3)', () => {
    const partner = runWithProfile(P1, () => upsertCompany(firm('P4B Switch', 'jv_partner')));
    runWithProfile(P2, () => linkCompanyToProfile(partner.id));
    expect(() => runWithProfile(P1, () => upsertCompany(firm('P4B Switch', 'own_primary', partner.id)))).toThrow(
      /"Second"/
    );
    expect(runWithProfile(P1, () => getCompanyById(partner.id))?.firm_role).toBe('jv_partner');
    // Once the other profile lets go, the change is allowed.
    runWithProfile(P2, () => deleteCompany(partner.id));
    expect(runWithProfile(P1, () => upsertCompany(firm('P4B Switch', 'own_primary', partner.id))).firm_role).toBe(
      'own_primary'
    );
  });

  it("another profile cannot merge this profile's cards, and nothing is deleted (P4B-4)", () => {
    const mine = runWithProfile(P1, () => upsertCompany(firm('P4B Merge')));
    const card = (title: string) =>
      runWithProfile(P1, () =>
        upsertKnowledgeCard({ company_id: mine.id, card_type: 'project_credential', title, fields: { a: title } })
      );
    const a = card('P4B Road project');
    const b = card('P4B Road project 2');
    expect(() => runWithProfile(P2, () => mergeKnowledgeCards(a.id, b.id))).toThrow(/exist/);
    expect(runWithProfile(P1, () => listKnowledgeCards().filter(c => c.title.startsWith('P4B ')).length)).toBe(2);
    expect(runWithProfile(P1, () => mergeKnowledgeCards(a.id, b.id)).id).toBe(a.id);
  });
});
