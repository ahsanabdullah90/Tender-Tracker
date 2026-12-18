import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../server.js';
import { createRuntimeContext } from '../../src/server/runtime/context.js';
import {
  PROPOSALS_DIR,
  createProposalDraft,
  createProposalSnapshot,
  db,
  getProposalDraftById,
  getTenderById,
  initDatabase
} from '../../src/server/db/index.js';
import { configureProposalDraftOsPorts } from '../../src/server/services/proposal/proposalDraftActions.js';
import { sanitizePreviewHtml } from '../../src/server/services/proposal/proposalDraftFiles.js';
import { writeWordDocument } from '../../src/server/services/proposal/proposalDocx.js';
import { writeFinancialFrameworkXlsx } from '../../src/server/services/proposal/proposalXlsx.js';
import { sha256File } from '../../src/server/services/proposal/proposalShared.js';
import { saveBidFolderSettings } from '../../src/server/services/bidFolderSync.js';

const TENDER = 't-draft-actions';

/** Test helper: the repository refuses to edit a submitted draft, so the status is set directly. */
const setStatus = (id: string, status: 'draft' | 'submitted') =>
  db.prepare('UPDATE proposal_drafts SET status = ? WHERE id = ?').run(status, id);

describe('Proposal Studio draft actions: preview, open, reveal, delete (S-2)', () => {
  const app = createApp(createRuntimeContext());
  const tempDirs: string[] = [];
  let docxPath = '';
  let xlsxPath = '';

  beforeEach(async () => {
    initDatabase();
    db.prepare('DELETE FROM proposal_snapshots WHERE tender_id = ?').run(TENDER);
    db.prepare('DELETE FROM proposal_drafts WHERE tender_id = ?').run(TENDER);
    db.prepare('DELETE FROM tenders WHERE id = ?').run(TENDER);
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, reference_no, title, organization, portal_id, portal_name, direct_url, pipeline_status)
       VALUES (?, ?, 'REF-DA-1', 'Draft actions tender', 'HED KP', 'kppra', 'KPPRA', 'https://example.com/da', 'Planned')`
    ).run(TENDER, TENDER);
    const tender = getTenderById(TENDER)!;
    const dir = path.join(PROPOSALS_DIR, TENDER);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    docxPath = path.join(dir, 'technical.docx');
    xlsxPath = path.join(dir, 'financial.xlsx');
    await writeWordDocument({
      destPath: docxPath,
      tender,
      title: 'Technical Proposal',
      lead: null,
      markdown: '## Our Approach\n\nWe deliver on time.'
    });
    await writeFinancialFrameworkXlsx({ destPath: xlsxPath, tender, lead: null, allMembers: [] });
  });

  afterEach(() => {
    configureProposalDraftOsPorts();
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
    tempDirs.length = 0;
    db.prepare('DELETE FROM proposal_snapshots WHERE tender_id = ?').run(TENDER);
    db.prepare('DELETE FROM proposal_drafts WHERE tender_id = ?').run(TENDER);
    db.prepare('DELETE FROM tenders WHERE id = ?').run(TENDER);
    fs.rmSync(path.join(PROPOSALS_DIR, TENDER), { recursive: true, force: true });
  });

  const makeDraft = (extra: Partial<Parameters<typeof createProposalDraft>[0]> = {}) =>
    createProposalDraft({
      tender_id: TENDER,
      pack_type: 'pack3_technical',
      title: 'Technical Proposal',
      version: 1,
      content_markdown: '# x',
      docx_path: docxPath,
      ...extra
    });

  it('keeps only safe tags and drops scripts and attributes from the preview HTML', () => {
    const out = sanitizePreviewHtml(
      '<h1 onclick="x()">Title</h1><p>Hello <script>alert(1)</script><img src="x" onerror="y()"><a href="javascript:z()">link</a></p>'
    );
    expect(out).toBe('<h1>Title</h1><p>Hello link</p>');
  });

  it('previews a Word file and a workbook as readable text', async () => {
    const draft = makeDraft({ xlsx_path: xlsxPath });
    const word = await request(app).get(`/api/proposals/drafts/${draft.id}/preview?kind=docx`);
    expect(word.status).toBe(200);
    expect(word.body.preview.format).toBe('docx');
    expect(word.body.preview.html).toContain('Our Approach');
    expect(word.body.preview.html).not.toMatch(/<script|onclick|<img/i);

    const sheet = await request(app).get(`/api/proposals/drafts/${draft.id}/preview?kind=xlsx`);
    expect(sheet.status).toBe(200);
    expect(sheet.body.preview.format).toBe('xlsx');
    expect(sheet.body.preview.sheets[0].name).toBe('Summary');
    expect(sheet.body.preview.sheets[0].rows[0][0]).toContain('FINANCIAL PROPOSAL FRAMEWORK');

    expect((await request(app).get(`/api/proposals/drafts/${draft.id}/preview?kind=pdf`)).status).toBe(400);
    expect((await request(app).get('/api/proposals/drafts/nope/preview')).status).toBe(404);
  });

  it('opens and reveals the draft file chosen by the server, never a path from the request', async () => {
    const openFile = vi.fn();
    const revealFile = vi.fn();
    configureProposalDraftOsPorts({ openFile, revealFile });
    const draft = makeDraft({ xlsx_path: xlsxPath });

    const open = await request(app).post(`/api/proposals/drafts/${draft.id}/open`).send({ kind: 'xlsx' });
    expect(open.status).toBe(200);
    expect(openFile).toHaveBeenCalledWith(path.resolve(xlsxPath));

    const reveal = await request(app)
      .post(`/api/proposals/drafts/${draft.id}/reveal`)
      .send({ path: 'C:\\Windows\\system32\\cmd.exe' });
    expect(reveal.status).toBe(200);
    expect(revealFile).toHaveBeenCalledWith(path.resolve(docxPath));

    expect((await request(app).post(`/api/proposals/drafts/${draft.id}/open`).send({ kind: 'working' })).status).toBe(
      404
    );
    expect((await request(app).post('/api/proposals/drafts/nope/open').send({})).status).toBe(404);
  });

  it('refuses to act on a file outside the proposals folder', async () => {
    const openFile = vi.fn();
    configureProposalDraftOsPorts({ openFile });
    const outside = path.join(os.tmpdir(), 'outside-proposals.docx');
    fs.writeFileSync(outside, 'x');
    tempDirs.push(outside);
    const draft = makeDraft({ docx_path: outside });
    const res = await request(app).post(`/api/proposals/drafts/${draft.id}/open`).send({});
    expect(res.status).toBe(400);
    expect(openFile).not.toHaveBeenCalled();
    expect((await request(app).delete(`/api/proposals/drafts/${draft.id}`)).status).toBe(400);
    expect(fs.existsSync(outside)).toBe(true);
  });

  it('deletes a draft: its files and unchanged OneDrive copies go to the Recycle Bin, an edited copy stays', async () => {
    const bidFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-s2-bid-'));
    tempDirs.push(bidFolder);
    const drafts = path.join(bidFolder, 'Proposal Drafts');
    fs.mkdirSync(drafts);
    fs.copyFileSync(docxPath, path.join(drafts, 'Technical Proposal - v1.docx'));
    fs.writeFileSync(path.join(drafts, 'Technical Proposal - v2.docx'), 'the operator edited this copy');
    const recycled: string[] = [];
    configureProposalDraftOsPorts({
      bidFolderPath: () => bidFolder,
      recycleFile: async filePath => {
        recycled.push(filePath);
        fs.rmSync(filePath, { force: true });
      }
    });
    const draft = makeDraft({ xlsx_path: xlsxPath });
    const res = await request(app).delete(`/api/proposals/drafts/${draft.id}`);
    expect(res.status).toBe(200);
    expect(res.body.removedLocal.sort()).toEqual(['financial.xlsx', 'technical.docx']);
    expect(res.body.removedOneDrive).toEqual(['Technical Proposal - v1.docx']);
    expect(recycled).toHaveLength(3);
    expect(getProposalDraftById(draft.id)).toBeNull();
    expect(fs.existsSync(docxPath)).toBe(false);
    expect(fs.existsSync(path.join(drafts, 'Technical Proposal - v2.docx'))).toBe(true);
    expect((await request(app).delete(`/api/proposals/drafts/${draft.id}`)).status).toBe(404);
  });

  it('blocks deleting a submitted draft or one whose file is in a frozen snapshot', async () => {
    const recycleFile = vi.fn();
    configureProposalDraftOsPorts({ recycleFile });

    const submitted = makeDraft();
    setStatus(submitted.id, 'submitted');
    const blocked = await request(app).delete(`/api/proposals/drafts/${submitted.id}`);
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe('DRAFT_FROZEN');

    const frozen = makeDraft({ pack_type: 'pack2_queries', title: 'Queries', xlsx_path: xlsxPath });
    createProposalSnapshot(TENDER, [
      {
        pack_type: 'pack2_queries',
        title: 'Queries',
        filename: 'financial.xlsx',
        path: xlsxPath,
        sha256: sha256File(xlsxPath)
      }
    ]);
    setStatus(frozen.id, 'draft');
    const blockedFrozen = await request(app).delete(`/api/proposals/drafts/${frozen.id}`);
    expect(blockedFrozen.status).toBe(409);
    expect(recycleFile).not.toHaveBeenCalled();
    expect(getProposalDraftById(frozen.id)).toBeDefined();
    expect(fs.existsSync(xlsxPath)).toBe(true);
  });

  it('deletes unchanged copies in 02 Internal Analysis and 04 Submission Package while leaving edited copies intact', async () => {
    const bidFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-s3-del-'));
    tempDirs.push(bidFolder);
    const internalDir = path.join(bidFolder, '02 Internal Analysis');
    const subDir = path.join(bidFolder, '04 Submission Package');
    fs.mkdirSync(internalDir, { recursive: true });
    fs.mkdirSync(subDir, { recursive: true });
    fs.copyFileSync(docxPath, path.join(internalDir, '01 Go-No-Go - Bidder - v1.docx'));
    fs.copyFileSync(xlsxPath, path.join(subDir, '03 Financial Framework - Bidder - v1.xlsx'));
    fs.writeFileSync(path.join(subDir, '03 Financial Framework - Bidder - v2.xlsx'), 'edited in excel');

    const recycled: string[] = [];
    configureProposalDraftOsPorts({
      bidFolderPath: () => bidFolder,
      recycleFile: async filePath => {
        recycled.push(filePath);
        fs.rmSync(filePath, { force: true });
      }
    });

    const draft = makeDraft({ xlsx_path: xlsxPath });
    const res = await request(app).delete(`/api/proposals/drafts/${draft.id}`);
    expect(res.status).toBe(200);
    expect(res.body.removedOneDrive.sort()).toEqual([
      '01 Go-No-Go - Bidder - v1.docx',
      '03 Financial Framework - Bidder - v1.xlsx'
    ]);
    expect(fs.existsSync(path.join(subDir, '03 Financial Framework - Bidder - v2.xlsx'))).toBe(true);
  });

  it('accepts procurementType override on /generate and exports .xlsx drafts to 04 Submission Package', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-s3-api-'));
    tempDirs.push(root);
    fs.mkdirSync(path.join(root, 'Planned'), { recursive: true });
    saveBidFolderSettings({ enabled: true, root });

    try {
      const genRes = await request(app)
        .post(`/api/proposals/${TENDER}/generate`)
        .send({ packType: 'pack3_technical', procurementType: 'EOI' });
      expect(genRes.status).toBe(201);
      expect(path.basename(genRes.body.draft.docx_path)).toBe('01 EOI Proposal - Bidder - v1.docx');

      const finGen = await request(app)
        .post(`/api/proposals/${TENDER}/generate`)
        .send({ packType: 'financial_framework' });
      expect(finGen.status).toBe(201);

      const exportRes = await request(app).post(`/api/proposals/drafts/${finGen.body.draft.id}/export-onedrive`);
      expect(exportRes.status).toBe(200);
      expect(exportRes.body.folderPath).toContain('04 Submission Package');
      expect(exportRes.body.exported[0].kind).toBe('xlsx');
      expect(exportRes.body.exported[0].filename).toBe('03 Financial Framework - Bidder - v2.xlsx');
    } finally {
      saveBidFolderSettings({ enabled: false, root: '' });
    }
  });
});
