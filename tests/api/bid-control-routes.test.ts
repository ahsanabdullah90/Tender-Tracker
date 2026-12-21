import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { daysFromNow, pktDateFromNow, pktDateText } from '../setup/dates.js';
import { createApp } from '../../server.js';
import { createRuntimeContext } from '../../src/server/runtime/context.js';
import {
  PROPOSALS_DIR,
  createProposalDraft,
  db,
  initDatabase,
  replaceRfpFormsForTender,
  setTenderBidTeam,
  upsertCompany
} from '../../src/server/db/index.js';
import { BID_FOLDER_MARKER, saveBidFolderSettings } from '../../src/server/services/bidFolderSync.js';

describe('Phase 2 Bid Control Center API routes', () => {
  const tempDirs: string[] = [];
  const app = createApp(createRuntimeContext());

  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM tender_bid_teams').run();
    db.prepare('DELETE FROM companies').run();
    db.prepare('DELETE FROM tender_checklist_items').run();
    db.prepare('DELETE FROM tender_milestones').run();
    db.prepare('DELETE FROM proposal_drafts').run();
    db.prepare('DELETE FROM rfp_forms').run();
    db.prepare('DELETE FROM tenders').run();

    db.prepare(
      `INSERT INTO tenders (
        id, canonical_id, reference_no, title, organization, portal_id, portal_name,
        direct_url, domain_tracks, matched_keywords, match_score, closing_date,
        closing_date_formatted, pipeline_status, description
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      't-api-p2',
      'canon-t-api-p2',
      'REF-P2-1',
      'ICT Infrastructure Upgrade',
      'HED KP',
      'kppra',
      'KPPRA',
      'https://portalkp.eprocure.gov.pk/#/tenders/Epadtenders',
      JSON.stringify(['IT']),
      JSON.stringify(['ict']),
      88,
      daysFromNow(14, 6),
      `${pktDateText(14).dMonY}, 11:00 AM`,
      'Under Review',
      `Pre-bid meeting on ${pktDateText(5).dMonY} at 10:00 AM.`
    );
    replaceRfpFormsForTender('t-api-p2', [
      {
        form_code: 'TECH-1',
        title: 'Organization Profile',
        source_doc: 'RFP.pdf',
        page_range: 'p.10',
        target_pack: 'pack3_technical',
        fidelity: 'exact',
        status: 'include'
      }
    ]);
  });

  afterEach(() => {
    saveBidFolderSettings({ enabled: false, root: '' });
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('auto-seeds on move to Planned and supports checklist, milestone, and OneDrive export routes', async () => {
    // Move to Planned -> auto-seeds TECH-1 checklist item & pre-bid milestone
    const statusRes = await request(app).patch('/api/tenders/t-api-p2/status').send({ status: 'Planned' });
    expect(statusRes.status).toBe(200);

    const clRes = await request(app).get('/api/tenders/t-api-p2/checklist');
    expect(clRes.status).toBe(200);
    expect(clRes.body.items).toHaveLength(1);
    expect(clRes.body.items[0].source_ref).toBe('TECH-1');

    // Add custom item + mark ready
    const addRes = await request(app)
      .post('/api/tenders/t-api-p2/checklist')
      .send({ title: 'Audited Financial Statements', category: 'financial' });
    expect(addRes.status).toBe(201);
    const customId = addRes.body.item.id;

    const patchRes = await request(app).patch(`/api/tenders/t-api-p2/checklist/${customId}`).send({ status: 'ready' });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.summary.ready).toBe(1);

    // Upcoming milestones endpoint
    const upRes = await request(app).get('/api/tenders/milestones/upcoming?days=30');
    expect(upRes.status).toBe(200);
    expect(upRes.body.milestones.length).toBeGreaterThanOrEqual(1);

    // Custom milestone CRUD
    const msCreate = await request(app)
      .post('/api/tenders/t-api-p2/milestones')
      .send({ title: 'CDR Bank Submission', kind: 'bid_security_due', due_at: daysFromNow(11, 6) });
    expect(msCreate.status).toBe(201);
    const msId = msCreate.body.milestone.id;

    const msDel = await request(app).delete(`/api/tenders/t-api-p2/milestones/${msId}`);
    expect(msDel.status).toBe(200);

    // Proposal OneDrive export
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-p2-api-'));
    tempDirs.push(rootDir);
    const bidDir = path.join(rootDir, 'Planned', 'ICT Upgrade');
    fs.mkdirSync(bidDir, { recursive: true });
    fs.writeFileSync(path.join(bidDir, BID_FOLDER_MARKER), JSON.stringify({ version: 2, listings: ['t-api-p2'] }));
    saveBidFolderSettings({ enabled: true, root: rootDir });

    const propDir = path.join(PROPOSALS_DIR, 't-api-p2');
    fs.mkdirSync(propDir, { recursive: true });
    const docxPath = path.join(propDir, 'tech.docx');
    fs.writeFileSync(docxPath, 'docx-bytes');

    const draft = createProposalDraft({
      tender_id: 't-api-p2',
      pack_type: 'pack3_technical',
      title: 'Technical Proposal',
      version: 1,
      content_markdown: 'Draft content',
      outline_approved: 1,
      docx_path: docxPath
    });

    const expRes = await request(app).post(`/api/proposals/drafts/${draft.id}/export-onedrive`).send({});
    expect(expRes.status).toBe(200);
    expect(expRes.body.success).toBe(true);
    expect(expRes.body.folderPath).toContain('04 Submission Package');
    expect(expRes.body.exported[0].filename).toBe('01 Technical Proposal - Bidder - v1.docx');
  });

  it('includes expiryWarnings for assigned bid team (or primary own company fallback) on GET /checklist', async () => {
    const primary = upsertCompany({
      legal_name: 'DNK Education Services',
      short_name: 'DNK',
      firm_role: 'own_primary',
      registrations: [
        { id: 'r-p1', authorityKey: 'pec', authorityLabel: 'PEC', regNo: 'PEC-9', validUntil: pktDateFromNow(15) }
      ]
    });
    const jv = upsertCompany({
      legal_name: 'Partner Tech Ltd',
      short_name: 'Partner',
      firm_role: 'jv_partner',
      registrations: [
        { id: 'r-j1', authorityKey: 'pra', authorityLabel: 'PRA', regNo: 'PRA-7', validUntil: pktDateFromNow(-4) }
      ]
    });

    // No bid team yet -> falls back to primary own company only
    const fallbackRes = await request(app).get('/api/tenders/t-api-p2/checklist');
    expect(fallbackRes.status).toBe(200);
    expect(fallbackRes.body.expiryWarnings.expiredCount).toBe(0);
    expect(fallbackRes.body.expiryWarnings.expiringSoonCount).toBe(1);
    expect(fallbackRes.body.expiryWarnings.warnings[0].companyShortName).toBe('DNK');

    // Assign JV partner to bid team -> scoped to assigned team
    setTenderBidTeam('t-api-p2', [
      { company_id: primary.id, role: 'lead' },
      { company_id: jv.id, role: 'jv_partner' }
    ]);
    const teamRes = await request(app).get('/api/tenders/t-api-p2/checklist');
    expect(teamRes.status).toBe(200);
    expect(teamRes.body.expiryWarnings.expiredCount).toBe(1);
    expect(teamRes.body.expiryWarnings.expiringSoonCount).toBe(1);
    expect(teamRes.body.expiryWarnings.warnings.map((w: { companyShortName: string }) => w.companyShortName)).toEqual([
      'Partner',
      'DNK'
    ]);
  });
});
