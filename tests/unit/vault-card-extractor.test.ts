import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import {
  db,
  initDatabase,
  setAppSetting,
  upsertCompany,
  listKnowledgeCards,
  setTenderBidTeam
} from '../../src/server/db/index.js';
import { ingestKnowledgeDocument } from '../../src/server/services/ragService.js';
import {
  extractDeterministicVaultCards,
  extractCardsFromVaultDocument,
  promoteDraftToVault
} from '../../src/server/services/vaultCardExtractor.js';
import { setTextAiFetchForTests, resetTextAiCooldownForTests } from '../../src/server/services/textAiState.js';
import { ensureWorkingCopy, generateProposalPack } from '../../src/server/services/proposalGenerator.js';

describe('Upgrade 2.3: Vault Card Extraction & Post-Award Feedback Loop', () => {
  beforeEach(() => {
    initDatabase();
    for (const t of [
      'proposal_snapshots',
      'proposal_drafts',
      'rfp_forms',
      'tender_bid_teams',
      'knowledge_cards',
      'knowledge_base_chunks',
      'knowledge_base_items',
      'companies',
      'tenders'
    ]) {
      db.prepare(`DELETE FROM ${t}`).run();
    }
    setAppSetting('deepseek_api_key', '');
    setAppSetting('text_ai_tool_models', null);
    setAppSetting('gemini_api_key', '');
    resetTextAiCooldownForTests();
    setTextAiFetchForTests(null);
  });

  afterEach(() => {
    setTextAiFetchForTests(null);
    resetTextAiCooldownForTests();
  });

  it('extracts deterministic unverified cards across statutory, CV, work order, and past proposal docs and skips duplicates', async () => {
    const comp = upsertCompany({
      id: 'comp-ext-1',
      legal_name: 'Apex Solutions Pvt Ltd',
      short_name: 'Apex'
    });

    const statDoc = await ingestKnowledgeDocument({
      companyId: comp.id,
      title: 'Statutory Pack 2026',
      docKind: 'statutory_certificate',
      filename: 'stat.txt',
      buffer: Buffer.from('PEC Registration C-2 Valid until: 2027-06-30\nNTN Certificate: 1234567-8'),
      mimeType: 'text/plain'
    });

    const res1 = await extractCardsFromVaultDocument(statDoc.id);
    expect(res1).not.toBeNull();
    expect(res1!.method).toBe('deterministic');
    expect(res1!.cards.length).toBeGreaterThanOrEqual(2);
    expect(res1!.cards.every(c => c.verified === 0 && c.source_item_id === statDoc.id)).toBe(true);
    expect(res1!.cards.some(c => c.valid_until === '2027-06-30')).toBe(true);

    // Re-running skips already-extracted titles cleanly
    const res2 = await extractCardsFromVaultDocument(statDoc.id);
    expect(res2!.cards).toHaveLength(0);
    expect(res2!.skippedDuplicates).toBeGreaterThanOrEqual(2);

    const cvCards = extractDeterministicVaultCards(
      { title: 'Dr. Ali CV', doc_kind: 'cv' },
      'Name: Dr. Ali Raza\nRole: Team Lead\nPhD in Computer Science with 14 years of experience in e-governance.'
    );
    expect(cvCards[0].card_type).toBe('personnel_cv');
    expect(cvCards[0].fields.full_name).toBe('Dr. Ali Raza');
    expect(cvCards[0].fields.highest_degree).toContain('PhD');

    const woCards = extractDeterministicVaultCards(
      { title: 'Smart Classroom Rollout', doc_kind: 'work_order_or_certificate' },
      'Client: Punjab Education Foundation\nContract No: PEF-2025-19\nValue: PKR 45,000,000\nDelivered 120 smart labs.'
    );
    expect(woCards[0].card_type).toBe('project_credential');
    expect(woCards[0].fields.contract_value_pkr).toContain('PKR 45,000,000');

    const propCards = extractDeterministicVaultCards(
      { title: 'Solar Proposal 2025', doc_kind: 'past_proposal' },
      '1. Technical Approach\nWe deploy hybrid tier-1 inverters with automated telemetry across all rural sites.\n2. Quality Assurance\nStrict IEC factory inspection and post-commissioning SLA monitoring.'
    );
    expect(propCards.length).toBe(2);
    expect(propCards[0].card_type).toBe('methodology_block');
  });

  it('uses firm_private Text AI extraction when configured and filters invalid cards', async () => {
    const comp = upsertCompany({
      id: 'comp-ai-1',
      legal_name: 'Beacon Energy Services',
      short_name: 'Beacon'
    });
    setAppSetting('deepseek_api_key', 'sk-test-vault-extractor');
    // DeepSeek stands in as the firm-private AI; on Auto this feature would use Claude only (D5-1).
    setAppSetting('text_ai_tool_models', JSON.stringify({ vault_extract: { provider: 'deepseek' } }));

    const doc = await ingestKnowledgeDocument({
      companyId: comp.id,
      title: 'Lead Engineer CV',
      docKind: 'cv',
      filename: 'cv.txt',
      buffer: Buffer.from('Sana Khan — Senior Solar Engineer, MSc Electrical Engineering, 11 years experience.'),
      mimeType: 'text/plain'
    });

    setTextAiFetchForTests(
      async () =>
        ({
          ok: true,
          json: async () => ({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    cards: [
                      {
                        card_type: 'personnel_cv',
                        title: 'Sana Khan — Senior Solar Engineer',
                        valid_until: null,
                        fields: { full_name: 'Sana Khan', experience: '11 years' }
                      },
                      {
                        card_type: 'invalid_type',
                        title: 'Should be ignored'
                      }
                    ]
                  })
                }
              }
            ]
          })
        }) as any
    );

    const res = await extractCardsFromVaultDocument(doc.id);
    expect(res!.method).toBe('ai');
    expect(res!.cards).toHaveLength(1);
    expect(res!.cards[0].verified).toBe(0);
    expect(res!.cards[0].title).toBe('Sana Khan — Senior Solar Engineer');
  });

  it('promoteDraftToVault prefers -WORKING.docx, binds to Lead Bidder, and fails cleanly when Vault has no company', async () => {
    db.prepare(
      `
      INSERT INTO tenders (id, canonical_id, reference_no, title, organization, portal_id, portal_name, direct_url, pipeline_status, estimated_value)
      VALUES ('t-won-1', 't-won-1', 'PEF-2026-WIN', 'LMS Implementation for Schools', 'PEF', 'epms_ppra', 'PPRA EPMS', 'https://epms.ppra.gov.pk/t/won-1', 'Won', 'PKR 25,000,000')
    `
    ).run();

    const comp = upsertCompany({
      id: 'comp-win-1',
      legal_name: 'Lead Tech Pvt Ltd',
      short_name: 'LeadTech'
    });
    setTenderBidTeam('t-won-1', [{ company_id: comp.id, role: 'lead' }]);

    const draft = await generateProposalPack({ tenderId: 't-won-1', packType: 'pack3_technical' });
    expect(draft).not.toBeNull();
    const working = ensureWorkingCopy(draft!.id);
    expect(working?.draft.working_docx_path).toBeTruthy();
    expect(fs.existsSync(working!.draft.working_docx_path!)).toBe(true);

    const promoted = await promoteDraftToVault({
      draftId: draft!.id,
      cardType: 'project_credential',
      title: 'Won LMS Project — PEF'
    });
    expect(promoted).not.toBeNull();
    expect(promoted!.source).toBe('working_docx');
    expect(promoted!.card.verified).toBe(0);
    expect(promoted!.card.company_id).toBe(comp.id);
    expect(promoted!.card.card_type).toBe('project_credential');
    expect(promoted!.card.fields.client).toBe('PEF');
    expect(listKnowledgeCards({ companyId: comp.id })).toHaveLength(1);

    // NO_COMPANY error when Vault has 0 companies
    db.prepare('DELETE FROM companies').run();
    await expect(promoteDraftToVault({ draftId: draft!.id })).rejects.toThrow(/Create a company in Firm Vault/i);
  });
});
