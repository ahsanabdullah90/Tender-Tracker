import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createKnowledgeItem,
  createProposalDraft,
  db,
  FIRM_VAULT_DIR,
  getKnowledgeItemById,
  getProposalDraftById,
  initDatabase,
  listCompanies,
  PROPOSALS_DIR,
  updateProposalDraft,
  upsertCompany
} from '../../src/server/db/index.js';
import { RELATIVE_PATH_MIGRATIONS, relativizeStoredPath } from '../../src/server/db/schemaRelativePathMigrations.js';
import { DATA_DIR, fromStoredPath, toStoredPath } from '../../src/server/domain/paths.js';

const COMPANY = 'comp-relpath';
const TENDER = 't-relpath';

const rawRow = (sql: string, ...args: unknown[]) => db.prepare(sql).get(...args) as Record<string, string | null>;

describe('file paths are stored relative to the data folder (B2)', () => {
  const cleanup = () => {
    db.prepare('DELETE FROM proposal_drafts WHERE tender_id = ?').run(TENDER);
    db.prepare('DELETE FROM tenders WHERE id = ?').run(TENDER);
    db.prepare('DELETE FROM knowledge_base_items WHERE company_id = ?').run(COMPANY);
    db.prepare('DELETE FROM companies WHERE id = ?').run(COMPANY);
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url, pipeline_status)
       VALUES (?, ?, 'Relative paths', 'Dept', 'sppra', 'SPPRA', 'https://example.com/r', 'New Opportunity')`
    ).run(TENDER, TENDER);
  });
  afterEach(cleanup);

  it('converts both ways and leaves paths outside the data folder alone', () => {
    const inside = path.join(DATA_DIR, 'firm-vault', 'c1', 'logo.png');
    expect(toStoredPath(inside)).toBe('firm-vault/c1/logo.png');
    expect(fromStoredPath('firm-vault/c1/logo.png')).toBe(inside);
    const outside = path.resolve(DATA_DIR, '..', 'elsewhere', 'a.docx');
    expect(toStoredPath(outside)).toBe(outside);
    expect(fromStoredPath(outside)).toBe(outside);
    expect(toStoredPath(null)).toBeNull();
    expect(fromStoredPath('')).toBe('');
  });

  it('saves Vault and proposal paths relative and hands back full paths', () => {
    const logo = path.join(FIRM_VAULT_DIR, COMPANY, 'logo.png');
    const company = upsertCompany({ id: COMPANY, legal_name: 'Rel Co', short_name: 'Rel', logo_path: logo });
    expect(company.logo_path).toBe(logo);
    expect(rawRow('SELECT logo_path FROM companies WHERE id = ?', COMPANY).logo_path).toBe(
      `firm-vault/${COMPANY}/logo.png`
    );
    expect(listCompanies().find(c => c.id === COMPANY)?.logo_path).toBe(logo);

    const file = path.join(FIRM_VAULT_DIR, COMPANY, 'ntn.pdf');
    const item = createKnowledgeItem({
      company_id: COMPANY,
      title: 'NTN',
      doc_kind: 'company_profile',
      filename: 'ntn.pdf',
      local_path: file,
      mime_type: 'application/pdf',
      size_bytes: 10,
      extracted_text: '',
      chunk_count: 0
    });
    expect(item.local_path).toBe(file);
    expect(rawRow('SELECT local_path FROM knowledge_base_items WHERE id = ?', item.id).local_path).toBe(
      `firm-vault/${COMPANY}/ntn.pdf`
    );
    expect(getKnowledgeItemById(item.id)?.local_path).toBe(file);

    const docx = path.join(PROPOSALS_DIR, TENDER, 'draft.docx');
    const draft = createProposalDraft({
      tender_id: TENDER,
      pack_type: 'pack3_technical',
      title: 'Draft',
      version: 1,
      content_markdown: '# x',
      docx_path: docx
    });
    expect(draft.docx_path).toBe(docx);
    expect(rawRow('SELECT docx_path FROM proposal_drafts WHERE id = ?', draft.id).docx_path).toBe(
      `proposals/${TENDER}/draft.docx`
    );
    const working = path.join(PROPOSALS_DIR, TENDER, 'draft-WORKING.docx');
    updateProposalDraft(draft.id, { working_docx_path: working });
    const raw = rawRow('SELECT docx_path, working_docx_path FROM proposal_drafts WHERE id = ?', draft.id);
    expect(raw).toMatchObject({
      docx_path: `proposals/${TENDER}/draft.docx`,
      working_docx_path: `proposals/${TENDER}/draft-WORKING.docx`
    });
    expect(getProposalDraftById(draft.id)?.working_docx_path).toBe(working);
  });

  it('migration v26 rewrites old absolute rows and leaves everything else', () => {
    const dataDir = path.resolve('C:/data-here');
    const here = path.join(dataDir, 'firm-vault', 'c1', 'a.pdf');
    const none = () => false;
    expect(relativizeStoredPath(here, 'firm-vault', dataDir, none)).toBe('firm-vault/c1/a.pdf');
    // Saved on another PC: its file is not here, and it names the firm-vault folder.
    expect(relativizeStoredPath('D:\\Old PC\\app\\data\\firm-vault\\c1\\b.pdf', 'firm-vault', dataDir, none)).toBe(
      'firm-vault/c1/b.pdf'
    );
    expect(relativizeStoredPath('/home/x/data/proposals/t1/d.docx', 'proposals', dataDir, none)).toBe(
      'proposals/t1/d.docx'
    );
    // Its file does exist, or it is no data folder at all, or it is already relative: untouched.
    expect(
      relativizeStoredPath('D:\\Old PC\\data\\firm-vault\\c1\\b.pdf', 'firm-vault', dataDir, () => true)
    ).toBeNull();
    expect(relativizeStoredPath('D:\\Documents\\letterhead.png', 'firm-vault', dataDir, none)).toBeNull();
    expect(relativizeStoredPath('firm-vault/c1/a.pdf', 'firm-vault', dataDir, none)).toBeNull();
    expect(relativizeStoredPath(null, 'firm-vault', dataDir, none)).toBeNull();

    // The migration itself, on the live test database with old-style rows.
    upsertCompany({ id: COMPANY, legal_name: 'Rel Co', short_name: 'Rel' });
    db.prepare('UPDATE companies SET logo_path = ?, letterhead_path = ? WHERE id = ?').run(
      path.join(DATA_DIR, 'firm-vault', COMPANY, 'logo.png'),
      'C:\\Elsewhere\\letterhead.png',
      COMPANY
    );
    RELATIVE_PATH_MIGRATIONS[0].up(db);
    expect(rawRow('SELECT logo_path, letterhead_path FROM companies WHERE id = ?', COMPANY)).toEqual({
      logo_path: `firm-vault/${COMPANY}/logo.png`,
      letterhead_path: 'C:\\Elsewhere\\letterhead.png'
    });
    RELATIVE_PATH_MIGRATIONS[0].up(db); // running it twice changes nothing
    expect(rawRow('SELECT logo_path FROM companies WHERE id = ?', COMPANY).logo_path).toBe(
      `firm-vault/${COMPANY}/logo.png`
    );
    expect(fs.existsSync(DATA_DIR)).toBe(true);
  });
});
