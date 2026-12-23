import fs from 'fs';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { createRuntimeContext } from '../../src/server/runtime/context.js';
import {
  approveContentBlock,
  createContentBlock,
  createProposalDraft,
  db,
  getContentBlockById,
  initDatabase,
  setAppSetting,
  setTenderBidTeam,
  upsertCompany
} from '../../src/server/db/index.js';
import { resetTextAiCooldownForTests, setTextAiFetchForTests } from '../../src/server/services/textAiState.js';

describe('Approved text library API (S4)', () => {
  const app = createApp(createRuntimeContext());

  beforeEach(() => {
    initDatabase();
    for (const t of ['content_blocks', 'proposal_drafts', 'tender_bid_teams', 'companies', 'tenders']) {
      db.prepare(`DELETE FROM ${t}`).run();
    }
    for (const key of ['deepseek_api_key', 'anthropic_api_key', 'gemini_api_key']) setAppSetting(key, '');
    resetTextAiCooldownForTests();
    setTextAiFetchForTests(null);
  });

  it('creates, lists, approves, edits (approval withdrawn) and deletes a block', async () => {
    const created = await request(app).post('/api/vault/blocks').send({
      title: 'Our methodology',
      body: 'We deliver every assignment through five phases.',
      section_type: 'methodology',
      sector: 'Education'
    });
    expect(created.status).toBe(201);
    const id = created.body.block.id as string;
    expect(created.body.block.approved_at).toBeNull();

    const approved = await request(app).post(`/api/vault/blocks/${id}/approve`).send({ approved_by: 'Ahsan' });
    expect(approved.status).toBe(200);
    expect(approved.body.block).toMatchObject({ approved_by: 'Ahsan' });

    const edited = await request(app)
      .put(`/api/vault/blocks/${id}`)
      .send({ title: 'Our methodology', body: 'Changed wording.', section_type: 'methodology' });
    expect(edited.status).toBe(200);
    expect(edited.body.block).toMatchObject({ approved_at: null, body: 'Changed wording.', sector: null });

    await request(app).post(`/api/vault/blocks/${id}/approve`).send({ approved_by: 'Ahsan' });
    const withdrawn = await request(app).post(`/api/vault/blocks/${id}/withdraw`);
    expect(withdrawn.body.block.approved_at).toBeNull();

    expect((await request(app).get('/api/vault/blocks')).body.blocks).toHaveLength(1);
    expect((await request(app).delete(`/api/vault/blocks/${id}`)).body.success).toBe(true);
    expect((await request(app).delete(`/api/vault/blocks/${id}`)).status).toBe(404);
  });

  it('refuses bad input and unknown blocks in plain words', async () => {
    const noTitle = await request(app).post('/api/vault/blocks').send({ body: 'x', section_type: 'methodology' });
    expect(noTitle.status).toBe(400);
    const badSection = await request(app)
      .post('/api/vault/blocks')
      .send({ title: 'x', body: 'x', section_type: 'poetry' });
    expect(badSection.status).toBe(400);
    const badCompany = await request(app)
      .post('/api/vault/blocks')
      .send({ title: 'x', body: 'x', section_type: 'other', company_id: 'nobody' });
    expect(badCompany.status).toBe(404);
    expect((await request(app).post('/api/vault/blocks/nope/approve').send({ approved_by: 'A' })).status).toBe(404);
    expect((await request(app).post('/api/vault/blocks/nope/withdraw')).status).toBe(404);
    expect((await request(app).post('/api/vault/blocks/nope/approve').send({})).status).toBe(400);
  });

  it('writes an unapproved block when a draft is promoted as approved text', async () => {
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, reference_no, title, organization, portal_id, portal_name, direct_url, pipeline_status)
       VALUES ('t-blk', 't-blk', 'R-1', 'LMS for schools', 'PEF', 'epms_ppra', 'PPRA EPMS', 'https://epms.ppra.gov.pk/t/blk', 'Won')`
    ).run();
    const draft = createProposalDraft({
      tender_id: 't-blk',
      pack_type: 'pack3_technical',
      title: 'Technical proposal',
      version: 1,
      content_markdown: '# Technical proposal'
    });

    const res = await request(app).post(`/api/proposals/drafts/${draft.id}/promote-to-vault`).send({
      cardType: 'text_block',
      sectionHeading: 'Technical Approach and Methodology',
      bodyOverride: 'Our five phases.'
    });
    expect(res.status).toBe(201);
    expect(res.body.block).toMatchObject({
      body: 'Our five phases.',
      section_type: 'methodology',
      approved_at: null,
      source_draft_id: draft.id
    });
    expect(res.body.card).toBeUndefined();
    expect(getContentBlockById(res.body.block.id)).not.toBeNull();
  });

  it('reuses an approved block in the next draft and reports which one', async () => {
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, reference_no, title, organization, portal_id, portal_name, direct_url, pipeline_status)
       VALUES ('t-gen', 't-gen', 'R-2', 'LMS for schools', 'PEF', 'epms_ppra', 'PPRA EPMS', 'https://epms.ppra.gov.pk/t/gen', 'Tracking')`
    ).run();
    const company = upsertCompany({ legal_name: 'Lead Tech Pvt Ltd', short_name: 'LeadTech' });
    setTenderBidTeam('t-gen', [{ company_id: company.id, role: 'lead' }]);

    const approvedText = 'We deliver every assignment through five phases, each ending in a client review.';
    const approved = createContentBlock({ title: 'Our methodology', body: approvedText, section_type: 'methodology' });
    approveContentBlock(approved.id, 'Ahsan');
    createContentBlock({ title: 'Draft idea', body: 'Not approved yet, so never used.', section_type: 'methodology' });

    const res = await request(app).post('/api/proposals/t-gen/generate').send({ packType: 'pack3_technical' });
    expect(res.status).toBe(201);
    expect(res.body.reusedBlocks).toEqual([{ id: approved.id, title: 'Our methodology' }]);
    expect(res.body.draft.content_markdown).toContain(approvedText);
    expect(res.body.draft.content_markdown).not.toContain('never used');
    expect(getContentBlockById(approved.id)).toMatchObject({ use_count: 1 });
    expect(fs.existsSync(res.body.draft.docx_path)).toBe(true);

    // A document type that is not narrative text reuses nothing.
    const queries = await request(app).post('/api/proposals/t-gen/generate').send({ packType: 'pack2_queries' });
    expect(queries.body.reusedBlocks).toEqual([]);
    expect(getContentBlockById(approved.id)?.use_count).toBe(1);
  });
});
