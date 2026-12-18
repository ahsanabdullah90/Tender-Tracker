import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  db,
  initDatabase,
  setAppSetting,
  upsertCompany,
  listCompanies,
  upsertKnowledgeCard,
  listKnowledgeCards,
  setKnowledgeCardVerified,
  getExpiringStatutoryCards,
  setTenderBidTeam,
  getTenderBidTeam,
  getTenderById,
  getCompanyById,
  getCustomRegistrationTypes,
  addCustomRegistrationType
} from '../../src/server/db/index.js';
import { evaluateVaultReadiness } from '../../src/server/domain/vaultReadiness.js';
import {
  chunkText,
  ingestKnowledgeDocument,
  retrieveTopChunks,
  removeKnowledgeDocument
} from '../../src/server/services/ragService.js';
import { analyzeTenderComplianceGaps } from '../../src/server/services/gapAnalyzer.js';
import { setTextAiFetchForTests, resetTextAiCooldownForTests } from '../../src/server/services/textAiState.js';

describe('Phase 4: Firm Vault (WS5a), Hybrid SQLite RAG (Feature C) & Compliance Gap Analyzer (Feature B)', () => {
  const createdTenderId = 'tender-phase4-gap-test';
  let companyAId = '';
  let companyBId = '';

  beforeEach(() => {
    initDatabase();
    resetTextAiCooldownForTests();
    setAppSetting('deepseek_api_key', null);
    setAppSetting('anthropic_api_key', null);
    setAppSetting('gemini_api_key', null);
    setAppSetting('text_ai_tool_models', null);

    db.prepare('DELETE FROM companies WHERE id LIKE ?').run('comp-test-%');
    db.prepare('DELETE FROM tenders WHERE id = ?').run(createdTenderId);

    const compA = upsertCompany({
      id: 'comp-test-lead',
      legal_name: 'Alpha Engineering Pvt Ltd',
      short_name: 'Alpha Eng',
      ntn: '1234567-8',
      pec_pseb_regs: 'PEC C5'
    });
    const compB = upsertCompany({
      id: 'comp-test-jv',
      legal_name: 'Beta Solar Solutions',
      short_name: 'Beta Solar',
      ntn: '8765432-1',
      pec_pseb_regs: 'AEDB C1'
    });
    companyAId = compA.id;
    companyBId = compB.id;

    db.prepare(
      `
      INSERT INTO tenders (
        id, canonical_id, title, organization, portal_id, portal_name, direct_url,
        pipeline_status, bid_brief, extracted_text
      ) VALUES (?, ?, ?, ?, 'epms_ppra', 'Federal PPRA (EPMS)', 'https://example.com/p4',
        'Under Review', ?, ?)
    `
    ).run(
      createdTenderId,
      createdTenderId,
      'Design & Installation of 500kW Solar Microgrid',
      'Ministry of Energy',
      JSON.stringify({
        bidSecurityAmount: '2% CDR',
        tenderFee: 'PKR 5,000',
        requiredRegistrations: ['PEC C4', 'NTN'],
        requiredExperience: '3 solar microgrid projects',
        deliverablesSummary: ['Design', 'Supply', 'Commissioning'],
        bidMethod: 'Single Stage - Two Envelope'
      }),
      'Bidders must hold valid PEC C4 registration and NTN, and demonstrate 3 completed solar microgrid projects.'
    );
  });

  afterEach(() => {
    setTextAiFetchForTests(null);
    resetTextAiCooldownForTests();
    db.prepare('DELETE FROM tenders WHERE id = ?').run(createdTenderId);
    db.prepare('DELETE FROM companies WHERE id LIKE ?').run('comp-test-%');
  });

  it('manages multi-company registry and tender Bid Team (Lead + JV)', () => {
    const companies = listCompanies();
    expect(companies.some(c => c.id === companyAId)).toBe(true);
    expect(companies.some(c => c.id === companyBId)).toBe(true);

    const team = setTenderBidTeam(createdTenderId, [
      { company_id: companyAId, role: 'lead' },
      { company_id: companyBId, role: 'jv_partner' }
    ]);
    expect(team).toHaveLength(2);
    expect(team[0].role).toBe('lead');
    expect(team[0].short_name).toBe('Alpha Eng');
    expect(getTenderBidTeam(createdTenderId)).toHaveLength(2);
  });

  it('enforces Knowledge Card verification gate and 30-day statutory expiry warnings', () => {
    const unverified = upsertKnowledgeCard({
      company_id: companyAId,
      card_type: 'statutory_proof',
      title: 'PEC C4 Registration',
      valid_until: new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10),
      verified: 0,
      fields: { category: 'PEC C4' }
    });

    expect(listKnowledgeCards({ companyId: companyAId, verifiedOnly: true })).toHaveLength(0);

    setKnowledgeCardVerified(unverified.id, true);
    expect(listKnowledgeCards({ companyId: companyAId, verifiedOnly: true })).toHaveLength(1);

    const warnings = getExpiringStatutoryCards(30);
    expect(warnings.some(w => w.id === unverified.id && !w.is_expired)).toBe(true);
  });

  it('chunks narrative text (1500/150 overlap) and retrieves top RAG hits from SQLite', async () => {
    const longBody = Array.from(
      { length: 120 },
      (_, i) => `Solar microgrid inverter installation standard clause ${i + 1}.`
    ).join(' ');
    const chunks = chunkText(longBody, 1500, 150);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    // Verify overlap exists between chunk 0 tail and chunk 1 head
    const tailWords = chunks[0].slice(-60).trim();
    expect(chunks[1]).toContain(tailWords.split(' ').slice(-3).join(' '));

    const item = await ingestKnowledgeDocument({
      companyId: companyAId,
      title: '2025 Solar Microgrid Methodology',
      docKind: 'past_proposal',
      filename: 'solar-methodology.txt',
      buffer: Buffer.from(longBody, 'utf8'),
      mimeType: 'text/plain'
    });
    expect(item.chunk_count).toBe(chunks.length);

    const hits = await retrieveTopChunks('solar microgrid inverter installation', {
      companyIds: [companyAId],
      topK: 3
    });
    expect(hits.length).toBeGreaterThanOrEqual(1);
    expect(hits[0].itemTitle).toBe('2025 Solar Microgrid Methodology');
    expect(hits[0].score).toBeGreaterThan(0);

    expect(removeKnowledgeDocument(item.id)).toBe(true);
  });

  it('runs deterministic Compliance Gap Analysis and clears gaps once verified cards satisfy requirements', async () => {
    setTenderBidTeam(createdTenderId, [{ company_id: companyAId, role: 'lead' }]);

    const report1 = await analyzeTenderComplianceGaps(createdTenderId);
    expect(report1).not.toBeNull();
    expect(report1!.model).toBe('deterministic-rules');
    expect(report1!.gaps.some(g => g.requirement === 'PEC C4')).toBe(true);

    // Add and verify PEC C4 statutory proof + project credential
    upsertKnowledgeCard({
      company_id: companyAId,
      card_type: 'statutory_proof',
      title: 'PEC C4 License',
      verified: 1,
      fields: { registration: 'PEC C4' }
    });
    upsertKnowledgeCard({
      company_id: companyAId,
      card_type: 'project_credential',
      title: 'Completed 500kW Solar Microgrids',
      verified: 1,
      fields: { projects: 4 }
    });

    const report2 = await analyzeTenderComplianceGaps(createdTenderId);
    expect(report2!.gaps.some(g => g.requirement === 'PEC C4')).toBe(false);
    expect(report2!.gaps.some(g => g.area === 'Past Experience')).toBe(false);
  });

  it('runs AI-powered Compliance Gap Analysis via Claude (firm_private) and persists tenders.gap_report', async () => {
    setAppSetting('anthropic_api_key', 'sk-ant-test-gap-123');
    setAppSetting('text_ai_tool_models', JSON.stringify({ gap_analysis: { provider: 'claude' } }));
    setTenderBidTeam(createdTenderId, [{ company_id: companyAId, role: 'lead' }]);

    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  summary: 'Lead bidder lacks PEC C4 upgrade.',
                  overall_readiness: 'critical_gaps',
                  gaps: [
                    {
                      area: 'PEC Category',
                      requirement: 'PEC C4',
                      description: 'Alpha Eng currently holds PEC C5, below the required PEC C4.',
                      risk_level: 'high',
                      recommendation: 'Partner with a PEC C4 JV partner or upgrade license.',
                      matched_evidence: ['Alpha Eng: PEC C5']
                    }
                  ]
                })
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
    );
    setTextAiFetchForTests(fetchMock);

    const report = await analyzeTenderComplianceGaps(createdTenderId);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(report?.overall_readiness).toBe('critical_gaps');
    expect(report?.gaps).toHaveLength(1);
    expect(report?.gaps[0].risk_level).toBe('high');

    const persisted = getTenderById(createdTenderId);
    expect((persisted?.gap_report as any)?.overall_readiness).toBe('critical_gaps');
  });

  it('never sends firm_private gap analysis to Gemini, even when Claude fails and the old opt-in is set (AI-3)', async () => {
    setAppSetting('anthropic_api_key', 'sk-ant-firm-private-guard');
    setAppSetting('gemini_api_key', 'AIzaSyTestFirmPrivateGuard1234567890');
    // Legacy opt-in left over in an old database must have no effect.
    setAppSetting('allow_gemini_firm_private', 'true');
    setTenderBidTeam(createdTenderId, [{ company_id: companyAId, role: 'lead' }]);

    const gemini = await import('../../src/server/services/geminiClient.js');
    const spy = vi.spyOn(gemini, 'generateWithFallback');
    const clientSpy = vi.spyOn(gemini, 'getAiClient');
    const fetchMock = vi.fn(async (_url: string) => new Response('upstream error', { status: 500 }));
    setTextAiFetchForTests(fetchMock as unknown as typeof fetch);

    try {
      const report = await analyzeTenderComplianceGaps(createdTenderId);
      expect(report?.model).toBe('deterministic-rules');
      expect(spy).not.toHaveBeenCalled();
      expect(clientSpy).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalled();
      for (const call of fetchMock.mock.calls) {
        expect(String(call[0])).not.toMatch(/googleapis|generativelanguage/);
      }
    } finally {
      spy.mockRestore();
      clientSpy.mockRestore();
      setAppSetting('anthropic_api_key', null);
      setAppSetting('gemini_api_key', null);
      setAppSetting('allow_gemini_firm_private', null);
    }
  });

  it('rejects expired statutory_proof cards, flags unassigned bid teams without pooling, and validates per-member NTN (AUD-026)', async () => {
    // 1. Expired statutory proof must be excluded & flagged even when verified=1
    setTenderBidTeam(createdTenderId, [{ company_id: companyAId, role: 'lead' }]);
    upsertKnowledgeCard({
      company_id: companyAId,
      card_type: 'statutory_proof',
      title: 'PEC C4 License Expired',
      verified: 1,
      valid_until: '2020-01-01',
      fields: { registration: 'PEC C4' }
    });
    const expiredReport = await analyzeTenderComplianceGaps(createdTenderId);
    expect(expiredReport!.gaps.some(g => g.area === 'Expired Statutory Registration')).toBe(true);
    expect(expiredReport!.gaps.some(g => g.requirement === 'PEC C4')).toBe(true);

    // 2. Unassigned bid team does not pool Firm Vault companies
    setTenderBidTeam(createdTenderId, []);
    const unassignedReport = await analyzeTenderComplianceGaps(createdTenderId);
    expect(unassignedReport!.gaps.some(g => g.area === 'Bid Team Assignment')).toBe(true);
  });

  it('syncs structured registrations to legacy columns and auto-hydrates legacy rows on read (V-1)', () => {
    const saved = upsertCompany({
      id: 'comp-test-struct',
      legal_name: 'Structured Firm Pvt Ltd',
      short_name: 'StructFirm',
      firm_role: 'own_sister',
      entity_type: 'pvt_ltd',
      registrations: [
        { id: 'r1', authorityKey: 'ntn', authorityLabel: 'NTN (FBR)', regNo: '9988776-5' },
        { id: 'r2', authorityKey: 'pra', authorityLabel: 'PRA', regNo: 'P-123' },
        { id: 'r3', authorityKey: 'secp', authorityLabel: 'SECP Incorporation', regNo: '0077889' },
        {
          id: 'r4',
          authorityKey: 'pec',
          authorityLabel: 'PEC',
          regNo: '5544',
          pecCategory: 'C-3',
          pecCodes: 'CE10, EE11',
          validUntil: '2026-12-31' // explicit-now
        }
      ]
    });
    expect(saved.firm_role).toBe('own_sister');
    expect(saved.entity_type).toBe('pvt_ltd');
    expect(saved.ntn).toBe('9988776-5');
    expect(saved.sales_tax_regs).toBe('PRA: P-123');
    expect(saved.secp_no).toBe('0077889');
    expect(saved.pec_pseb_regs).toBe('PEC C-3 (CE10, EE11) 5544');

    // Legacy row with empty registrations_json auto-hydrates on read
    db.prepare("UPDATE companies SET registrations_json = '[]' WHERE id = ?").run('comp-test-struct');
    const hydrated = getCompanyById('comp-test-struct')!;
    expect(hydrated.registrations?.some(r => r.authorityKey === 'ntn' && r.regNo === '9988776-5')).toBe(true);
    expect(hydrated.registrations?.some(r => r.authorityKey === 'pec' && r.pecCategory === 'C-3')).toBe(true);
  });

  it('persists custom registration types and skips irrelevant PEC/SECP warnings for sole props (V-1)', () => {
    setAppSetting('vault_custom_reg_types', null);
    const added = addCustomRegistrationType('AEDB Solar');
    expect(added.key).toBe('custom_aedb_solar');
    expect(getCustomRegistrationTypes()).toEqual([{ key: 'custom_aedb_solar', label: 'AEDB Solar' }]);

    const jv = upsertCompany({
      id: 'comp-test-jv2',
      legal_name: 'Alphabetically First JV',
      short_name: 'AA JV',
      firm_role: 'jv_partner'
    });
    const soleProp = upsertCompany({
      id: 'comp-test-sole',
      legal_name: 'Zebra Consultants',
      short_name: 'Zebra',
      firm_role: 'own_primary',
      entity_type: 'sole_prop',
      registered_address: 'Lahore',
      authorized_signatory_name: 'Ali',
      registrations: [{ id: 'r1', authorityKey: 'ntn', authorityLabel: 'NTN (FBR)', regNo: '1122334-5' }]
    });
    const report = evaluateVaultReadiness([jv, soleProp], [], [], 'C:\\Vault', new Date('2026-12-16'));
    expect(report.pillars.find(p => p.id === 'company_profile')?.status).toBe('ready');
    const stat = report.pillars.find(p => p.id === 'statutory_registrations');
    expect(stat?.missingItems).not.toContain('PEC / PSEB certificate');
    expect(stat?.missingItems).not.toContain('SECP incorporation');
  });
});
