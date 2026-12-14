import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  db,
  initDatabase,
  listKnowledgeCards,
  listKnowledgeItems,
  upsertCompany,
  upsertKnowledgeCard
} from '../../src/server/db/index.js';
import { evaluateVaultReadiness, inferVaultDocKindFromFilename } from '../../src/server/domain/vaultReadiness.js';
import { VaultImportError, importVaultFolder } from '../../src/server/services/vaultBulkImport.js';

describe('Phase 1A: Firm Vault Bulk Onboarding & 5-Pillar Readiness', () => {
  const tempDirs: string[] = [];

  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM knowledge_cards').run();
    db.prepare('DELETE FROM knowledge_base_chunks').run();
    db.prepare('DELETE FROM knowledge_base_items').run();
    db.prepare('DELETE FROM companies').run();
  });

  afterEach(() => {
    for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true });
    tempDirs.length = 0;
  });

  it('classifies filenames into VaultDocumentKind accurately', () => {
    expect(inferVaultDocKindFromFilename('PEC_C2_Certificate_2026.pdf')).toBe('statutory_certificate');
    expect(inferVaultDocKindFromFilename('CV_Nadeem_Kiani_TeamLead.docx')).toBe('cv');
    expect(inferVaultDocKindFromFilename('KMU_Completion_Certificate.pdf')).toBe('work_order_or_certificate');
    expect(inferVaultDocKindFromFilename('Audited_Financials_FY2025.pdf')).toBe('company_profile');
    expect(inferVaultDocKindFromFilename('Technical_Proposal_Sample.docx')).toBe('past_proposal');
  });

  it('evaluates 5-pillar readiness including expired statutory certificates and 5/5 ready', () => {
    const comp = upsertCompany({
      legal_name: 'DNK Education Services',
      short_name: 'DNK',
      ntn: '1234567-8',
      sales_tax_regs: 'SRB-123, KPRA-456',
      secp_no: 'SECP-001',
      pec_pseb_regs: 'PEC C-4',
      annual_turnover_pkr: '150000000',
      authorized_signatory_name: 'Nadeem Kiani',
      authorized_signatory_designation: 'Executive Director',
      registered_address: 'Islamabad'
    });

    const expiredCard = upsertKnowledgeCard({
      company_id: comp.id,
      card_type: 'statutory_proof',
      title: 'PEC Certificate 2024',
      verified: 1,
      valid_until: '2025-01-01',
      fields: { number: 'PEC-123' }
    });

    const partial = evaluateVaultReadiness(
      [comp],
      [expiredCard],
      [],
      'C:\\OneDrive\\DNK Work\\Firm Vault',
      new Date('2026-12-14')
    );
    expect(partial.pillars.find(p => p.id === 'statutory_registrations')?.status).toBe('expired');
    expect(partial.readyCount).toBe(1);

    // Fix statutory expiry, add project + CV + audited financials doc -> 5/5 ready
    db.prepare('DELETE FROM knowledge_cards').run();
    const validCards = [
      upsertKnowledgeCard({
        company_id: comp.id,
        card_type: 'statutory_proof',
        title: 'PEC Certificate 2027',
        verified: 1,
        valid_until: '2027-06-30',
        fields: { number: 'PEC-123' }
      }),
      upsertKnowledgeCard({
        company_id: comp.id,
        card_type: 'project_credential',
        title: 'KMU Smart Classrooms',
        verified: 1,
        fields: { client: 'KMU', value_pkr: '45M' }
      }),
      upsertKnowledgeCard({
        company_id: comp.id,
        card_type: 'personnel_cv',
        title: 'Nadeem Kiani — Project Director',
        verified: 1,
        fields: { role: 'Project Director' }
      })
    ];
    const ready = evaluateVaultReadiness(
      [comp],
      validCards,
      [
        {
          id: 'doc-fin-1',
          company_id: comp.id,
          title: 'Audited Financials 2025',
          doc_kind: 'company_profile',
          filename: 'Audited_Financials_2025.pdf',
          local_path: '',
          mime_type: 'application/pdf',
          size_bytes: 1024,
          chunk_count: 1,
          created_at: '2026-12-14'
        }
      ],
      'C:\\OneDrive\\DNK Work\\Firm Vault',
      new Date('2026-12-14')
    );
    expect(ready.readyCount).toBe(5);
    expect(ready.scorePct).toBe(100);
  });

  it('batch-imports supported files from a folder, skips existing on re-run, and validates path', async () => {
    await expect(importVaultFolder({ folderPath: 'relative/path' })).rejects.toThrow(VaultImportError);

    const comp = upsertCompany({ legal_name: 'DNK Education Services', short_name: 'DNK' });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-vault-bulk-'));
    tempDirs.push(dir);

    fs.writeFileSync(
      path.join(dir, 'PEC_Registration_2027.txt'),
      'PEC Registration No: 12345 Category C-4 Valid until 30 Jun 2027. NTN: 9988776-1.'
    );
    fs.writeFileSync(
      path.join(dir, 'CV_Project_Manager.txt'),
      'Curriculum Vitae: Tariq Mahmood, Project Manager, 12 years experience in EdTech.'
    );
    fs.writeFileSync(path.join(dir, '~$temp.docx'), 'ignored');

    const first = await importVaultFolder({ folderPath: dir, companyId: comp.id });
    expect(first.scannedFiles).toBe(2);
    expect(first.importedFiles).toBe(2);
    expect(first.skippedExisting).toBe(0);
    expect(listKnowledgeItems(comp.id)).toHaveLength(2);
    expect(listKnowledgeCards({ companyId: comp.id }).every(c => c.verified === 0)).toBe(true);

    // Re-running skips already-imported files
    const second = await importVaultFolder({ folderPath: dir, companyId: comp.id });
    expect(second.importedFiles).toBe(0);
    expect(second.skippedExisting).toBe(2);
  });
});
