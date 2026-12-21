import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { createRuntimeContext } from '../../src/server/runtime/context.js';
import {
  createProposalDraft,
  db,
  initDatabase,
  listProposalDrafts,
  setTenderBidTeam,
  upsertCompany,
  upsertKnowledgeCard
} from '../../src/server/db/index.js';
import { resolveTeamContext } from '../../src/server/services/proposal/proposalShared.js';
import { prepareBidWorkspace } from '../../src/server/services/bidPrepService.js';

const TENDER = 't-s4-bid-team';
const PREFIX = 'comp-s4-';

const dayOffset = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

describe('Proposal Studio bid-team & pre-flight API (S-4)', () => {
  const app = createApp(createRuntimeContext());

  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM proposal_drafts WHERE tender_id = ?').run(TENDER);
    db.prepare('DELETE FROM tender_bid_teams WHERE tender_id = ?').run(TENDER);
    db.prepare('DELETE FROM tenders WHERE id = ?').run(TENDER);
    db.prepare('DELETE FROM knowledge_cards WHERE company_id LIKE ?').run(`${PREFIX}%`);
    db.prepare('DELETE FROM companies WHERE id LIKE ?').run(`${PREFIX}%`);

    db.prepare(
      `INSERT INTO tenders (id, canonical_id, reference_no, title, organization, portal_id, portal_name, direct_url, pipeline_status, cached_dossiers)
       VALUES (?, ?, 'REF-S4-1', 'S4 Bid Team Tender', 'HED KP', 'kppra', 'KPPRA', 'https://example.com/s4', 'Planned', ?)`
    ).run(
      TENDER,
      TENDER,
      JSON.stringify([
        {
          label: 'RFP.pdf',
          localPath: 'rfp.pdf',
          originalUrl: 'https://example.com/rfp.pdf',
          mimeType: 'application/pdf',
          sha256: 'abc123',
          clientDocument: true
        },
        {
          label: 'Portal notice',
          localPath: 'notice.html',
          originalUrl: 'https://example.com/notice',
          mimeType: 'text/html',
          sha256: 'def456',
          clientDocument: false
        }
      ])
    );

    upsertCompany({
      id: `${PREFIX}primary`,
      legal_name: 'Alpha Engineering Pvt Ltd',
      short_name: 'Alpha Eng',
      firm_role: 'own_primary',
      registrations: [
        { id: 'r1', authorityKey: 'pec', authorityLabel: 'PEC', regNo: 'C4-1', validUntil: dayOffset(60) }
      ]
    });
    upsertCompany({
      id: `${PREFIX}sister`,
      legal_name: 'Beta Tech Pvt Ltd',
      short_name: 'Beta Tech',
      firm_role: 'own_sister',
      registrations: []
    });
    upsertCompany({
      id: `${PREFIX}jv`,
      legal_name: 'Gamma Solar JV',
      short_name: 'Gamma Solar',
      firm_role: 'jv_partner',
      registrations: [
        { id: 'r2', authorityKey: 'pra', authorityLabel: 'PRA', regNo: 'PRA-9', validUntil: dayOffset(-5) }
      ]
    });

    upsertKnowledgeCard({
      company_id: `${PREFIX}primary`,
      card_type: 'project_credential',
      title: 'Verified Campus Solar',
      verified: 1
    });
    upsertKnowledgeCard({
      company_id: `${PREFIX}primary`,
      card_type: 'project_credential',
      title: 'Unverified Draft Card',
      verified: 0
    });
  });

  afterEach(() => {
    db.prepare('DELETE FROM proposal_drafts WHERE tender_id = ?').run(TENDER);
    db.prepare('DELETE FROM tender_bid_teams WHERE tender_id = ?').run(TENDER);
    db.prepare('DELETE FROM tenders WHERE id = ?').run(TENDER);
    db.prepare('DELETE FROM knowledge_cards WHERE company_id LIKE ?').run(`${PREFIX}%`);
    db.prepare('DELETE FROM companies WHERE id LIKE ?').run(`${PREFIX}%`);
  });

  it('returns bidTeam, companies and preflight on GET /api/proposals/:tenderId', async () => {
    const res = await request(app).get(`/api/proposals/${TENDER}`);
    expect(res.status).toBe(200);
    expect(res.body.bidTeam).toEqual([]);
    expect(res.body.companies.some((c: { id: string }) => c.id === `${PREFIX}primary`)).toBe(true);
    expect(res.body.preflight.hasPrimaryCompany).toBe(true);
    expect(res.body.preflight.ready).toBe(false);
    expect(res.body.preflight.indexedDocsCount).toBe(1);
    expect(
      res.body.preflight.checks.find((c: { key: string; status: string }) => c.key === 'lead_bidder')?.status
    ).toBe('warn');

    const missing = await request(app).get('/api/proposals/does-not-exist');
    expect(missing.status).toBe(404);
  });

  it('rejects selecting a jv_partner as solo Lead Bidder and unknown company IDs', async () => {
    const jvLead = await request(app)
      .put(`/api/proposals/${TENDER}/bid-team`)
      .send({ leadCompanyId: `${PREFIX}jv`, jvPartnerIds: [] });
    expect(jvLead.status).toBe(400);
    expect(jvLead.body.message).toContain('A JV partner cannot be selected as the solo Lead Bidder');

    const badLead = await request(app)
      .put(`/api/proposals/${TENDER}/bid-team`)
      .send({ leadCompanyId: 'missing-comp', jvPartnerIds: [] });
    expect(badLead.status).toBe(400);

    const badJv = await request(app)
      .put(`/api/proposals/${TENDER}/bid-team`)
      .send({ leadCompanyId: `${PREFIX}primary`, jvPartnerIds: ['missing-jv'] });
    expect(badJv.status).toBe(400);
  });

  it('saves valid lead + deduplicated JV team, excludes lead from JV list, marks drafts stale and updates preflight', async () => {
    createProposalDraft({
      tender_id: TENDER,
      pack_type: 'pack3_technical',
      title: 'Technical Draft',
      version: 1,
      content_markdown: '# Draft'
    });

    const res = await request(app)
      .put(`/api/proposals/${TENDER}/bid-team`)
      .send({
        leadCompanyId: `${PREFIX}primary`,
        jvPartnerIds: [`${PREFIX}primary`, `${PREFIX}jv`, `${PREFIX}jv`, `${PREFIX}sister`]
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.bidTeam.map((m: { company_id: string; role: string }) => [m.company_id, m.role])).toEqual([
      [`${PREFIX}primary`, 'lead'],
      [`${PREFIX}sister`, 'jv_partner'],
      [`${PREFIX}jv`, 'jv_partner']
    ]);

    expect(res.body.preflight.leadCompany.id).toBe(`${PREFIX}primary`);
    expect(res.body.preflight.verifiedCardsCount).toBe(1);
    expect(res.body.preflight.indexedDocsCount).toBe(1);
    expect(res.body.preflight.expiredRegistrations).toEqual([
      expect.objectContaining({ companyShortName: 'Gamma Solar', authorityLabel: 'PRA' })
    ]);
    expect(res.body.preflight.ready).toBe(false);
    expect(listProposalDrafts(TENDER)[0].is_stale).toBe(1);

    // Clearing lead keeps JV partners and warns
    const cleared = await request(app)
      .put(`/api/proposals/${TENDER}/bid-team`)
      .send({ leadCompanyId: null, jvPartnerIds: [`${PREFIX}jv`] });
    expect(cleared.status).toBe(200);
    expect(cleared.body.preflight.leadCompany).toBeNull();
    expect(cleared.body.preflight.checks.find((c: { key: string }) => c.key === 'lead_bidder').status).toBe('warn');
  });

  it('never picks a jv_partner as lead in resolveTeamContext or auto-assigns a non-primary in prepareBidWorkspace', async () => {
    setTenderBidTeam(TENDER, [{ company_id: `${PREFIX}jv`, role: 'jv_partner' }]);
    const ctx = resolveTeamContext(TENDER);
    expect(ctx.lead).toBeNull();
    expect(ctx.jvPartners).toHaveLength(1);

    // Remove primary company so only sister + jv exist (G-13)
    db.prepare('DELETE FROM tender_bid_teams WHERE tender_id = ?').run(TENDER);
    db.prepare('DELETE FROM companies WHERE id = ?').run(`${PREFIX}primary`);
    const prep = await prepareBidWorkspace(TENDER);
    expect(prep).not.toBeNull();
    expect(prep!.steps.leadAssigned).toBe(false);
  });
});
