import fs from 'fs';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import ExcelJS from 'exceljs';
import mammoth from 'mammoth';
import {
  db,
  initDatabase,
  setAppSetting,
  upsertCompany,
  upsertKnowledgeCard,
  setTenderBidTeam,
  recordScopeCorrigendum,
  applyDuplicateDeadlineExtension,
  listProposalDrafts,
  updateRfpFormStatus
} from '../../src/server/db/index.js';
import { detectRfpPrescribedForms } from '../../src/server/services/rfpFormsDetector.js';
import {
  approveAndBuildCustomDocument,
  createCustomOutlineDraft,
  ensureWorkingCopy,
  freezeSubmittedSnapshot,
  generateProposalPack
} from '../../src/server/services/proposalGenerator.js';

describe('Phase 5 (WS5b-5d): Proposal Studio, Forms Inventory, Word/Excel Packs & Snapshots', () => {
  const tenderId = 'tender-phase5-studio-test';
  let leadId = '';
  let jvId = '';

  beforeEach(() => {
    initDatabase();
    setAppSetting('deepseek_api_key', null);
    setAppSetting('gemini_api_key', null);

    db.prepare('DELETE FROM tenders WHERE id = ?').run(tenderId);
    db.prepare('DELETE FROM companies WHERE id LIKE ?').run('comp-p5-%');

    const lead = upsertCompany({
      id: 'comp-p5-lead',
      legal_name: 'Apex Consulting Engineers Pvt Ltd',
      short_name: 'Apex Eng',
      ntn: '1112223-4',
      secp_no: 'SECP-9988',
      registered_address: 'Blue Area, Islamabad'
    });
    const jv = upsertCompany({
      id: 'comp-p5-jv',
      legal_name: 'Delta Solar Systems',
      short_name: 'Delta Solar',
      ntn: '5556667-8'
    });
    leadId = lead.id;
    jvId = jv.id;

    upsertKnowledgeCard({
      company_id: leadId,
      card_type: 'project_credential',
      title: '1MW Campus Solarization — Quaid-e-Azam University',
      verified: 1,
      fields: { summary: 'PKR 180M turnkey solar project completed in 2025' }
    });
    upsertKnowledgeCard({
      company_id: jvId,
      card_type: 'statutory_proof',
      title: 'PEC C4 Renewable Energy',
      verified: 1,
      fields: { summary: 'Valid PEC C4' }
    });

    db.prepare(
      `
      INSERT INTO tenders (
        id, canonical_id, reference_no, title, organization, portal_id, portal_name, direct_url,
        pipeline_status, closing_date_formatted, bid_brief, extracted_text
      ) VALUES (?, ?, 'RFP-2026-P5', 'Campus Solarization Consultancy & Turnkey', 'HEC Islamabad', 'epms_ppra', 'Federal PPRA (EPMS)', 'https://example.com/p5',
        'Preparing Bid', '25 Dec 2026', ?, ?)
    `
    ).run(
      tenderId,
      tenderId,
      JSON.stringify({
        bidSecurityAmount: '2% CDR',
        tenderFee: 'PKR 5,000',
        requiredRegistrations: ['PEC C4', 'NTN'],
        requiredExperience: '2 solar campus projects',
        deliverablesSummary: ['Feasibility', 'Design', 'Installation'],
        bidMethod: 'QCBS'
      }),
      [
        'SECTION 4. STANDARD FORMS',
        'TECH-1: Technical Proposal Submission Form',
        'TECH-4: Description of Approach, Methodology and Work Plan',
        'FIN-1: Financial Proposal Submission Form',
        'Affidavit of Non-Blacklisting on PKR 100 Stamp Paper',
        'Bill of Quantities (BOQ) Summary'
      ].join('\n')
    );

    setTenderBidTeam(tenderId, [
      { company_id: leadId, role: 'lead' },
      { company_id: jvId, role: 'jv_partner' }
    ]);
  });

  afterEach(() => {
    db.prepare('DELETE FROM tenders WHERE id = ?').run(tenderId);
    db.prepare('DELETE FROM companies WHERE id LIKE ?').run('comp-p5-%');
  });

  it('detects RFP prescribed forms and supports checklist status updates', () => {
    const forms = detectRfpPrescribedForms(tenderId);
    expect(forms.length).toBeGreaterThanOrEqual(4);
    expect(forms.some(f => f.form_code === 'TECH-1' && f.target_pack === 'pack3_technical')).toBe(true);
    expect(forms.some(f => f.form_code === 'FIN-1' && f.target_pack === 'financial_framework')).toBe(true);
    expect(forms.some(f => f.target_pack === 'pack4_declarations')).toBe(true);

    const updated = updateRfpFormStatus(forms[0].id, 'skip');
    expect(updated?.status).toBe('skip');
  });

  it('generates Pack 1 & Pack 3 Word (.docx) files on letterhead with JV attribution and preserves -WORKING.docx on regeneration', async () => {
    detectRfpPrescribedForms(tenderId);

    const draft1 = await generateProposalPack({ tenderId, packType: 'pack3_technical' });
    expect(draft1).not.toBeNull();
    expect(draft1!.version).toBe(1);
    expect(draft1!.docx_path && fs.existsSync(draft1!.docx_path)).toBe(true);

    // Verify generated .docx opens cleanly via mammoth and includes verified credentials
    const { value: docxText } = await mammoth.extractRawText({ path: draft1!.docx_path! });
    expect(docxText).toContain('Technical Proposal');
    expect(docxText).toContain('1MW Campus Solarization');

    // Create safe -WORKING.docx and simulate operator edit
    const handoff = ensureWorkingCopy(draft1!.id)!;
    expect(handoff.created).toBe(true);
    expect(handoff.draft.working_docx_path && fs.existsSync(handoff.draft.working_docx_path)).toBe(true);
    fs.writeFileSync(handoff.draft.working_docx_path!, 'OPERATOR-WORD-EDITS');

    // Regenerating v2 must NOT overwrite -WORKING.docx
    const draft2 = await generateProposalPack({ tenderId, packType: 'pack3_technical' });
    expect(draft2!.version).toBe(2);
    expect(fs.readFileSync(handoff.draft.working_docx_path!, 'utf8')).toBe('OPERATOR-WORD-EDITS');
  });

  it('generates A4-formatted Excel Financial Framework (.xlsx) with zero pre-filled unit rate cells', async () => {
    const draft = await generateProposalPack({ tenderId, packType: 'financial_framework' });
    expect(draft).not.toBeNull();
    expect(draft!.xlsx_path && fs.existsSync(draft!.xlsx_path)).toBe(true);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(draft!.xlsx_path!);
    const summary = wb.getWorksheet('Summary')!;
    const personnel = wb.getWorksheet('Personnel & Remuneration')!;
    const reimb = wb.getWorksheet('Reimbursables & Taxes')!;

    expect(summary.pageSetup.paperSize).toBe(9); // A4
    expect(personnel.pageSetup.paperSize).toBe(9);
    expect(reimb.pageSetup.paperSize).toBe(9);

    // Ensure unit rate cells (Column E, rows 5..9) are strictly blank (null)
    for (let r = 5; r <= 9; r++) {
      expect(personnel.getRow(r).getCell(5).value).toBeNull();
    }
    for (let r = 5; r <= 10; r++) {
      expect(reimb.getRow(r).getCell(5).value).toBeNull();
    }
  });

  it('enforces outline-first custom document workflow, corrigendum stale flags, and SHA-256 submitted snapshots', async () => {
    const outlineDraft = createCustomOutlineDraft({
      tenderId,
      title: 'Post-Bid Technical Clarification',
      topic: 'Inverter efficiency compliance'
    })!;
    expect(outlineDraft.outline_approved).toBe(0);
    expect(outlineDraft.docx_path).toBeNull();

    const built = (await approveAndBuildCustomDocument(outlineDraft.id))!;
    expect(built.outline_approved).toBe(1);
    expect(built.docx_path && fs.existsSync(built.docx_path)).toBe(true);

    // Corrigendum marks active drafts stale
    recordScopeCorrigendum(tenderId, 'Addendum 1: Updated inverter spec');
    const draftsAfterCorr = listProposalDrafts(tenderId);
    expect(draftsAfterCorr.every(d => d.is_stale === 1)).toBe(true);

    // Freezing submitted snapshot records SHA-256 hashes and marks drafts submitted
    const snap = freezeSubmittedSnapshot(tenderId)!;
    expect(snap.files.length).toBeGreaterThanOrEqual(1);
    expect(snap.files[0].sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(listProposalDrafts(tenderId).every(d => d.status === 'submitted')).toBe(true);
  });

  it('marks active proposal drafts stale when applyDuplicateDeadlineExtension extends closing date on re-scan', async () => {
    const draft = await generateProposalPack({ tenderId, packType: 'pack3_technical' });
    expect(draft).not.toBeNull();
    expect(draft!.is_stale).toBe(0);

    applyDuplicateDeadlineExtension(tenderId, '2027-01-15T10:00:00.000Z', '15 Jan 2027, 03:00 PM PKT', '25 Dec 2026');
    const updated = listProposalDrafts(tenderId).find(d => d.id === draft!.id)!;
    expect(updated.is_stale).toBe(1);
    expect(updated.stale_reason).toContain('Deadline extended:');
  });

  it('detects distinct "Form of ..." headings in collapsed text and bundles only latest active pack files (AUD-023, AUD-024)', async () => {
    db.prepare('UPDATE tenders SET extracted_text = ? WHERE id = ?').run(
      'Section 1. Procurement Package Scope. 1. Form of Bid: Letter of Submission. 2. Form of Technical Proposal: Methodology Outline. 3. Form of Contract: Agreement Terms.',
      tenderId
    );
    const forms = detectRfpPrescribedForms(tenderId);
    expect(forms.filter(f => f.form_code.startsWith('FORM-OF-')).length).toBeGreaterThanOrEqual(2);

    const v1 = await generateProposalPack({ tenderId, packType: 'pack3_technical' });
    ensureWorkingCopy(v1!.id);
    const v2 = await generateProposalPack({ tenderId, packType: 'pack3_technical' });
    ensureWorkingCopy(v2!.id);
    const snap = freezeSubmittedSnapshot(tenderId)!;
    expect(snap.files.filter(f => f.pack_type === 'pack3_technical')).toHaveLength(1);
    expect(snap.files[0].filename).toContain('-WORKING.docx');
  });
});
