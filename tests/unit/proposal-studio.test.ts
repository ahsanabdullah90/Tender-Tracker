import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import mammoth from 'mammoth';
import { readZipArchive } from '../../src/server/domain/zipArchive.js';
import {
  PROPOSALS_DIR,
  db,
  initDatabase,
  setAppSetting,
  upsertCompany,
  upsertKnowledgeCard,
  setTenderBidTeam,
  recordScopeCorrigendum,
  proposeLaterDeadline,
  acceptAlert,
  listAlerts,
  listProposalDrafts,
  updateRfpFormStatus,
  createFirmFact
} from '../../src/server/db/index.js';
import { classifyFormTemplate, detectRfpPrescribedForms } from '../../src/server/services/rfpFormsDetector.js';
import { buildPrescribedFormTables } from '../../src/server/services/proposal/proposalFormTables.js';
import {
  approveAndBuildCustomDocument,
  createCustomOutlineDraft,
  ensureWorkingCopy,
  freezeSubmittedSnapshot,
  generateProposalPack
} from '../../src/server/services/proposalGenerator.js';
import { detectProcurementType } from '../../src/server/domain/proposalNaming.js';
import { saveBidFolderSettings } from '../../src/server/services/bidFolderSync.js';
import {
  ensureReferenceDocumentsDir,
  exportFrozenSnapshotToOneDrive,
  exportProposalDraftToOneDrive
} from '../../src/server/services/proposalOneDriveExport.js';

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
      title: '1MW Campus Solarization —Quaid-e-Azam University',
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

    const entries = new Map(readZipArchive(draft!.xlsx_path!).map(e => [e.path, e.data.toString('utf8')]));
    for (const expectedPart of [
      '[Content_Types].xml',
      '_rels/.rels',
      'docProps/core.xml',
      'docProps/app.xml',
      'xl/workbook.xml',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/worksheets/sheet1.xml',
      'xl/worksheets/sheet2.xml',
      'xl/worksheets/sheet3.xml'
    ]) {
      expect(entries.has(expectedPart)).toBe(true);
    }

    const workbookXml = entries.get('xl/workbook.xml')!;
    expect(workbookXml).toContain('name="Summary"');
    expect(workbookXml).toContain('name="Personnel &amp; Remuneration"');
    expect(workbookXml).toContain('name="Reimbursables &amp; Taxes"');
    expect(workbookXml).toContain('fullCalcOnLoad="1"');

    const summaryXml = entries.get('xl/worksheets/sheet1.xml')!;
    const personnelXml = entries.get('xl/worksheets/sheet2.xml')!;
    const reimbXml = entries.get('xl/worksheets/sheet3.xml')!;

    for (const sheetXml of [summaryXml, personnelXml, reimbXml]) {
      expect(sheetXml).toContain('paperSize="9"'); // A4
      expect(sheetXml).toContain('orientation="landscape"');
      expect(sheetXml).toContain('fitToPage="1"');
      expect(sheetXml).toContain('fitToWidth="1"');
      expect(sheetXml).toContain('fitToHeight="0"');
    }

    // Key formulas present without leading '=' and with XML-escaped sheet names
    expect(summaryXml).toContain('<f>&apos;Personnel &amp; Remuneration&apos;!F11</f>');
    expect(summaryXml).toContain('<f>&apos;Reimbursables &amp; Taxes&apos;!F12</f>');
    expect(summaryXml).toContain('<f>SUM(D6:D7)</f>');
    expect(personnelXml).toContain('<f>SUM(F5:F9)</f>');
    expect(reimbXml).toContain('<f>SUM(F5:F10)</f>');

    // Tender title '&' is XML-escaped inside inline strings
    expect(summaryXml).toContain('Campus Solarization Consultancy &amp; Turnkey');

    // Ensure quantity & unit rate cells (Columns D and E) are strictly blank (omitted)
    for (let r = 5; r <= 9; r++) {
      expect(personnelXml).not.toContain(`<c r="D${r}"`);
      expect(personnelXml).not.toContain(`<c r="E${r}"`);
    }
    for (let r = 5; r <= 10; r++) {
      expect(reimbXml).not.toContain(`<c r="D${r}"`);
      expect(reimbXml).not.toContain(`<c r="E${r}"`);
    }

    // Verify '<' and '>' in tender title & company name are safely XML-escaped
    db.prepare('UPDATE tenders SET title = ? WHERE id = ?').run('Solar <100kW> & Grid > Off-Grid', tenderId);
    db.prepare('UPDATE companies SET legal_name = ? WHERE id = ?').run('Apex <Eng> & Co', leadId);
    const escapedDraft = await generateProposalPack({ tenderId, packType: 'financial_framework' });
    const escapedEntries = new Map(
      readZipArchive(escapedDraft!.xlsx_path!).map(e => [e.path, e.data.toString('utf8')])
    );
    const escapedSummary = escapedEntries.get('xl/worksheets/sheet1.xml')!;
    expect(escapedSummary).toContain('Solar &lt;100kW&gt; &amp; Grid &gt; Off-Grid');
    expect(escapedSummary).toContain('Apex &lt;Eng&gt; &amp; Co');
    expect(escapedEntries.get('docProps/core.xml')!).toContain('Apex &lt;Eng&gt; &amp; Co');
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

  it('marks active proposal drafts stale once a later deadline from a re-scan is accepted', async () => {
    const draft = await generateProposalPack({ tenderId, packType: 'pack3_technical' });
    expect(draft).not.toBeNull();
    expect(draft!.is_stale).toBe(0);

    proposeLaterDeadline(tenderId, '2027-01-15T10:00:00.000Z', '15 Jan 2027, 03:00 PM PKT', '25 Dec 2026');
    expect(listProposalDrafts(tenderId).find(d => d.id === draft!.id)!.is_stale).toBe(0);
    acceptAlert(listAlerts({ status: 'pending', tenderId })[0].id);
    const updated = listProposalDrafts(tenderId).find(d => d.id === draft!.id)!;
    expect(updated.is_stale).toBe(1);
    expect(updated.stale_reason).toContain('Alert accepted:');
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

  describe('Upgrade 5.1: auto-filled RFP prescribed form tables', () => {
    beforeEach(() => {
      db.prepare('UPDATE tenders SET extracted_text = ? WHERE id = ?').run(
        [
          'SECTION 3. TECHNICAL PROPOSAL STANDARD FORMS',
          'TECH-1: Firm Profile of Lead Bidder and JV Partner',
          "TECH-2: Firm's Similar Experience",
          'TECH-6: Curriculum Vitae (CV) of Proposed Key Experts',
          'FIN-1: Financial Proposal Submission Form',
          'Affidavit of Non-Blacklisting on PKR 100 Stamp Paper'
        ].join('\n'),
        tenderId
      );
      upsertKnowledgeCard({
        company_id: leadId,
        card_type: 'personnel_cv',
        title: 'Engr. Sana Khan —Team Leader',
        verified: 1,
        fields: { full_name: 'Engr. Sana Khan', proposed_role: 'Team Leader', experience: '15 years' }
      });
      upsertKnowledgeCard({
        company_id: leadId,
        card_type: 'project_credential',
        title: 'Unverified Hydro Plant Rehabilitation',
        verified: 0,
        fields: { client: 'WAPDA', contract_value_pkr: 'PKR 900M' }
      });
      upsertKnowledgeCard({
        company_id: leadId,
        card_type: 'personnel_cv',
        title: 'Unverified Expert',
        verified: 0,
        fields: { full_name: 'Unverified Expert Person' }
      });
    });

    it('classifies form codes and titles into vault-backed templates', () => {
      expect(classifyFormTemplate({ form_code: 'TECH-1', title: 'TECH-1: Submission Form' })).toBe('firm_profile');
      expect(classifyFormTemplate({ form_code: 'TECH-2', title: 'TECH-2' })).toBe('similar_experience');
      expect(classifyFormTemplate({ form_code: 'TECH-5', title: 'TECH-5' })).toBe('team_cvs');
      expect(classifyFormTemplate({ form_code: 'FIN-1', title: 'FIN-1' })).toBe('statutory_declarations');
      expect(classifyFormTemplate({ form_code: 'TECH-4', title: 'TECH-4: Methodology' })).toBeNull();
      expect(
        classifyFormTemplate({ form_code: 'AFFIDAVIT-OF-NON-BLACKL', title: 'Affidavit of Non-Blacklisting' })
      ).toBe('statutory_declarations');
    });

    it('fills Pack 3 tables only from verified cards and flags gaps as [ACTION REQUIRED]', async () => {
      db.prepare(
        `INSERT OR REPLACE INTO knowledge_base_items (id, company_id, title, doc_kind, filename, local_path, mime_type, size_bytes)
         VALUES ('p5-proof', ?, 'Audit letter', 'past_proposal', 'a.pdf', 'a.pdf', 'application/pdf', 1)`
      ).run(leadId);
      createFirmFact({
        company_id: leadId,
        fact_key: 'professional_staff',
        value_number: 12,
        period_year: 2025,
        proof_item_id: 'p5-proof'
      });
      detectRfpPrescribedForms(tenderId);
      const draft = await generateProposalPack({ tenderId, packType: 'pack3_technical' });
      const { value: text } = await mammoth.extractRawText({ path: draft!.docx_path! });

      expect(text).toContain('Prescribed RFP Forms (Auto-filled from Verified Firm Vault)');
      // TECH-1 firm profile: lead + JV columns, missing JV SECP flagged
      expect(text).toContain('Apex Consulting Engineers Pvt Ltd');
      expect(text).toContain('Delta Solar (JV Partner)');
      expect(text).toContain('[ACTION REQUIRED: SECP registration]');
      // EX-1c: the cell states the register fact itself
      expect(text).toContain('12 staff (year 2025)');
      expect(text).toContain('[ACTION REQUIRED: legal form]');
      // TECH-2 similar experience: verified credential row, missing client flagged
      expect(text).toContain('1MW Campus Solarization');
      expect(text).toContain('[ACTION REQUIRED: client]');
      // TECH-6 CVs: verified CV row
      expect(text).toContain('Engr. Sana Khan');
      expect(text).toContain('Team Leader');
      expect(text).toContain('[ACTION REQUIRED: highest qualification]');
      // Fact-Lock: unverified cards never appear
      expect(text).not.toContain('Unverified Hydro Plant');
      expect(text).not.toContain('WAPDA');
      expect(text).not.toContain('Unverified Expert Person');
      // Statutory tables (with their Valid Until column) belong to Pack 4, not Pack 3
      expect(text).not.toContain('Valid Until');
    });

    it('fills Pack 4 statutory table, skips excluded forms and never touches -WORKING.docx', async () => {
      const forms = detectRfpPrescribedForms(tenderId);
      const v1 = await generateProposalPack({ tenderId, packType: 'pack4_declarations' });
      const handoff = ensureWorkingCopy(v1!.id)!;
      fs.writeFileSync(handoff.draft.working_docx_path!, 'OPERATOR-PACK4-EDITS');
      const workingStat = fs.statSync(handoff.draft.working_docx_path!);

      const v2 = await generateProposalPack({ tenderId, packType: 'pack4_declarations' });
      const { value: text } = await mammoth.extractRawText({ path: v2!.docx_path! });
      expect(text).toContain('PEC C4 Renewable Energy');
      expect(text).toContain('Delta Solar (JV Partner)');
      expect(text).toContain('[ACTION REQUIRED: reference no.]');
      expect(fs.readFileSync(handoff.draft.working_docx_path!, 'utf8')).toBe('OPERATOR-PACK4-EDITS');
      expect(fs.statSync(handoff.draft.working_docx_path!).mtimeMs).toBe(workingStat.mtimeMs);
      expect(v2!.working_docx_path).toBe(handoff.draft.working_docx_path);

      // Excluding every statutory form removes the table on the next version
      for (const f of forms) {
        if (classifyFormTemplate(f) === 'statutory_declarations') updateRfpFormStatus(f.id, 'skip');
      }
      const v3 = await generateProposalPack({ tenderId, packType: 'pack4_declarations' });
      const { value: v3Text } = await mammoth.extractRawText({ path: v3!.docx_path! });
      expect(v3Text).not.toContain('Prescribed RFP Forms (Auto-filled from Verified Firm Vault)');
    });

    it('buildPrescribedFormTables drops unverified, expired and non-team cards even if passed in', () => {
      const forms = detectRfpPrescribedForms(tenderId);
      const base = { fields: {}, created_at: '', updated_at: '' };
      const tables = buildPrescribedFormTables({
        packType: 'pack3_technical',
        forms,
        members: [],
        cards: [
          { ...base, id: 'a', company_id: leadId, card_type: 'project_credential', title: 'Leaky', verified: 0 },
          { ...base, id: 'b', company_id: 'other', card_type: 'project_credential', title: 'Foreign', verified: 1 }
        ]
      });
      const experience = tables.find(t => t.template === 'similar_experience')!;
      expect(experience.rows).toEqual([
        ['1', '[ACTION REQUIRED: verified project_credential card]', '', '', '', '', '']
      ]);
      expect(tables.find(t => t.template === 'firm_profile')!.rows[0][1]).toBe(
        '[ACTION REQUIRED: Assign Lead Bidder in Firm Vault]'
      );
    });
  });

  describe('S-3: 4-subfolder layout, procurement-type naming & OneDrive auto-save', () => {
    const tempRoots: string[] = [];

    beforeEach(() => {
      fs.rmSync(path.join(PROPOSALS_DIR, tenderId), { recursive: true, force: true });
    });

    afterEach(() => {
      saveBidFolderSettings({ enabled: false, root: '' });
      for (const dir of tempRoots) fs.rmSync(dir, { recursive: true, force: true });
      tempRoots.length = 0;
    });

    it('detects procurement type (EOI, PQ, RFQ, RFP) and formats deterministic Windows-safe filenames', async () => {
      expect(
        detectProcurementType({
          title: 'EOI for Solar Audit',
          reference_no: 'EOI-1',
          description: '',
          extracted_text: ''
        })
      ).toBe('EOI');
      expect(
        detectProcurementType({
          title: 'Pre-Qualification of Consultants',
          reference_no: 'PQ-2',
          description: '',
          extracted_text: ''
        })
      ).toBe('PQ');
      expect(
        detectProcurementType({
          title: 'Request for Quotation: Laptops',
          reference_no: 'RFQ-3',
          description: '',
          extracted_text: ''
        })
      ).toBe('RFQ');
      expect(
        detectProcurementType({ title: 'Campus Consultancy', reference_no: 'T-4', description: '', extracted_text: '' })
      ).toBe('RFP');

      const eoiDraft = await generateProposalPack({
        tenderId,
        packType: 'pack3_technical',
        procurementType: 'EOI'
      });
      expect(path.basename(eoiDraft!.docx_path!)).toBe('01 EOI Proposal - Apex Eng - v1.docx');

      const pqDraft = await generateProposalPack({
        tenderId,
        packType: 'pack3_technical',
        procurementType: 'PQ'
      });
      expect(path.basename(pqDraft!.docx_path!)).toBe('01 PQ Dossier - Apex Eng - v2.docx');

      const finDraft = await generateProposalPack({ tenderId, packType: 'financial_framework' });
      expect(path.basename(finDraft!.xlsx_path!)).toBe('03 Financial Framework - Apex Eng - v1.xlsx');
    });

    it('auto-saves packs to 02 Internal Analysis / 04 Submission Package, creates Evidence & Frozen-<date>, and preserves -WORKING.docx', async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-s3-onedrive-'));
      tempRoots.push(root);
      fs.mkdirSync(path.join(root, 'In Progress'), { recursive: true });
      saveBidFolderSettings({ enabled: true, root });

      detectRfpPrescribedForms(tenderId);
      const pack1 = await generateProposalPack({ tenderId, packType: 'pack1_gonogo' });
      const pack3 = await generateProposalPack({ tenderId, packType: 'pack3_technical' });
      const fin = await generateProposalPack({ tenderId, packType: 'financial_framework' });

      const inProgressDirs = fs.readdirSync(path.join(root, 'In Progress'));
      expect(inProgressDirs.length).toBe(1);
      const bidFolder = path.join(root, 'In Progress', inProgressDirs[0]);

      // 01 Tender Documents untouched (only created by bidFolderCopy, no proposal files inside)
      const tenderDocsDir = path.join(bidFolder, '01 Tender Documents');
      expect(fs.existsSync(tenderDocsDir)).toBe(true);
      expect(fs.readdirSync(tenderDocsDir)).toHaveLength(0);

      // 02 Internal Analysis has pack1
      const internalDir = path.join(bidFolder, '02 Internal Analysis');
      expect(fs.existsSync(path.join(internalDir, '01 Go-No-Go & Compliance - Apex Eng - v1.docx'))).toBe(true);

      // 03 Reference Documents is lazy (not created until requested)
      const refDir = path.join(bidFolder, '03 Reference Documents');
      expect(fs.existsSync(refDir)).toBe(false);
      await ensureReferenceDocumentsDir(tenderId);
      expect(fs.existsSync(refDir)).toBe(true);

      // 04 Submission Package has pack3, financial_framework, and requirement-driven Evidence\ subfolders
      const subDir = path.join(bidFolder, '04 Submission Package');
      expect(fs.existsSync(path.join(subDir, '01 Technical Proposal - Apex Eng - v1.docx'))).toBe(true);
      expect(fs.existsSync(path.join(subDir, '03 Financial Framework - Apex Eng - v1.xlsx'))).toBe(true);
      expect(fs.existsSync(path.join(subDir, 'Evidence', '01 Statutory & Tax'))).toBe(true);
      expect(fs.existsSync(path.join(subDir, 'Evidence', '02 Financials & Audit'))).toBe(true);
      expect(fs.existsSync(path.join(subDir, 'Evidence', '03 Past Experience'))).toBe(true);

      // -WORKING.docx exported on creation and never overwritten on subsequent exports
      const handoff = ensureWorkingCopy(pack3!.id)!;
      expect(handoff.created).toBe(true);
      await exportProposalDraftToOneDrive(pack3!.id);
      const oneDriveWorking = path.join(subDir, '01 Technical Proposal - Apex Eng-WORKING.docx');
      expect(fs.existsSync(oneDriveWorking)).toBe(true);
      fs.writeFileSync(oneDriveWorking, 'OPERATOR-ONEDRIVE-EDITS');

      // Re-exporting bumps v2 -> v3 and leaves -WORKING.docx untouched
      const exportAgain = await exportProposalDraftToOneDrive(pack3!.id);
      expect(exportAgain.exported.some(e => e.filename === '01 Technical Proposal - Apex Eng - v3.docx')).toBe(true);
      expect(fs.readFileSync(oneDriveWorking, 'utf8')).toBe('OPERATOR-ONEDRIVE-EDITS');

      // Freezing snapshot populates 04 Submission Package\Frozen-<YYYY-MM-DD>\
      const snap = freezeSubmittedSnapshot(tenderId)!;
      const frozenDir = await exportFrozenSnapshotToOneDrive(tenderId, snap, '2026-12-18');
      expect(frozenDir).toBe(path.join(subDir, 'Frozen-2026-12-18'));
      expect(fs.existsSync(frozenDir!)).toBe(true);
      expect(fs.readdirSync(frozenDir!).length).toBeGreaterThanOrEqual(2);
      expect(pack1).not.toBeNull();
      expect(fin).not.toBeNull();
    });

    it('falls back cleanly to data/proposals/ when OneDrive bid folders are disabled', async () => {
      saveBidFolderSettings({ enabled: false, root: '' });
      const draft = await generateProposalPack({ tenderId, packType: 'financial_framework' });
      expect(draft).not.toBeNull();
      expect(draft!.xlsx_path && fs.existsSync(draft!.xlsx_path)).toBe(true);
    });
  });
});
