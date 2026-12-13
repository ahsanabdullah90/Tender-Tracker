import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { createApp } from '../../server.js';
import { configureCrawlerPorts, resetCrawlerPorts } from '../../src/server/scrapers/crawlerDeps.js';
import { scanState } from '../../src/server/scrapers/scanState.js';
import {
  configureSchedulerPorts,
  resetSchedulerPorts,
  stopStartupScheduler
} from '../../src/server/runtime/scheduler.js';
import { createRuntimeContext } from '../../src/server/runtime/context.js';
import { defaultNetworkMonitor, resetNetworkMonitorForTests } from '../../src/server/services/networkMonitor.js';
import {
  db,
  initDatabase,
  getAllTenders,
  getTenderById,
  getAllDomainTracks,
  setAppSetting,
  DOSSIERS_DIR
} from '../../src/server/db/index.js';
import { LOGS_DIR } from '../../src/server/domain/paths.js';
import { REMOVAL_LOG_FILE } from '../../src/server/domain/tenderRemoval.js';
import { setTextAiFetchForTests } from '../../src/server/services/textAiState.js';

describe('Server API Routes', () => {
  const app = createApp();

  beforeEach(() => {
    initDatabase();
    scanState.reset();
    resetCrawlerPorts();
    resetSchedulerPorts();
    resetNetworkMonitorForTests();
    db.prepare('DELETE FROM document_ingest_jobs').run();
    db.prepare('DELETE FROM corrigendum_logs').run();
    db.prepare('DELETE FROM pipeline_audit_logs').run();
    db.prepare('DELETE FROM tenders').run();
  });

  const insertTestTender = (id: string, overrides: Record<string, any> = {}) => {
    db.prepare(
      `
      INSERT INTO tenders (
        id, canonical_id, portal_id, portal_name, reference_no, title, organization,
        description, estimated_value, location, publish_date, closing_date,
        direct_url, secondary_sources, domain_tracks, matched_keywords,
        match_score, pipeline_status, is_bookmarked, status_notes, result_expected_date,
        cached_dossiers, has_corrigendum, viewed
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?
      )
    `
    ).run(
      id,
      overrides.canonical_id || id,
      overrides.portal_id || 'epads',
      overrides.portal_name || 'Federal PPRA',
      overrides.reference_no || 'REF-API-101',
      overrides.title || 'Enterprise High Availability Cloud Setup',
      overrides.organization || 'Ministry of IT',
      overrides.description || 'Cloud migration and managed services',
      overrides.estimated_value || 'PKR 25,000,000',
      overrides.location || 'Islamabad',
      overrides.publish_date || '2026-05-01',
      overrides.closing_date !== undefined ? overrides.closing_date : '2026-06-30T14:00:00+05:00',
      overrides.direct_url || 'https://example.com/api-tender',
      JSON.stringify(overrides.secondary_sources || []),
      JSON.stringify(overrides.domain_tracks || ['Construction & Civil Works']),
      JSON.stringify(overrides.matched_keywords || ['construction']),
      overrides.match_score || 90,
      overrides.pipeline_status || 'New Opportunity',
      overrides.is_bookmarked || 0,
      overrides.status_notes || '',
      overrides.result_expected_date || null,
      JSON.stringify(overrides.cached_dossiers || []),
      overrides.has_corrigendum || 0,
      overrides.viewed !== undefined ? overrides.viewed : 0
    );
  };

  describe('GET /api/tenders', () => {
    it('returns empty array when database has no tenders', async () => {
      const res = await request(app).get('/api/tenders');
      expect(res.status).toBe(200);
      expect(res.body).toEqual([]);
    });

    it('returns list of tenders with parsed JSON arrays', async () => {
      insertTestTender('t-api-1');
      const res = await request(app).get('/api/tenders');

      expect(res.status).toBe(200);
      expect(res.body.length).toBe(1);
      expect(res.body[0].id).toBe('t-api-1');
      expect(res.body[0].domain_tracks).toEqual(['Construction & Civil Works']);
      expect(res.body[0].matched_keywords).toEqual(['construction']);
    });

    it('filters by status, bookmarkedOnly, unreadOnly, and search query params', async () => {
      insertTestTender('t-1', { pipeline_status: 'New Opportunity', is_bookmarked: 1, viewed: 0 });
      insertTestTender('t-2', { pipeline_status: 'Preparing Bid', is_bookmarked: 0, viewed: 1 });

      const statusRes = await request(app).get('/api/tenders?status=Preparing Bid');
      expect(statusRes.body.length).toBe(1);
      expect(statusRes.body[0].id).toBe('t-2');

      const bookmarkRes = await request(app).get('/api/tenders?bookmarkedOnly=true');
      expect(bookmarkRes.body.length).toBe(1);
      expect(bookmarkRes.body[0].id).toBe('t-1');

      const unreadRes = await request(app).get('/api/tenders?unreadOnly=true');
      expect(unreadRes.body.length).toBe(1);
      expect(unreadRes.body[0].id).toBe('t-1');

      const searchRes = await request(app).get('/api/tenders?search=Cloud Setup');
      expect(searchRes.body.length).toBe(2);
    });
  });

  describe('GET /api/tenders/:id', () => {
    it('returns 200 and tender object when tender exists', async () => {
      insertTestTender('t-found');
      const res = await request(app).get('/api/tenders/t-found');

      expect(res.status).toBe(200);
      expect(res.body.id).toBe('t-found');
      expect(res.body.title).toContain('Enterprise High Availability');
    });

    it('returns 404 when tender is not found', async () => {
      const res = await request(app).get('/api/tenders/non-existent-id');
      expect(res.status).toBe(404);
      expect(res.body.error).toBe('Tender not found');
    });
  });

  describe('PATCH /api/tenders/:id/status (Bug B8)', () => {
    it('returns 400 when status is missing from request body', async () => {
      insertTestTender('t-val');
      const res = await request(app).patch('/api/tenders/t-val/status').send({});

      expect(res.status).toBe(400);
      expect(res.body.error).toBe('Status is required');
    });

    it('returns 400 when status is not in allowed TENDER_STATUSES', async () => {
      insertTestTender('t-val');
      const res = await request(app).patch('/api/tenders/t-val/status').send({ status: 'InvalidPipelineStatus' });

      expect(res.status).toBe(400);
      expect(res.body.error).toContain('Invalid status: "InvalidPipelineStatus"');
      expect(res.body.error).toContain('New Opportunity');
      expect(res.body.error).toContain('Preparing Bid');
    });

    it('returns 404 when updating status of non-existent tender', async () => {
      const res = await request(app).patch('/api/tenders/non-existent/status').send({ status: 'Preparing Bid' });

      expect(res.status).toBe(404);
      expect(res.body.error).toBe('Tender not found');
    });

    it('updates status and records audit log for valid status transition', async () => {
      insertTestTender('t-val', { pipeline_status: 'New Opportunity' });

      const res = await request(app)
        .patch('/api/tenders/t-val/status')
        .send({ status: 'Preparing Bid', notes: 'Shortlisted for technical response' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.status).toBe('Preparing Bid');

      const updated = getTenderById('t-val');
      expect(updated?.pipeline_status).toBe('Preparing Bid');
      expect(updated?.status_notes).toBe('Shortlisted for technical response');
    });

    it('accepts the Lost outcome and includes it in pipeline CSV exports (3.1)', async () => {
      insertTestTender('t-lost', { pipeline_status: 'Submitted', title: 'Lost Bid Export' });

      const res = await request(app).patch('/api/tenders/t-lost/status').send({ status: 'Lost' });
      expect(res.status).toBe(200);
      expect(getTenderById('t-lost')?.pipeline_status).toBe('Lost');

      const csv = await request(app).get('/api/export/csv?scope=pipeline');
      expect(csv.status).toBe(200);
      expect(csv.text).toContain('Lost Bid Export');
      expect(csv.text).toContain('Lost');
    });

    it('rejects moving Submitted, Won, or Lost bids to Passed with 400 BAD_REQUEST', async () => {
      for (const [id, status] of [
        ['t-no-pass-sub', 'Submitted'],
        ['t-no-pass-won', 'Won'],
        ['t-no-pass-lost', 'Lost']
      ] as const) {
        insertTestTender(id, { pipeline_status: status });
        const res = await request(app).patch(`/api/tenders/${id}/status`).send({ status: 'Passed' });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('BAD_REQUEST');
        expect(res.body.error).toContain(`Cannot move a ${status} bid to Passed`);
        expect(getTenderById(id)?.pipeline_status).toBe(status);
      }
    });
  });

  describe('PATCH /api/tenders/:id/notes', () => {
    it('updates notes via PATCH; the old POST alias is gone', async () => {
      insertTestTender('t-notes');

      const resPatch = await request(app)
        .patch('/api/tenders/t-notes/notes')
        .send({ notes: 'Meeting scheduled with partner' });
      expect(resPatch.status).toBe(200);
      expect(resPatch.body.notes).toBe('Meeting scheduled with partner');
      expect(getTenderById('t-notes')?.status_notes).toBe('Meeting scheduled with partner');

      const resPost = await request(app).post('/api/tenders/t-notes/notes').send({ notes: 'Partner agreed to terms' });
      expect(resPost.status).toBe(404);
    });

    it('returns 404 when updating notes on non-existent tender', async () => {
      const res = await request(app).patch('/api/tenders/non-existent/notes').send({ notes: 'Some note' });
      expect(res.status).toBe(404);
      expect(res.body.error).toBe('Tender not found');
    });
  });

  describe('PATCH /api/tenders/:id/result-date', () => {
    it('updates expected result date', async () => {
      insertTestTender('t-res');

      const res = await request(app).patch('/api/tenders/t-res/result-date').send({ date: '2026-08-15' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.result_expected_date).toBe('2026-08-15');

      expect(getTenderById('t-res')?.result_expected_date).toBe('2026-08-15');
    });

    it('returns 404 for missing tender', async () => {
      const res = await request(app).patch('/api/tenders/missing/result-date').send({ date: '2026-08-15' });
      expect(res.status).toBe(404);
    });

    it('returns 400 for invalid date', async () => {
      insertTestTender('t-res-inv');
      const res = await request(app).patch('/api/tenders/t-res-inv/result-date').send({ date: 'invalid-date-string' });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('Invalid date');
    });
  });

  describe('PATCH /api/tenders/:id/bookmark', () => {
    it('toggles bookmark state', async () => {
      insertTestTender('t-bkmk', { is_bookmarked: 0 });

      const res1 = await request(app).patch('/api/tenders/t-bkmk/bookmark');
      expect(res1.status).toBe(200);
      expect(res1.body.is_bookmarked).toBe(1);

      const res2 = await request(app).patch('/api/tenders/t-bkmk/bookmark');
      expect(res2.status).toBe(200);
      expect(res2.body.is_bookmarked).toBe(0);
    });

    it('returns 404 for a missing tender, like every other tender route', async () => {
      const res = await request(app).patch('/api/tenders/missing/bookmark');
      expect(res.status).toBe(404);
      expect(res.body.error).toBe('Tender not found');
    });
  });

  describe('PATCH & POST /api/tenders/:id/viewed', () => {
    it('marks tender as viewed', async () => {
      insertTestTender('t-view', { viewed: 0 });

      const res = await request(app).patch('/api/tenders/t-view/viewed').send({ viewed: true });
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.viewed).toBe(1);

      expect(getTenderById('t-view')?.viewed).toBe(1);
    });

    it('returns 404 when marking missing tender as viewed', async () => {
      const res = await request(app).patch('/api/tenders/missing/viewed').send({ viewed: true });
      expect(res.status).toBe(404);
      expect(res.body.error).toBe('Tender not found');
    });
  });

  describe('GET /api/kpis', () => {
    it('returns dashboard KPI statistics', async () => {
      insertTestTender('t-k1', { pipeline_status: 'New Opportunity' });
      insertTestTender('t-k2', { pipeline_status: 'Preparing Bid' });

      const res = await request(app).get('/api/kpis');
      expect(res.status).toBe(200);
      expect(res.body.totalTracked).toBe(2);
      expect(res.body.inPipeline).toBe(1);
      expect(typeof res.body.onlinePortals).toBe('number');
    });
  });

  describe('Corrigenda API (/api/corrigenda)', () => {
    it('retrieves unacknowledged corrigenda and allows acknowledging them', async () => {
      insertTestTender('t-corr');
      db.prepare(
        `
        INSERT INTO corrigendum_logs (id, tender_id, change_type, previous_value, new_value, is_acknowledged)
        VALUES ('corr-api-1', 't-corr', 'deadline_extension', '2026-06-01', '2026-06-15', 0)
      `
      ).run();

      const getRes = await request(app).get('/api/corrigenda');
      expect(getRes.status).toBe(200);
      expect(getRes.body.length).toBe(1);
      expect(getRes.body[0].id).toBe('corr-api-1');

      const ackRes = await request(app).post('/api/corrigenda/corr-api-1/acknowledge');
      expect(ackRes.status).toBe(200);
      expect(ackRes.body.success).toBe(true);

      const getResAfter = await request(app).get('/api/corrigenda');
      expect(getResAfter.body.length).toBe(0);
    });
  });

  describe('Tracks API (/api/tracks)', () => {
    it('lists, creates, and deletes domain tracks', async () => {
      const listRes = await request(app).get('/api/tracks');
      expect(listRes.status).toBe(200);
      expect(Array.isArray(listRes.body)).toBe(true);

      const createRes = await request(app)
        .post('/api/tracks')
        .send({
          name: 'Cybersecurity Ops',
          positive_keywords: ['penetration testing', 'soc'],
          negative_keywords: ['cctv'],
          is_active: 1
        });

      expect(createRes.status).toBe(200);
      expect(createRes.body.success).toBe(true);
      expect(createRes.body.id).toBeDefined();

      const createdId = createRes.body.id;
      const allTracks = getAllDomainTracks();
      expect(allTracks.some(t => t.id === createdId)).toBe(true);

      const deleteRes = await request(app).delete(`/api/tracks/${createdId}`);
      expect(deleteRes.status).toBe(200);
      expect(deleteRes.body.success).toBe(true);
    });

    it('returns 400 when creating track with empty name', async () => {
      const res = await request(app).post('/api/tracks').send({ name: '' });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('Track name is required');
    });

    it('returns 409 on duplicate domain names when adding or renaming instead of overwriting or crashing', async () => {
      const a = await request(app)
        .post('/api/tracks')
        .send({ name: 'Clean Water', positive_keywords: ['filtration'], negative_keywords: [] });
      const b = await request(app)
        .post('/api/tracks')
        .send({ name: 'Grid Storage', positive_keywords: ['battery'], negative_keywords: [] });

      const dupAdd = await request(app)
        .post('/api/tracks')
        .send({ name: 'clean water', positive_keywords: ['overwrite'], negative_keywords: [] });
      expect(dupAdd.status).toBe(409);

      const dupRename = await request(app)
        .post('/api/tracks')
        .send({ id: b.body.id, name: 'Clean Water', positive_keywords: ['battery'], negative_keywords: [] });
      expect(dupRename.status).toBe(409);

      const existing = getAllDomainTracks().find(t => t.id === a.body.id);
      expect(existing?.positive_keywords).toEqual(['filtration']);
      await request(app).delete(`/api/tracks/${a.body.id}`);
      await request(app).delete(`/api/tracks/${b.body.id}`);
    });
  });

  describe('Portals API (/api/portals)', () => {
    it('returns list of portals and handles credentials saving', async () => {
      const listRes = await request(app).get('/api/portals');
      expect(listRes.status).toBe(200);
      expect(listRes.body.length).toBeGreaterThan(0);

      const credRes = await request(app).post('/api/portals/epms_ppra/credentials').send({
        username: 'portal_officer',
        password: 'pass123Password!',
        loginUrl: 'https://epms.ppra.gov.pk/custom'
      });

      expect(credRes.status).toBe(200);
      expect(credRes.body.success).toBe(true);

      const getCredRes = await request(app).get('/api/portals/epms_ppra/credentials');
      expect(getCredRes.status).toBe(200);
      expect(getCredRes.body.username).toBe('portal_officer');
      expect(getCredRes.body.hasPassword).toBe(true);
      expect(getCredRes.body.loginUrl).toBe('https://epms.ppra.gov.pk/custom');
    });

    it('returns 404 for unknown portal credentials and rejects unsafe loginUrl (SEC-5)', async () => {
      const res = await request(app).get('/api/portals/unknown_portal/credentials');
      expect(res.status).toBe(404);

      const ssrfCredRes = await request(app)
        .post('/api/portals/epms_ppra/credentials')
        .send({ username: 'u', password: 'p', loginUrl: 'http://169.254.169.254/latest/meta-data/' });
      expect(ssrfCredRes.status).toBe(400);
      expect(ssrfCredRes.body.success).toBe(false);
    });

    it('supports HITL launch and verification routes', async () => {
      const launchRes = await request(app).post('/api/portals/epms_ppra/hitl-launch');
      expect(launchRes.status).toBe(200);
      expect(launchRes.body.success).toBe(true);

      const verifyRes = await request(app).post('/api/portals/epms_ppra/hitl-verify');
      expect(verifyRes.status).toBe(200);
      expect(verifyRes.body.success).toBe(true);
    });

    it('creates a new portal and validates required inputs', async () => {
      // Missing name
      const badRes1 = await request(app).post('/api/portals').send({ tenders_url: 'https://foo.bar' });
      expect(badRes1.status).toBe(400);

      // Missing url
      const badRes2 = await request(app).post('/api/portals').send({ portal_name: 'Test Portal' });
      expect(badRes2.status).toBe(400);

      // Unsafe / non-HTTP / private SSRF URLs (SEC-5)
      const unsafePortal1 = await request(app).post('/api/portals').send({
        portal_name: 'Unsafe SSRF Portal',
        tenders_url: 'http://169.254.169.254/latest/meta-data/'
      });
      expect(unsafePortal1.status).toBe(400);

      const unsafePortal2 = await request(app).post('/api/portals').send({
        portal_name: 'Unsafe File Portal',
        tenders_url: 'file:///etc/passwd'
      });
      expect(unsafePortal2.status).toBe(400);

      // Success
      const createRes = await request(app).post('/api/portals').send({
        portal_name: 'Custom WAPDA Unit',
        tenders_url: 'https://wapda.custom.gov.pk/tenders',
        category: 'Federal',
        access_mode: 'public'
      });

      expect(createRes.status).toBe(201);
      expect(createRes.body.success).toBe(true);
      expect(createRes.body.portal.portal_name).toBe('Custom WAPDA Unit');
      expect(createRes.body.portal.portal_id).toBeDefined();

      // Verify portal is present in portal list
      const listRes = await request(app).get('/api/portals');
      const found = listRes.body.find((p: any) => p.portal_id === createRes.body.portal.portal_id);
      expect(found).toBeDefined();
    });

    it('deletes an existing portal and returns 404 for unknown portal', async () => {
      const createRes = await request(app).post('/api/portals').send({
        portal_name: 'Portal To Delete API',
        tenders_url: 'https://delete-me.gov.pk/tenders'
      });
      const portalId = createRes.body.portal.portal_id;

      const deleteRes = await request(app).delete(`/api/portals/${portalId}`);
      expect(deleteRes.status).toBe(200);
      expect(deleteRes.body.success).toBe(true);

      // 404 on subsequent delete
      const deleteAgainRes = await request(app).delete(`/api/portals/${portalId}`);
      expect(deleteAgainRes.status).toBe(404);
    });

    it('marks built-in vs user-added portals with is_builtin and syncs GET /api/scan/status totalPortals on create/delete', async () => {
      const beforeStatus = await request(app).get('/api/scan/status');
      const baseTotal = beforeStatus.body.totalPortals;

      const createRes = await request(app).post('/api/portals').send({
        portal_name: 'Custom Lifecycle Portal',
        tenders_url: 'https://custom-lifecycle.gov.pk/tenders',
        category: 'Federal/Regional'
      });
      expect(createRes.status).toBe(201);
      expect(createRes.body.portal.is_builtin).toBe(false);
      const customPortalId = createRes.body.portal.portal_id;

      try {
        const listRes = await request(app).get('/api/portals');
        const builtin = listRes.body.find((p: any) => p.portal_id === 'epms_ppra');
        const custom = listRes.body.find((p: any) => p.portal_id === customPortalId);
        expect(builtin?.is_builtin).toBe(true);
        expect(custom?.is_builtin).toBe(false);

        const afterCreateStatus = await request(app).get('/api/scan/status');
        expect(afterCreateStatus.body.totalPortals).toBe(baseTotal + 1);
      } finally {
        const delRes = await request(app).delete(`/api/portals/${customPortalId}`);
        expect(delRes.status).toBe(200);
      }

      const afterDeleteStatus = await request(app).get('/api/scan/status');
      expect(afterDeleteStatus.body.totalPortals).toBe(baseTotal);
    });

    it('PUT /api/portals/:portalId returns 404 for unknown ID and propagates portal_name rename to tenders and portal-summary without split rows', async () => {
      const notFoundRes = await request(app)
        .put('/api/portals/non_existent_portal_xyz')
        .send({ portal_name: 'Ghost Portal' });
      expect(notFoundRes.status).toBe(404);

      const futureClosing = new Date(Date.now() + 7 * 86400000).toISOString();
      insertTestTender('t-rename-1', {
        portal_id: 'sppra',
        portal_name: 'Sindh SPPRA (Legacy Label A)',
        closing_date: futureClosing,
        pipeline_status: 'New Opportunity',
        viewed: 0
      });
      insertTestTender('t-rename-2', {
        portal_id: 'sppra',
        portal_name: 'Sindh SPPRA (Legacy Label B)',
        closing_date: futureClosing,
        pipeline_status: 'New Opportunity',
        viewed: 1
      });

      const putRes = await request(app).put('/api/portals/sppra').send({
        portal_name: 'Sindh SPPRA Unified',
        category: 'Regulatory',
        login_url: 'https://ppms.pprasindh.gov.pk/login'
      });
      expect(putRes.status).toBe(200);
      expect(putRes.body.success).toBe(true);
      expect(putRes.body.portal.portal_name).toBe('Sindh SPPRA Unified');
      expect(putRes.body.portal.login_url).toBe('https://ppms.pprasindh.gov.pk/login');

      // Both tender rows updated in DB
      expect(getTenderById('t-rename-1')?.portal_name).toBe('Sindh SPPRA Unified');
      expect(getTenderById('t-rename-2')?.portal_name).toBe('Sindh SPPRA Unified');

      // Portal summary returns exactly one aggregated row for sppra
      const summaryRes = await request(app).get('/api/tenders/portal-summary');
      expect(summaryRes.status).toBe(200);
      const sppraRows = summaryRes.body.filter((r: any) => r.portal_id === 'sppra');
      expect(sppraRows).toHaveLength(1);
      expect(sppraRows[0]).toEqual({
        portal_id: 'sppra',
        portal_name: 'Sindh SPPRA Unified',
        total_count: 2,
        unread_count: 1
      });

      // Reset back to canonical default
      const resetRes = await request(app).post('/api/portals/sppra/reset-default');
      expect(resetRes.status).toBe(200);
      expect(resetRes.body.status).toBe('online');
      expect(getTenderById('t-rename-1')?.portal_name).toBe(resetRes.body.portal_name);
    });

    it('DELETE /api/portals/:portalId cancels pending document_ingest_jobs, removes unreviewed New Opportunity tenders when removeUnreviewedTenders=true, preserves bookmarked and pipeline tenders, and syncs scanState.totalPortals', async () => {
      const createRes = await request(app).post('/api/portals').send({
        portal_name: 'Portal With Tenders & Jobs',
        tenders_url: 'https://cleanup-test.gov.pk/tenders'
      });
      expect(createRes.status).toBe(201);
      const portalId = createRes.body.portal.portal_id;

      // 1. Unreviewed New Opportunity tender (should be removed)
      insertTestTender('t-del-unreviewed', {
        portal_id: portalId,
        portal_name: 'Portal With Tenders & Jobs',
        pipeline_status: 'New Opportunity',
        is_bookmarked: 0
      });
      // 2. Bookmarked New Opportunity tender (must be preserved)
      insertTestTender('t-del-bookmarked', {
        portal_id: portalId,
        portal_name: 'Portal With Tenders & Jobs',
        pipeline_status: 'New Opportunity',
        is_bookmarked: 1
      });
      // 3. Pipeline tender (must be preserved)
      insertTestTender('t-del-pipeline', {
        portal_id: portalId,
        portal_name: 'Portal With Tenders & Jobs',
        pipeline_status: 'Preparing Bid',
        is_bookmarked: 0
      });

      // Enqueue pending & processing jobs across the tenders
      db.prepare(
        `
        INSERT INTO document_ingest_jobs (id, tender_id, url, status, lease_until)
        VALUES
          ('job-del-1', 't-del-unreviewed', 'https://cleanup-test.gov.pk/doc1.pdf', 'pending', NULL),
          ('job-del-2', 't-del-bookmarked', 'https://cleanup-test.gov.pk/doc2.pdf', 'pending', NULL),
          ('job-del-3', 't-del-pipeline', 'https://cleanup-test.gov.pk/doc3.pdf', 'processing', datetime('now', '+10 minutes'))
      `
      ).run();

      const beforeDeleteTotal = (await request(app).get('/api/scan/status')).body.totalPortals;

      const delRes = await request(app).delete(`/api/portals/${portalId}`).send({ removeUnreviewedTenders: true });

      expect(delRes.status).toBe(200);
      expect(delRes.body).toMatchObject({
        success: true,
        portal_id: portalId,
        cancelledJobs: 3,
        removedTenders: 1
      });

      // Unreviewed tender removed, bookmarked & pipeline tenders preserved
      expect(getTenderById('t-del-unreviewed')).toBeNull();
      expect(getTenderById('t-del-bookmarked')).not.toBeNull();
      expect(getTenderById('t-del-pipeline')).not.toBeNull();

      // Remaining jobs on preserved tenders are marked failed with 'Portal deleted by operator'
      const remainingJobs = db
        .prepare(
          "SELECT id, status, last_error, lease_until FROM document_ingest_jobs WHERE id IN ('job-del-2', 'job-del-3') ORDER BY id ASC"
        )
        .all() as any[];
      expect(remainingJobs).toEqual([
        {
          id: 'job-del-2',
          status: 'failed',
          last_error: 'Portal deleted by operator',
          lease_until: null
        },
        {
          id: 'job-del-3',
          status: 'failed',
          last_error: 'Portal deleted by operator',
          lease_until: null
        }
      ]);
      expect(getTenderById('t-del-bookmarked')?.doc_fetch_status).toBe('failed');
      expect(getTenderById('t-del-pipeline')?.doc_fetch_status).toBe('failed');

      const afterDeleteTotal = (await request(app).get('/api/scan/status')).body.totalPortals;
      expect(afterDeleteTotal).toBe(beforeDeleteTotal - 1);
    });
  });

  describe('Scan Control API (/api/scan)', () => {
    it('returns current scan status', async () => {
      const res = await request(app).get('/api/scan/status');
      expect(res.status).toBe(200);
      expect(typeof res.body.isScanning).toBe('boolean');
      expect(typeof res.body.progressPercent).toBe('number');
    });

    it('triggers crawler scan via start endpoint', async () => {
      const startSpy = vi.fn().mockResolvedValue({ ...scanState.getSnapshot(), isScanning: true });
      const isolatedApp = createApp(createRuntimeContext({ startCrawlerScan: startSpy }));
      const res = await request(isolatedApp).post('/api/scan/start');
      expect(res.status).toBe(200);
      expect(typeof res.body.isScanning).toBe('boolean');
      expect(res.body.isScanning).toBe(true);
      expect(startSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('Dossiers & Storage API', () => {
    it('returns storage stats', async () => {
      const res = await request(app).get('/api/storage');
      expect(res.status).toBe(200);
      expect(typeof res.body.total_bytes).toBe('number');
      expect(typeof res.body.passed_bytes).toBe('number');
    });

    it('prunes dossiers for passed tenders', async () => {
      const res = await request(app).post('/api/dossiers/prune-passed');
      expect(res.status).toBe(200);
      expect(typeof res.body.freed_bytes).toBe('number');
      expect(typeof res.body.tenders).toBe('number');
    });

    it('serves cached dossier files when present and returns 404 when absent', async () => {
      const tenderId = 'tender-api-doc-1';
      const filename = 'bidding_doc.pdf';
      const tenderDir = path.resolve(DOSSIERS_DIR, tenderId);
      fs.mkdirSync(tenderDir, { recursive: true });
      fs.writeFileSync(path.resolve(tenderDir, filename), '%PDF-1.4 API Test Document');

      const foundRes = await request(app).get(`/api/dossiers/${tenderId}/${filename}`);
      expect(foundRes.status).toBe(200);
      expect(foundRes.headers['content-type']).toContain('application/pdf');

      const notFoundRes = await request(app).get(`/api/dossiers/${tenderId}/missing.pdf`);
      expect(notFoundRes.status).toBe(404);
      expect(notFoundRes.text).toBe('Dossier file not found on disk');
    });

    it('SEC-9: serves dossiers with nosniff and downloads script-capable types instead of rendering them', async () => {
      const tenderId = 'tender-api-doc-sec9';
      const tenderDir = path.resolve(DOSSIERS_DIR, tenderId);
      fs.mkdirSync(tenderDir, { recursive: true });
      fs.writeFileSync(path.resolve(tenderDir, 'notice.pdf'), '%PDF-1.4 inline');
      fs.writeFileSync(path.resolve(tenderDir, 'page.html'), '<script>alert(1)</script>');
      fs.writeFileSync(path.resolve(tenderDir, 'logo.svg'), '<svg onload="alert(1)"></svg>');

      const pdf = await request(app).get(`/api/dossiers/${tenderId}/notice.pdf`);
      expect(pdf.headers['x-content-type-options']).toBe('nosniff');
      expect(pdf.headers['content-disposition']).toBeUndefined();

      for (const name of ['page.html', 'logo.svg']) {
        const res = await request(app).get(`/api/dossiers/${tenderId}/${name}`);
        expect(res.status).toBe(200);
        expect(res.headers['x-content-type-options']).toBe('nosniff');
        expect(res.headers['content-disposition']).toMatch(/^attachment/);
      }
    });
  });

  describe('Backups API (/api/backups)', () => {
    it('lists backups and creates manual backup', async () => {
      const createRes = await request(app).post('/api/backups');
      expect(createRes.status).toBe(200);
      expect(createRes.body.name).toContain('tender_tracker_');
      expect(createRes.body.name).toContain('_manual_bundle.zip');

      const listRes = await request(app).get('/api/backups');
      expect(listRes.status).toBe(200);
      expect(listRes.body.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe('Export CSV API (/api/export/csv)', () => {
    it('exports tenders to CSV with UTF-8 BOM and correct headers', async () => {
      insertTestTender('t-exp-1', { title: 'Solar Power System', pipeline_status: 'New Opportunity' });
      insertTestTender('t-exp-2', { title: 'Construction of School', pipeline_status: 'Preparing Bid' });

      const allRes = await request(app).get('/api/export/csv');
      expect(allRes.status).toBe(200);
      expect(allRes.headers['content-type']).toContain('text/csv');
      expect(allRes.text.startsWith('\uFEFF')).toBe(true);
      expect(allRes.text).toContain('Reference No,Title,Organization');
      expect(allRes.text).toContain('Solar Power System');
      expect(allRes.text).toContain('Construction of School');

      // Test scope filters
      const inboxRes = await request(app).get('/api/export/csv?scope=inbox');
      expect(inboxRes.text).toContain('Solar Power System');
      expect(inboxRes.text).not.toContain('Construction of School');

      const pipelineRes = await request(app).get('/api/export/csv?scope=pipeline');
      expect(pipelineRes.text).toContain('Construction of School');
      expect(pipelineRes.text).not.toContain('Solar Power System');
    });
  });

  describe('Clear Tenders API (/api/tenders/clear)', () => {
    it('clears unreviewed only when unreviewedOnly is true', async () => {
      insertTestTender('t-unreviewed', { pipeline_status: 'New Opportunity' });
      insertTestTender('t-active', { pipeline_status: 'Preparing Bid' });

      const res = await request(app).post('/api/tenders/clear').send({ unreviewedOnly: true });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.message).toContain('Unreviewed opportunities cleared');

      expect(getTenderById('t-unreviewed')).toBeNull();
      expect(getTenderById('t-active')).not.toBeNull();
    });

    it('clears all tenders when unreviewedOnly is false', async () => {
      insertTestTender('t-1', { pipeline_status: 'New Opportunity' });
      insertTestTender('t-2', { pipeline_status: 'Preparing Bid' });

      const res = await request(app).post('/api/tenders/clear').send({ unreviewedOnly: false });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.message).toContain('All tenders wiped');

      expect(getAllTenders().length).toBe(0);
    });

    it('rejects path traversal on /api/dossiers/:tenderId/:filename with 400', async () => {
      const res1 = await request(app).get('/api/dossiers/..%2F..%2Fsecret/file.pdf');
      expect(res1.status).toBe(400);

      const res2 = await request(app).get('/api/dossiers/tender-1/..%2Fsecret.pdf');
      expect(res2.status).toBe(400);

      const res3 = await request(app).get('/api/dossiers/%2e%2e/tender_tracker.db');
      expect(res3.status).toBe(400);

      const res4 = await request(app).get('/api/dossiers/%2e/file.pdf');
      expect(res4.status).toBe(400);

      const res5 = await request(app).get('/api/dossiers/tender-1/%2e%2e');
      expect(res5.status).toBe(400);
    });
  });

  describe('AI Configuration, Manual Tenders & Attachments API', () => {
    it('saves, masks, and clears the Google Gemini key via /api/ai/connection and /api/ai/status', async () => {
      const saveRes = await request(app)
        .post('/api/ai/connection')
        .send({ provider: 'gemini', apiKey: 'AIzaSyTestKey1234567890' });
      expect(saveRes.status).toBe(200);
      expect(saveRes.body.connection).toMatchObject({ configured: true, maskedKey: 'AIza••••7890' });

      const statusRes = await request(app).get('/api/ai/status');
      expect(statusRes.status).toBe(200);
      expect(statusRes.body.connections.gemini).toMatchObject({ configured: true, maskedKey: 'AIza••••7890' });

      const clearRes = await request(app).post('/api/ai/connection').send({ provider: 'gemini', apiKey: '' });
      expect(clearRes.status).toBe(200);
      expect(clearRes.body.connection.configured).toBe(false);
    });

    it('creates a manual tender via POST /api/tenders with automatic track matching and attachment', async () => {
      const fakePdfBase64 = Buffer.from('%PDF-1.4 Manual Tender Document').toString('base64');
      const res = await request(app).post('/api/tenders').send({
        title: 'Procurement of Solar Photovoltaic Inverter Systems',
        organization: 'Punjab Energy Department',
        reference_no: 'PED-SOLAR-2026-09',
        closing_date: '2026-12-15',
        estimated_value: 'PKR 32,000,000',
        description: 'Supply and installation of 150kW hybrid solar inverters.',
        fileBase64: fakePdfBase64,
        filename: 'solar_notice.pdf',
        mimeType: 'application/pdf'
      });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.tender.title).toContain('Solar Photovoltaic Inverter');
      expect(res.body.tender.closing_date_formatted).toContain('15 Dec 2026');
      expect(res.body.tender.deadline_source).toBe('manual');
      expect(res.body.tender.deadline_confidence).toBe('high');
      expect(res.body.tender.domain_tracks.length).toBeGreaterThan(0);
      expect(res.body.tender.cached_dossiers.length).toBe(1);
    });

    it('updates tender fields via PATCH /api/tenders/:id', async () => {
      insertTestTender('t-edit-1', { title: 'Initial Title', description: '' });

      const res = await request(app).patch('/api/tenders/t-edit-1').send({
        title: 'Updated Tender Title',
        organization: 'Updated Dept',
        reference_no: 'REF-UPD-99',
        closing_date: '2026-11-30',
        estimated_value: 'PKR 12,500,000',
        description: '• Scope: Updated scope details\n• Eligibility: PEC C4 required'
      });

      expect(res.status).toBe(200);
      expect(res.body.tender.title).toBe('Updated Tender Title');
      expect(res.body.tender.reference_no).toBe('REF-UPD-99');
      expect(res.body.tender.closing_date_formatted).toContain('30 Nov 2026');
      expect(res.body.tender.deadline_source).toBe('manual');
      expect(res.body.tender.deadline_confidence).toBe('high');
      expect(res.body.tender.description).toContain('Updated scope details');
    });

    it('uploads manual attachment to existing tender via POST /api/tenders/:id/attachments', async () => {
      insertTestTender('t-attach-1', { title: 'Tender needing notice image' });

      const fakePngBase64 = Buffer.from('fake-png-image-bytes').toString('base64');
      const res = await request(app).post('/api/tenders/t-attach-1/attachments').send({
        filename: 'notice_scan.png',
        mimeType: 'image/png',
        dataBase64: fakePngBase64,
        label: 'Scanned Newspaper Notice',
        runAi: false
      });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.tender.cached_dossiers.length).toBe(1);
      expect(res.body.tender.cached_dossiers[0].label).toBe('Scanned Newspaper Notice');
      expect(res.body.tender.cached_dossiers[0].clientDocument).toBeUndefined();

      // An unticked "Client's document" upload is marked so it is never copied into the OneDrive 01 folder.
      const own = await request(app)
        .post('/api/tenders/t-attach-1/attachments')
        .send({
          filename: 'our_costing.pdf',
          mimeType: 'application/pdf',
          dataBase64: Buffer.from('%PDF-1.4 costing').toString('base64'),
          runAi: false,
          clientDocument: false
        });
      expect(own.body.tender.cached_dossiers[1].clientDocument).toBe(false);
    });

    it('refreshes tender information via POST /api/tenders/:id/refresh', async () => {
      const restorePorts = configureCrawlerPorts({
        fetchHtml: vi.fn().mockResolvedValue(`
          <html><body>
            <h1>Solar Hospital Power System Tender</h1>
            <p>Detailed Scope: Supply, installation, and commissioning of rooftop solar PV plant.</p>
          </body></html>
        `)
      });

      try {
        insertTestTender('t-refresh-1', {
          title: 'Initial Tender for Refresh',
          direct_url: 'https://example.com/tenders/101',
          description: ''
        });

        const res = await request(app).post('/api/tenders/t-refresh-1/refresh');
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.tender.id).toBe('t-refresh-1');
        expect(res.body.message).toContain('Tender information refreshed');
      } finally {
        restorePorts();
      }
    });

    it('returns helpful 400 when AI analyze or extract-file is called without API key configured', async () => {
      await request(app).post('/api/ai/connection').send({ provider: 'gemini', apiKey: '' });
      insertTestTender('t-ai-no-key', { title: 'Tender for AI check' });

      const analyzeRes = await request(app).post('/api/tenders/t-ai-no-key/analyze');
      expect(analyzeRes.status).toBe(400);
      expect(analyzeRes.body.error).toContain('No AI is connected for tender summaries');

      const extractRes = await request(app)
        .post('/api/ai/extract-file')
        .send({
          dataBase64: Buffer.from('test').toString('base64'),
          mimeType: 'image/png'
        });
      expect(extractRes.status).toBe(400);
      expect(extractRes.body.error).toContain('No AI connection can read scanned files yet');
    });

    it('analyze runs with only a Claude key, since tender summaries default to Claude Haiku (AI-2)', async () => {
      await request(app).post('/api/ai/connection').send({ provider: 'gemini', apiKey: '' });
      setAppSetting('anthropic_api_key', 'sk-ant-summary-only');
      const restorePorts = configureCrawlerPorts({
        fetchHtml: vi.fn().mockResolvedValue('<html><body></body></html>')
      });
      // Never call the real API from a test.
      setTextAiFetchForTests((async () => new Response('offline', { status: 503 })) as unknown as typeof fetch);
      try {
        insertTestTender('t-ai-claude-only', { title: 'Tender for Claude summary', direct_url: '' });
        const res = await request(app).post('/api/tenders/t-ai-claude-only/analyze');
        expect(res.status).toBe(200);
        expect(res.body.message).toBe('Tender summarized with AI.');
      } finally {
        restorePorts();
        setTextAiFetchForTests(null);
        setAppSetting('anthropic_api_key', null);
      }
    });
  });

  describe('Auto-expire responses & expired-tender visibility (Phase 0)', () => {
    it('fetch-documents reports expired:true (not a fake Deleted tender) when the document deadline has passed', async () => {
      const ocrSvc = await import('../../src/server/services/ocrService.js');
      const restorePorts = configureCrawlerPorts({
        fetchFileBuffer: vi.fn().mockResolvedValue(Buffer.from('%PDF-1.4 fake'))
      });
      try {
        vi.spyOn(ocrSvc, 'extractTenderFromImage').mockResolvedValueOnce({
          referenceNo: 'OLD-1',
          organization: '',
          title: '',
          closingDateISO: '2025-10-30T11:00:00+05:00',
          closingDateFormatted: '30 Oct 2025',
          summaryScope: 'Expired notice',
          estimatedValue: null,
          isCorrigendum: false
        });
        insertTestTender('t-expire-docs', {
          reference_no: 'OLD-1',
          closing_date: null,
          direct_url: 'https://example.com/download/old-notice.pdf'
        });

        const res = await request(app).post('/api/tenders/t-expire-docs/fetch-documents');
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ success: true, expired: true, id: 't-expire-docs' });
        expect(res.body.tender).toBeUndefined();
        expect(getTenderById('t-expire-docs')).toBeNull();
      } finally {
        restorePorts();
        vi.restoreAllMocks();
      }
    });

    it('refresh and analyze still return 404 for a tender that never existed', async () => {
      expect((await request(app).post('/api/tenders/no-such-tender/refresh')).status).toBe(404);
      await request(app).post('/api/ai/connection').send({ provider: 'gemini', apiKey: 'test-key' });
      expect((await request(app).post('/api/tenders/no-such-tender/analyze')).status).toBe(404);
      await request(app).post('/api/ai/connection').send({ provider: 'gemini', apiKey: '' });
    });

    it('excludeExpired ages undated tenders from created_at when there is no publish date', async () => {
      insertTestTender('t-undated-fresh', { closing_date: null, reference_no: 'U-1' });
      insertTestTender('t-undated-stale', { closing_date: null, reference_no: 'U-2' });
      db.prepare(`UPDATE tenders SET publish_date = NULL WHERE id IN ('t-undated-fresh', 't-undated-stale')`).run();
      // One ageing limit (90 days) for ingest, retention and the Inbox (docs/16 A2).
      db.prepare(`UPDATE tenders SET created_at = datetime('now', '-100 days') WHERE id = 't-undated-stale'`).run();

      const res = await request(app).get('/api/tenders?status=New Opportunity&excludeExpired=true');
      const ids = res.body.map((t: any) => t.id);
      expect(ids).toContain('t-undated-fresh');
      expect(ids).not.toContain('t-undated-stale');
    });
  });

  describe('Server SSE & Startup Integration', () => {
    it('serves SSE scan progress and closes cleanly', async () => {
      const http = await import('http');

      await new Promise<void>(resolve => {
        const srv = app.listen(0, '127.0.0.1', () => {
          const port = (srv.address() as any).port;
          const req = http.get(`http://127.0.0.1:${port}/api/scan/progress`, (res: any) => {
            expect(res.headers['content-type']).toBe('text/event-stream');
            res.on('data', (chunk: any) => {
              const str = chunk.toString();
              expect(str).toContain('data:');
              req.destroy();
              srv.close(() => resolve());
            });
          });
        });
      });
    });

    it('returns 500 when backup creation fails', async () => {
      const dbModule = await import('../../src/server/db/index.js');
      const realPrepare = dbModule.db.prepare.bind(dbModule.db);
      const spy = vi.spyOn(dbModule.db, 'prepare').mockImplementation(((sql: string) => {
        if (sql.startsWith('VACUUM INTO')) throw new Error('fail');
        return realPrepare(sql);
      }) as typeof dbModule.db.prepare);

      try {
        const res = await request(app).post('/api/backups');
        expect(res.status).toBe(500);
        expect(res.body.error).toBe('Backup failed');
      } finally {
        spy.mockRestore();
      }
    });

    it('starts server in production mode, serves fallback SPA index, and handles clean exit', async () => {
      const { startServer } = await import('../../server.js');
      const http = await import('http');
      const fs = await import('fs');
      const path = await import('path');
      const distDir = path.resolve(__dirname, '../../dist');
      const distIndex = path.resolve(distDir, 'index.html');
      let createdDistFixture = false;
      if (!fs.existsSync(distIndex)) {
        fs.mkdirSync(distDir, { recursive: true });
        fs.writeFileSync(distIndex, '<!DOCTYPE html><html><body><h1>Tender Tracker</h1></body></html>', 'utf-8');
        createdDistFixture = true;
      }

      const prevEnv = process.env.NODE_ENV;
      const prevPort = process.env.PORT;
      const restoreScheduler = configureSchedulerPorts({
        startCrawlerScan: vi.fn().mockResolvedValue({} as any),
        reclassifyExistingDossiersFromText: vi.fn().mockResolvedValue({ filesReclassified: 0 }),
        drainDocumentQueue: vi.fn().mockResolvedValue({
          claimed: 0,
          completed: 0,
          failed: 0,
          deferred: 0,
          expired: 0
        })
      });
      process.env.NODE_ENV = 'production';
      process.env.PORT = '0';

      let srv: any;
      try {
        srv = await startServer();
        await new Promise<void>(resolve => srv.on('listening', resolve));
        expect(srv.listening).toBe(true);

        const port = (srv.address() as any).port;
        await new Promise<void>((resolve, reject) => {
          const req = http.get(`http://127.0.0.1:${port}/client-spa-route`, (res: any) => {
            try {
              expect(res.statusCode).toBe(200);
              expect(res.headers['content-type']).toContain('text/html');
              resolve();
            } catch (err) {
              reject(err);
            }
          });
          req.on('error', reject);
        });
      } finally {
        stopStartupScheduler();
        restoreScheduler();
        resetSchedulerPorts();
        if (srv) {
          await new Promise<void>(resolve => srv.close(() => resolve()));
        }
        process.env.NODE_ENV = prevEnv;
        process.env.PORT = prevPort;
        if (createdDistFixture) {
          try {
            fs.rmSync(distIndex, { force: true });
          } catch {}
        }
      }
    });

    it('starts server in development mode and integrates Vite middleware', async () => {
      const { startServer } = await import('../../server.js');
      const prevEnv = process.env.NODE_ENV;
      const prevPort = process.env.PORT;
      const restoreScheduler = configureSchedulerPorts({
        startCrawlerScan: vi.fn().mockResolvedValue({} as any),
        reclassifyExistingDossiersFromText: vi.fn().mockResolvedValue({ filesReclassified: 0 }),
        drainDocumentQueue: vi.fn().mockResolvedValue({
          claimed: 0,
          completed: 0,
          failed: 0,
          deferred: 0,
          expired: 0
        })
      });
      process.env.NODE_ENV = 'development';
      process.env.PORT = '0';

      let srv: any;
      try {
        srv = await startServer();
        await new Promise<void>(resolve => srv.on('listening', resolve));
        expect(srv.listening).toBe(true);
      } finally {
        stopStartupScheduler();
        restoreScheduler();
        resetSchedulerPorts();
        if (srv) {
          await new Promise<void>(resolve => srv.close(() => resolve()));
        }
        process.env.NODE_ENV = prevEnv;
        process.env.PORT = prevPort;
      }
    });

    it('executes graceful shutdown on SIGINT', async () => {
      const { startServer } = await import('../../server.js');
      const dbModule = await import('../../src/server/db/index.js');
      const prevEnv = process.env.NODE_ENV;
      const prevPort = process.env.PORT;
      const restoreScheduler = configureSchedulerPorts({
        startCrawlerScan: vi.fn().mockResolvedValue({} as any),
        reclassifyExistingDossiersFromText: vi.fn().mockResolvedValue({ filesReclassified: 0 }),
        drainDocumentQueue: vi.fn().mockResolvedValue({
          claimed: 0,
          completed: 0,
          failed: 0,
          deferred: 0,
          expired: 0
        })
      });
      process.env.NODE_ENV = 'production';
      process.env.PORT = '0';

      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as any);
      const closeSpy = vi.spyOn(dbModule.db, 'close').mockImplementation(() => dbModule.db);
      let handler: any;
      try {
        const srv = await startServer();
        await new Promise<void>(resolve => srv.on('listening', resolve));

        const sigintListeners = process.listeners('SIGINT');
        handler = sigintListeners[sigintListeners.length - 1];
        expect(handler).toBeDefined();

        await new Promise<void>(resolve => {
          const origSrvClose = srv.close.bind(srv);
          srv.close = ((cb: any) => {
            origSrvClose(() => {
              if (cb) cb();
              resolve();
            });
            return srv;
          }) as any;
          handler('SIGINT');
        });

        expect(exitSpy).toHaveBeenCalledWith(0);
      } finally {
        stopStartupScheduler();
        restoreScheduler();
        resetSchedulerPorts();
        if (handler) process.removeListener('SIGINT', handler);
        closeSpy.mockRestore();
        exitSpy.mockRestore();
        process.env.NODE_ENV = prevEnv;
        process.env.PORT = prevPort;
      }
    });
  });

  describe('Plans B & C API Endpoints (Digest & Two-Speed Scan Depth)', () => {
    it('GET /api/system/digest returns closing alerts and POST /api/system/digest/settings updates config', async () => {
      const in12Hours = new Date(Date.now() + 12 * 3600000).toISOString();
      insertTestTender('t-api-urg', {
        title: 'Closing Tomorrow Tender',
        closing_date: in12Hours,
        pipeline_status: 'New Opportunity'
      });

      const badWebhook = await request(app)
        .post('/api/system/digest/settings')
        .send({ enabled: true, webhookUrl: 'http://127.0.0.1:8080/internal', withinHours: 36 });
      expect(badWebhook.status).toBe(400);

      const updRes = await request(app)
        .post('/api/system/digest/settings')
        .send({ enabled: true, webhookUrl: 'https://example.test/webhook', withinHours: 36 });
      expect(updRes.status).toBe(200);
      expect(updRes.body.settings.enabled).toBe(true);
      expect(updRes.body.settings.withinHours).toBe(36);

      const getRes = await request(app).get('/api/system/digest?hours=48');
      expect(getRes.status).toBe(200);
      expect(getRes.body.closingSoonCount).toBeGreaterThanOrEqual(1);
      expect(getRes.body.closingSoon.some((t: any) => t.id === 't-api-urg')).toBe(true);
      expect(getRes.body.settings.enabled).toBe(true);
    });

    it('validates and masks SMTP digest settings and dispatches test digests via POST /api/system/digest/test', async () => {
      // Reject private/SSRF SMTP host and malformed recipient
      const badHost = await request(app)
        .post('/api/system/digest/settings')
        .send({ smtp: { enabled: true, host: '127.0.0.1', port: 587, to: 'team@firm.com' } });
      expect(badHost.status).toBe(400);

      const badEmail = await request(app)
        .post('/api/system/digest/settings')
        .send({ smtp: { enabled: true, host: 'smtp.gmail.com', port: 587, to: 'not-an-email' } });
      expect(badEmail.status).toBe(400);

      // Test digest returns 400 when neither webhook nor SMTP is configured
      const unconfiguredTest = await request(app).post('/api/system/digest/test').send({ channel: 'email' });
      expect(unconfiguredTest.status).toBe(400);

      // Save valid SMTP config with password
      const saveSmtp = await request(app)
        .post('/api/system/digest/settings')
        .send({
          smtp: {
            enabled: true,
            host: 'smtp.gmail.com',
            port: 587,
            secure: false,
            user: 'alerts@firm.com',
            pass: 'app-password-secret',
            from: 'alerts@firm.com',
            to: 'lead@firm.com, bid@firm.com'
          }
        });
      expect(saveSmtp.status).toBe(200);
      expect(saveSmtp.body.settings.smtp.enabled).toBe(true);
      expect(saveSmtp.body.settings.smtp.hasPassword).toBe(true);
      expect(saveSmtp.body.settings.smtp.pass).toBeUndefined();

      // GET /api/system/digest and /api/storage never leak raw SMTP password
      const digestRes = await request(app).get('/api/system/digest');
      expect(digestRes.status).toBe(200);
      expect(digestRes.body.settings.smtp.hasPassword).toBe(true);
      expect(JSON.stringify(digestRes.body)).not.toContain('app-password-secret');

      const storageRes = await request(app).get('/api/storage');
      expect(storageRes.status).toBe(200);
      expect(storageRes.body.digest.settings.smtp.hasPassword).toBe(true);
      expect(JSON.stringify(storageRes.body)).not.toContain('app-password-secret');

      // Test digest succeeds through scheduler sendDigestEmail port
      const sendEmailMock = vi.fn().mockResolvedValue(undefined);
      const restorePorts = configureSchedulerPorts({ sendDigestEmail: sendEmailMock });
      try {
        const testRes = await request(app).post('/api/system/digest/test').send({ channel: 'email' });
        expect(testRes.status).toBe(200);
        expect(testRes.body.sentChannels).toEqual(['email']);
        expect(sendEmailMock).toHaveBeenCalledTimes(1);
        expect(sendEmailMock.mock.calls[0][0].host).toBe('smtp.gmail.com');
        expect(sendEmailMock.mock.calls[0][0].pass).toBe('app-password-secret');
      } finally {
        restorePorts();
      }

      // Partial update preserves existing password; clearPassword removes it
      const partialRes = await request(app)
        .post('/api/system/digest/settings')
        .send({ smtp: { to: 'lead@firm.com' } });
      expect(partialRes.status).toBe(200);
      expect(partialRes.body.settings.smtp.hasPassword).toBe(true);

      const clearedRes = await request(app)
        .post('/api/system/digest/settings')
        .send({ smtp: { clearPassword: true } });
      expect(clearedRes.status).toBe(200);
      expect(clearedRes.body.settings.smtp.hasPassword).toBe(false);
    });

    it('POST /api/scan/start accepts optional depth parameter', async () => {
      const startSpy = vi.fn().mockResolvedValue({
        isScanning: true,
        currentPortal: null,
        activePortals: [],
        scanDepth: 'deep',
        progressPercent: 0,
        completedPortals: 0,
        totalPortals: 1,
        newTendersFound: 0,
        corrigendaFound: 0,
        lastScanTimestamp: null
      });
      const isolatedApp = createApp(createRuntimeContext({ startCrawlerScan: startSpy }));

      const res = await request(isolatedApp).post('/api/scan/start').send({ portalId: 'epms_ppra', depth: 'deep' });

      expect(res.status).toBe(200);
      expect(res.body.scanDepth).toBe('deep');
      expect(startSpy).toHaveBeenCalledWith('epms_ppra', false, { depth: 'deep' });
    });
  });

  describe('Graceful Shutdown API (POST /api/system/shutdown)', () => {
    it('returns 403 when TENDER_SHUTDOWN_TOKEN is unset', async () => {
      const prevToken = process.env.TENDER_SHUTDOWN_TOKEN;
      delete process.env.TENDER_SHUTDOWN_TOKEN;
      try {
        const res = await request(app).post('/api/system/shutdown').set('X-Shutdown-Token', 'any-token');
        expect(res.status).toBe(403);
        expect(res.body.success).toBe(false);
      } finally {
        if (prevToken === undefined) delete process.env.TENDER_SHUTDOWN_TOKEN;
        else process.env.TENDER_SHUTDOWN_TOKEN = prevToken;
      }
    });

    it('returns 403 when X-Shutdown-Token is missing, mismatched, or a different length', async () => {
      const { setShutdownHandler } = await import('../../src/server/routes/system.routes.js');
      const prevToken = process.env.TENDER_SHUTDOWN_TOKEN;
      process.env.TENDER_SHUTDOWN_TOKEN = 'secret-session-token-1234';
      const spy = vi.fn();
      setShutdownHandler(spy);

      try {
        const missing = await request(app).post('/api/system/shutdown');
        expect(missing.status).toBe(403);

        const wrongLength = await request(app).post('/api/system/shutdown').set('X-Shutdown-Token', 'short');
        expect(wrongLength.status).toBe(403);

        const sameLengthWrong = await request(app)
          .post('/api/system/shutdown')
          .set('X-Shutdown-Token', 'secret-session-token-9999');
        expect(sameLengthWrong.status).toBe(403);

        expect(spy).not.toHaveBeenCalled();
      } finally {
        setShutdownHandler(null);
        if (prevToken === undefined) delete process.env.TENDER_SHUTDOWN_TOKEN;
        else process.env.TENDER_SHUTDOWN_TOKEN = prevToken;
      }
    });

    it('returns 503 when token matches but no shutdown handler is registered', async () => {
      const { setShutdownHandler } = await import('../../src/server/routes/system.routes.js');
      const prevToken = process.env.TENDER_SHUTDOWN_TOKEN;
      process.env.TENDER_SHUTDOWN_TOKEN = 'secret-session-token-1234';
      setShutdownHandler(null);

      try {
        const res = await request(app)
          .post('/api/system/shutdown')
          .set('X-Shutdown-Token', 'secret-session-token-1234');
        expect(res.status).toBe(503);
        expect(res.body.success).toBe(false);
      } finally {
        setShutdownHandler(null);
        if (prevToken === undefined) delete process.env.TENDER_SHUTDOWN_TOKEN;
        else process.env.TENDER_SHUTDOWN_TOKEN = prevToken;
      }
    });

    it('returns 200, sets Connection: close, and invokes the shutdown handler on valid token', async () => {
      const { setShutdownHandler } = await import('../../src/server/routes/system.routes.js');
      const prevToken = process.env.TENDER_SHUTDOWN_TOKEN;
      process.env.TENDER_SHUTDOWN_TOKEN = 'valid-shutdown-token-9876';
      const handlerSpy = vi.fn();
      setShutdownHandler(handlerSpy);

      try {
        const res = await request(app)
          .post('/api/system/shutdown')
          .set('X-Shutdown-Token', 'valid-shutdown-token-9876');

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.headers.connection).toBe('close');

        await vi.waitFor(() => expect(handlerSpy).toHaveBeenCalledTimes(1), { timeout: 1000 });
      } finally {
        setShutdownHandler(null);
        if (prevToken === undefined) delete process.env.TENDER_SHUTDOWN_TOKEN;
        else process.env.TENDER_SHUTDOWN_TOKEN = prevToken;
      }
    });
  });

  describe('Network Health API (/api/system/network)', () => {
    it('GET /api/system/network and POST /api/system/network/check return connectivity state and deferred task counters', async () => {
      resetNetworkMonitorForTests();
      defaultNetworkMonitor.configurePorts({
        probeEndpoint: vi.fn().mockResolvedValue({ ok: true, latencyMs: 1850 })
      });

      try {
        const getRes = await request(app).get('/api/system/network');
        expect(getRes.status).toBe(200);
        expect(getRes.body.state).toBe('degraded');
        expect(getRes.body.heavyTasksPaused).toBe(true);
        expect(getRes.body.deferredHeavyTasks).toEqual({
          deepScanPending: false,
          pendingDocumentJobs: 0
        });

        defaultNetworkMonitor.configurePorts({
          probeEndpoint: vi.fn().mockResolvedValue({ ok: true, latencyMs: 42 })
        });
        const checkRes = await request(app).post('/api/system/network/check');
        expect(checkRes.status).toBe(200);
        expect(checkRes.body.state).toBe('online');
        expect(checkRes.body.heavyTasksPaused).toBe(false);
        expect(checkRes.body.latencyMs).toBe(42);
      } finally {
        resetNetworkMonitorForTests();
      }
    });
  });

  describe('API Fallback 404', () => {
    it('returns JSON 404 for unknown /api endpoints', async () => {
      const res = await request(app).get('/api/does-not-exist');
      expect(res.status).toBe(404);
      expect(res.body).toEqual({
        success: false,
        error: 'Endpoint not found',
        message: 'Endpoint not found',
        code: 'NOT_FOUND'
      });
    });
  });

  describe('Uniform Validation & Error Envelopes', () => {
    it('returns uniform VALIDATION_ERROR envelopes on invalid booleans, numbers, enums, dates, and coerced objects', async () => {
      insertTestTender('t-val-env');

      // 1. Strict boolean on PATCH /api/tenders/:id/viewed rejects string "false"
      const badViewed = await request(app).patch('/api/tenders/t-val-env/viewed').send({ viewed: 'false' });
      expect(badViewed.status).toBe(400);
      expect(badViewed.body).toEqual({
        success: false,
        error: 'viewed must be a boolean',
        message: 'viewed must be a boolean',
        code: 'VALIDATION_ERROR',
        details: [{ field: 'viewed', message: 'viewed must be a boolean' }]
      });

      // 2. Strict boolean on POST /api/tenders/clear rejects string "yes"
      const badClear = await request(app).post('/api/tenders/clear').send({ unreviewedOnly: 'yes' });
      expect(badClear.status).toBe(400);
      expect(badClear.body).toEqual({
        success: false,
        error: 'unreviewedOnly must be a boolean',
        message: 'unreviewedOnly must be a boolean',
        code: 'VALIDATION_ERROR',
        details: [{ field: 'unreviewedOnly', message: 'unreviewedOnly must be a boolean' }]
      });

      // 3. Numeric validation on POST /api/system/ingest-budgets
      const badBudget = await request(app).post('/api/system/ingest-budgets').send({ maxFileMb: 'not-a-number' });
      expect(badBudget.status).toBe(400);
      expect(badBudget.body).toEqual({
        success: false,
        error: 'maxFileMb must be a number',
        message: 'maxFileMb must be a number',
        code: 'VALIDATION_ERROR',
        details: [{ field: 'maxFileMb', message: 'maxFileMb must be a number' }]
      });

      // 4. Enum validation on POST /api/scan/start depth
      const badDepth = await request(app).post('/api/scan/start').send({ depth: 'full' });
      expect(badDepth.status).toBe(400);
      expect(badDepth.body).toEqual({
        success: false,
        error: 'depth must be one of: quick, deep',
        message: 'depth must be one of: quick, deep',
        code: 'VALIDATION_ERROR',
        details: [{ field: 'depth', message: 'depth must be one of: quick, deep' }]
      });

      // 5. Rejects object/array coercion on PATCH /api/tenders/:id
      const badPatchTitle = await request(app)
        .patch('/api/tenders/t-val-env')
        .send({ title: { nested: 'object' } });
      expect(badPatchTitle.status).toBe(400);
      expect(badPatchTitle.body).toMatchObject({
        success: false,
        code: 'VALIDATION_ERROR',
        details: [{ field: 'title', message: 'title must be a string' }]
      });

      // 6. Rejects numeric timestamp on PATCH /api/tenders/:id/result-date with exact 'Invalid date'
      const badDateNum = await request(app).patch('/api/tenders/t-val-env/result-date').send({ date: 1700000000000 });
      expect(badDateNum.status).toBe(400);
      expect(badDateNum.body).toEqual({
        success: false,
        error: 'Invalid date',
        message: 'Invalid date',
        code: 'VALIDATION_ERROR',
        details: [{ field: 'date', message: 'Invalid date' }]
      });
    });

    it('returns 400 BAD_REQUEST uniform envelope on malformed JSON request bodies', async () => {
      const res = await request(app)
        .post('/api/tracks')
        .set('Content-Type', 'application/json')
        .send('{"name": "broken"');

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        success: false,
        error: 'Invalid JSON request body',
        message: 'Invalid JSON request body',
        code: 'BAD_REQUEST'
      });
    });
  });

  describe('RuntimeContext Isolation Across App Instances', () => {
    it('isolates scan triggers, scan state, shutdown handlers, and network monitors across createApp instances', async () => {
      const scanSpyA = vi.fn().mockResolvedValue({
        isScanning: true,
        currentPortal: 'Portal A',
        activePortals: ['Portal A'],
        scanDepth: 'quick',
        progressPercent: 10,
        completedPortals: 0,
        totalPortals: 1,
        newTendersFound: 0,
        corrigendaFound: 0,
        lastScanTimestamp: null
      });
      const scanSpyB = vi.fn().mockResolvedValue({
        isScanning: true,
        currentPortal: 'Portal B',
        activePortals: ['Portal B'],
        scanDepth: 'deep',
        progressPercent: 20,
        completedPortals: 0,
        totalPortals: 1,
        newTendersFound: 0,
        corrigendaFound: 0,
        lastScanTimestamp: null
      });

      const ctxA = createRuntimeContext({ startCrawlerScan: scanSpyA });
      const ctxB = createRuntimeContext({ startCrawlerScan: scanSpyB });
      const appA = createApp(ctxA);
      const appB = createApp(ctxB);

      // 1. Scan triggers are routed strictly to the owning RuntimeContext
      const startResA = await request(appA).post('/api/scan/start').send({ portalId: 'epms_ppra', depth: 'quick' });
      expect(startResA.status).toBe(200);
      expect(startResA.body.currentPortal).toBe('Portal A');
      expect(scanSpyA).toHaveBeenCalledTimes(1);
      expect(scanSpyB).not.toHaveBeenCalled();

      // 2. ScanState mutations on ctxA never leak to ctxB or default app
      ctxA.scanState.setScanningForTest(true);
      const statusA = await request(appA).get('/api/scan/status');
      const statusB = await request(appB).get('/api/scan/status');
      const statusDefault = await request(app).get('/api/scan/status');
      expect(statusA.body.isScanning).toBe(true);
      expect(statusB.body.isScanning).toBe(false);
      expect(statusDefault.body.isScanning).toBe(false);

      // 3. NetworkMonitor states remain isolated per app instance
      ctxA.networkMonitor.configurePorts({
        probeEndpoint: vi.fn().mockResolvedValue({ ok: false, latencyMs: null, error: 'ENETUNREACH' })
      });
      ctxB.networkMonitor.configurePorts({
        probeEndpoint: vi.fn().mockResolvedValue({ ok: true, latencyMs: 18 })
      });
      const netA = await request(appA).post('/api/system/network/check');
      const netB = await request(appB).post('/api/system/network/check');
      expect(netA.body.state).toBe('offline');
      expect(netB.body.state).toBe('online');
      expect(defaultNetworkMonitor.getCachedStatus().state).toBe('online');

      // 4. Shutdown handlers remain isolated per app instance
      const prevToken = process.env.TENDER_SHUTDOWN_TOKEN;
      process.env.TENDER_SHUTDOWN_TOKEN = 'isolated-shutdown-token-123';
      const shutdownA = vi.fn();
      ctxA.setShutdownHandler(shutdownA);
      try {
        const resB = await request(appB)
          .post('/api/system/shutdown')
          .set('X-Shutdown-Token', 'isolated-shutdown-token-123');
        expect(resB.status).toBe(503);

        const resA = await request(appA)
          .post('/api/system/shutdown')
          .set('X-Shutdown-Token', 'isolated-shutdown-token-123');
        expect(resA.status).toBe(200);
        await vi.waitFor(() => expect(shutdownA).toHaveBeenCalledTimes(1), { timeout: 1000 });
      } finally {
        ctxA.setShutdownHandler(null);
        if (prevToken === undefined) delete process.env.TENDER_SHUTDOWN_TOKEN;
        else process.env.TENDER_SHUTDOWN_TOKEN = prevToken;
      }
    });
  });

  describe('Wave B1 Security & Input Validation Regressions', () => {
    it('rejects javascript:/private direct_url on POST /api/tenders and PATCH /api/tenders/:id while allowing "#" and valid URLs', async () => {
      const badCreate = await request(app)
        .post('/api/tenders')
        .send({ title: 'XSS Tender', direct_url: 'javascript:alert(1)' });
      expect(badCreate.status).toBe(400);

      const ssrfCreate = await request(app)
        .post('/api/tenders')
        .send({ title: 'SSRF Tender', direct_url: 'http://127.0.0.1:8080/internal' });
      expect(ssrfCreate.status).toBe(400);

      const hashCreate = await request(app).post('/api/tenders').send({ title: 'Hash Link Tender', direct_url: '#' });
      expect(hashCreate.status).toBe(201);
      const createdId = hashCreate.body.tender.id;

      const badPatch = await request(app)
        .patch(`/api/tenders/${createdId}`)
        .send({ direct_url: 'data:text/html,<script>alert(1)</script>' });
      expect(badPatch.status).toBe(400);

      const okPatch = await request(app)
        .patch(`/api/tenders/${createdId}`)
        .send({ direct_url: 'https://ppra.org.pk/tenders/123' });
      expect(okPatch.status).toBe(200);
    });

    it('redacts session_cookies from GET /api/portals and omits raw cookies from POST /api/portals/:id/credentials', async () => {
      const listRes = await request(app).get('/api/portals');
      expect(listRes.status).toBe(200);
      expect(listRes.body.length).toBeGreaterThan(0);
      for (const p of listRes.body) {
        expect('session_cookies' in p).toBe(false);
      }

      const credRes = await request(app)
        .post('/api/portals/epms_ppra/credentials')
        .send({ username: 'alice', password: 'secret', loginUrl: 'https://epms.ppra.gov.pk/login' });
      expect(credRes.status).toBe(200);
      expect('cookies' in credRes.body).toBe(false);
    });

    it('rejects traversal and unknown :portalId on HITL routes and create portal', async () => {
      const hitlTraversal = await request(app).post('/api/portals/..%2Fescape/hitl-launch');
      expect(hitlTraversal.status).toBe(400);

      const hitlUnknown = await request(app).post('/api/portals/nonexistent_portal_99/hitl-launch');
      expect(hitlUnknown.status).toBe(404);

      const createBadId = await request(app)
        .post('/api/portals')
        .send({ portal_id: '../evil', portal_name: 'Bad Portal', tenders_url: 'https://example.gov.pk/tenders' });
      expect(createBadId.status).toBe(400);
    });

    it('rejects unparseable closing_date with 400 VALIDATION_ERROR on POST /api/tenders and PATCH /api/tenders/:id (AUD-013)', async () => {
      const badPost = await request(app)
        .post('/api/tenders')
        .send({ title: 'Invalid Deadline Tender', closing_date: 'not-a-valid-date-xyz' });
      expect(badPost.status).toBe(400);
      expect(badPost.body.code).toBe('VALIDATION_ERROR');

      const validPost = await request(app)
        .post('/api/tenders')
        .send({ title: 'Valid Deadline Tender', closing_date: '25/12/2026' });
      expect(validPost.status).toBe(201);
      expect(validPost.body.tender.closing_date).toBe('2026-12-25T09:00:00.000Z');

      const badPatch = await request(app)
        .patch(`/api/tenders/${validPost.body.tender.id}`)
        .send({ closing_date: '31/02/2026' });
      expect(badPatch.status).toBe(400);
      expect(badPatch.body.code).toBe('VALIDATION_ERROR');
    });
  });

  describe('Wave C Firm Vault, Proposals & CSV Security Routes (AUD-042, AUD-047, AUD-050, AUD-056)', () => {
    it('neutralizes CSV formula payloads and includes Watching tenders in scope=inbox', async () => {
      insertTestTender('csv-watch-1', {
        title: '=HYPERLINK("http://evil.example","Click")',
        organization: '+SUM(A1:A2)',
        pipeline_status: 'Watching'
      });

      const res = await request(app).get('/api/export/csv?scope=inbox&watchingOnly=true');
      expect(res.status).toBe(200);
      expect(res.text).toContain('"=HYPERLINK'.replace('"=H', '"\'=H'));
      expect(res.text).toContain('"+SUM'.replace('"+S', '"\'+S'));
    });

    it('returns 404 on POST /api/corrigenda/:id/acknowledge for missing corrigendum', async () => {
      const res = await request(app).post('/api/corrigenda/nonexistent-corr-id/acknowledge');
      expect(res.status).toBe(404);
    });

    it('handles /api/vault/* company assets, documents, cards, warnings, and semantic search', async () => {
      // Invalid logo extension rejected
      const badLogo = await request(app)
        .post('/api/vault/companies')
        .send({
          legal_name: 'Bad Asset Ltd',
          short_name: 'BadCo',
          logo_filename: 'evil.html',
          logo_base64: Buffer.from('<html></html>').toString('base64')
        });
      expect(badLogo.status).toBe(400);

      // Valid company creation & listing
      const createComp = await request(app)
        .post('/api/vault/companies')
        .send({ legal_name: 'Horizon Systems Pvt Ltd', short_name: 'Horizon', ntn: '1234567-8' });
      expect(createComp.status).toBe(201);
      const companyId = createComp.body.company.id;

      const listComps = await request(app).get('/api/vault/companies');
      expect(listComps.status).toBe(200);
      expect(listComps.body.some((c: any) => c.id === companyId)).toBe(true);

      // Empty document upload rejected (400)
      const emptyDoc = await request(app).post('/api/vault/documents').send({
        company_id: companyId,
        title: 'Empty Doc',
        doc_kind: 'past_proposal',
        filename: 'empty.txt',
        base64Data: ' '
      });
      expect(emptyDoc.status).toBe(400);

      // Valid text document upload + list + search
      const docRes = await request(app)
        .post('/api/vault/documents')
        .send({
          company_id: companyId,
          title: 'Solar Methodology Profile',
          doc_kind: 'company_profile',
          filename: 'methodology.txt',
          base64Data: Buffer.from('Horizon Systems provides turnkey solar microgrid engineering in Pakistan.').toString(
            'base64'
          )
        });
      expect(docRes.status).toBe(201);
      const docId = docRes.body.document.id;

      const docsList = await request(app).get(`/api/vault/documents?companyId=${companyId}`);
      expect(docsList.status).toBe(200);
      expect(docsList.body).toHaveLength(1);

      const searchRes = await request(app)
        .post('/api/vault/search')
        .send({ query: 'solar microgrid engineering', companyIds: [companyId], topK: 3 });
      expect(searchRes.status).toBe(200);
      expect(searchRes.body.hits.length).toBeGreaterThan(0);

      // Invalid valid_until and unknown source_item_id rejected cleanly
      const badDateCard = await request(app).post('/api/vault/cards').send({
        company_id: companyId,
        card_type: 'statutory_proof',
        title: 'Bad Date Cert',
        valid_until: 'not-a-date'
      });
      expect(badDateCard.status).toBe(400);

      const badFkCard = await request(app).post('/api/vault/cards').send({
        company_id: companyId,
        card_type: 'statutory_proof',
        title: 'Missing Doc FK',
        source_item_id: 'missing-doc-999'
      });
      expect(badFkCard.status).toBe(400);

      // Valid card -> verify -> warnings -> delete cleanup
      const cardRes = await request(app)
        .post('/api/vault/cards')
        .send({
          company_id: companyId,
          card_type: 'statutory_proof',
          title: 'PEC C3 Certificate',
          source_item_id: docId,
          valid_until: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10)
        });
      expect(cardRes.status).toBe(201);
      const cardId = cardRes.body.card.id;

      const verifyRes = await request(app).patch(`/api/vault/cards/${cardId}/verify`).send({ verified: true });
      expect(verifyRes.status).toBe(200);
      expect(verifyRes.body.card.verified).toBe(1);

      const warningsRes = await request(app).get('/api/vault/warnings');
      expect(warningsRes.status).toBe(200);
      expect(warningsRes.body.expiringStatutoryCards.some((c: any) => c.id === cardId)).toBe(true);

      expect((await request(app).delete(`/api/vault/cards/${cardId}`)).status).toBe(200);
      expect((await request(app).delete(`/api/vault/documents/${docId}`)).status).toBe(200);
      expect((await request(app).delete(`/api/vault/companies/${companyId}`)).status).toBe(200);
    });

    it('handles /api/proposals/* packs, forms, custom outline, download guards, and snapshot freeze', async () => {
      insertTestTender('prop-route-1', {
        title: 'Supply of SCADA System',
        pipeline_status: 'Preparing Bid',
        description: 'Section 4.1 TECH-1 Technical Submission Form'
      });

      const detectRes = await request(app).post('/api/proposals/prop-route-1/forms/detect');
      expect(detectRes.status).toBe(200);
      const forms = detectRes.body.forms;
      expect(forms.length).toBeGreaterThan(0);

      const patchForm = await request(app).patch(`/api/proposals/forms/${forms[0].id}`).send({ status: 'skip' });
      expect(patchForm.status).toBe(200);
      expect(patchForm.body.form.status).toBe('skip');

      // Empty snapshot before generation returns 400
      const emptySnap = await request(app).post('/api/proposals/prop-route-1/snapshot');
      expect(emptySnap.status).toBe(400);

      // Direct custom_document via /generate is rejected
      const badCustomGen = await request(app)
        .post('/api/proposals/prop-route-1/generate')
        .send({ packType: 'custom_document' });
      expect(badCustomGen.status).toBe(400);

      // Generate Excel framework & check strict kind=docx vs kind=xlsx download
      const genXlsx = await request(app)
        .post('/api/proposals/prop-route-1/generate')
        .send({ packType: 'financial_framework' });
      expect(genXlsx.status).toBe(201);
      const xlsxDraftId = genXlsx.body.draft.id;

      const strictDocxOnXlsx = await request(app).get(`/api/proposals/drafts/${xlsxDraftId}/download?kind=docx`);
      expect(strictDocxOnXlsx.status).toBe(404);

      const okXlsx = await request(app).get(`/api/proposals/drafts/${xlsxDraftId}/download?kind=xlsx`);
      expect(okXlsx.status).toBe(200);

      // Word pack + working copy + custom outline + snapshot freeze
      const genWord = await request(app)
        .post('/api/proposals/prop-route-1/generate')
        .send({ packType: 'pack1_gonogo' });
      expect(genWord.status).toBe(201);
      const wordDraftId = genWord.body.draft.id;

      const workingRes = await request(app).post(`/api/proposals/drafts/${wordDraftId}/working-copy`);
      expect(workingRes.status).toBe(200);
      expect(workingRes.body.created).toBe(true);

      const outlineRes = await request(app)
        .post('/api/proposals/prop-route-1/custom-outline')
        .send({ title: 'Implementation Roadmap', topic: 'Commissioning schedule' });
      expect(outlineRes.status).toBe(201);
      const customId = outlineRes.body.draft.id;

      const approveRes = await request(app)
        .post(`/api/proposals/drafts/${customId}/approve-outline`)
        .send({ outline: [{ heading: 'Phase 1', notes: 'Survey and mobilization' }] });
      expect(approveRes.status).toBe(200);

      const snapRes = await request(app).post('/api/proposals/prop-route-1/snapshot');
      expect(snapRes.status).toBe(201);
      expect(snapRes.body.snapshot.files.length).toBeGreaterThanOrEqual(2);

      // Submitted drafts cannot create new working copies
      const lockedWorking = await request(app).post(`/api/proposals/drafts/${wordDraftId}/working-copy`);
      expect(lockedWorking.status).toBe(400);

      const stateRes = await request(app).get('/api/proposals/prop-route-1');
      expect(stateRes.status).toBe(200);
      expect(stateRes.body.snapshots).toHaveLength(1);
    });

    it('extracts unverified cards from Vault documents and promotes proposal drafts back to the Vault', async () => {
      const compRes = await request(app)
        .post('/api/vault/companies')
        .send({ legal_name: 'Delta Energy Contractors (Pvt) Ltd', short_name: 'Delta Energy' });
      expect(compRes.status).toBe(201);
      const companyId = compRes.body.company.id;

      const docRes = await request(app)
        .post('/api/vault/documents')
        .send({
          company_id: companyId,
          title: 'PEC & NTN Pack',
          doc_kind: 'statutory_certificate',
          filename: 'statutory-pack.txt',
          base64Data: Buffer.from(
            'Pakistan Engineering Council PEC Category C-2 License valid until 2028-06-30.\nNTN 7654321-0 registered with FBR.'
          ).toString('base64')
        });
      expect(docRes.status).toBe(201);
      const docId = docRes.body.document.id;

      const extractRes = await request(app).post(`/api/vault/documents/${docId}/extract-cards`);
      expect(extractRes.status).toBe(200);
      expect(extractRes.body.success).toBe(true);
      expect(extractRes.body.cards.length).toBeGreaterThanOrEqual(2);
      expect(extractRes.body.method).toBe('deterministic');
      expect(extractRes.body.cards.every((c: { verified: number }) => c.verified === 0)).toBe(true);

      // Re-running extraction skips already extracted duplicates
      const secondExtract = await request(app).post(`/api/vault/documents/${docId}/extract-cards`);
      expect(secondExtract.status).toBe(200);
      expect(secondExtract.body.cards).toHaveLength(0);
      expect(secondExtract.body.skippedDuplicates).toBeGreaterThanOrEqual(2);

      // Unknown document returns 404
      const missingDoc = await request(app).post('/api/vault/documents/nonexistent-doc/extract-cards');
      expect(missingDoc.status).toBe(404);

      // Post-award proposal draft promotion to Vault
      insertTestTender('prop-promote-1', {
        title: 'Supply and Installation of 5MW Grid Substation',
        pipeline_status: 'Won'
      });
      const genDraft = await request(app)
        .post('/api/proposals/prop-promote-1/generate')
        .send({ packType: 'pack3_technical' });
      expect(genDraft.status).toBe(201);
      const draftId = genDraft.body.draft.id;

      const workingRes = await request(app).post(`/api/proposals/drafts/${draftId}/working-copy`);
      expect(workingRes.status).toBe(200);

      const promoteRes = await request(app)
        .post(`/api/proposals/drafts/${draftId}/promote-to-vault`)
        .send({ companyId, cardType: 'project_credential' });
      expect(promoteRes.status).toBe(201);
      expect(promoteRes.body.success).toBe(true);
      expect(promoteRes.body.source).toBe('working_docx');
      expect(promoteRes.body.card.card_type).toBe('project_credential');
      expect(promoteRes.body.card.verified).toBe(0);
      expect(promoteRes.body.card.company_id).toBe(companyId);

      // Unknown draft returns 404
      const missingDraft = await request(app)
        .post('/api/proposals/drafts/nonexistent-draft/promote-to-vault')
        .send({ cardType: 'methodology_block' });
      expect(missingDraft.status).toBe(404);
    });

    it('inspects, retries, and dismisses failed document jobs (3.5) and redrafts proposal sections as .docx snippets (3.2)', async () => {
      insertTestTender('t-queue-fail-1', {
        title: 'Solar Grid Upgrade RFP',
        portal_id: 'epms_ppra',
        portal_name: 'Federal PPRA (EPMS)'
      });
      db.prepare(
        `
        INSERT INTO document_ingest_jobs (id, tender_id, url, label, priority, status, attempts, max_attempts, last_error)
        VALUES
          ('job-fail-1', 't-queue-fail-1', 'https://example.test/doc1.pdf', 'RFP PDF', 1, 'failed', 3, 3, 'HTTP 503 Service Unavailable'),
          ('job-fail-2', 't-queue-fail-1', 'https://example.test/doc2.pdf', 'BOQ PDF', 2, 'failed', 3, 3, 'Connection timeout')
      `
      ).run();

      const failedRes = await request(app).get('/api/system/ingest-jobs/failed');
      expect(failedRes.status).toBe(200);
      expect(failedRes.body.totalFailed).toBe(2);
      expect(
        failedRes.body.jobs.some((j: any) => j.id === 'job-fail-1' && j.last_error === 'HTTP 503 Service Unavailable')
      ).toBe(true);

      const storageRes = await request(app).get('/api/storage');
      expect(storageRes.status).toBe(200);
      expect(storageRes.body.failed_doc_jobs).toHaveLength(2);

      // Retry job-fail-1 -> moves back to pending
      const retryRes = await request(app).post('/api/system/ingest-jobs/job-fail-1/retry');
      expect(retryRes.status).toBe(200);
      expect(retryRes.body.success).toBe(true);
      const job1Row = db
        .prepare('SELECT status, attempts FROM document_ingest_jobs WHERE id = ?')
        .get('job-fail-1') as any;
      expect(['pending', 'processing']).toContain(job1Row.status);
      expect(job1Row.attempts).toBeLessThanOrEqual(1);

      // Dismiss job-fail-2
      const dismissRes = await request(app).delete('/api/system/ingest-jobs/job-fail-2');
      expect(dismissRes.status).toBe(200);
      const afterFailed = await request(app).get('/api/system/ingest-jobs/failed');
      expect(afterFailed.body.totalFailed).toBe(0);

      expect((await request(app).post('/api/system/ingest-jobs/missing/retry')).status).toBe(404);
      expect((await request(app).delete('/api/system/ingest-jobs/missing')).status).toBe(404);

      // Section-level redraft & snippet download (3.2)
      const redraftRes = await request(app).post('/api/proposals/t-queue-fail-1/redraft-section').send({
        sectionHeading: 'Approach & Methodology',
        instructions: 'Focus on 24/7 SCADA O&M SLAs and local engineering team.'
      });
      expect(redraftRes.status).toBe(200);
      expect(redraftRes.body.success).toBe(true);
      expect(redraftRes.body.mode).toBe('deterministic');
      expect(redraftRes.body.markdown).toContain('Approach & Methodology');
      expect(redraftRes.body.snippetFilename).toMatch(/^snippet-.*\.docx$/);

      const dlSnippet = await request(app).get(
        `/api/proposals/t-queue-fail-1/snippets/${encodeURIComponent(redraftRes.body.snippetFilename)}`
      );
      expect(dlSnippet.status).toBe(200);

      // Traversal / non-docx guard
      expect((await request(app).get('/api/proposals/t-queue-fail-1/snippets/..%2Fsecret.txt')).status).toBe(400);
      expect(
        (
          await request(app)
            .post('/api/proposals/missing-tender/redraft-section')
            .send({ sectionHeading: 'Exec Summary', instructions: 'Summarize' })
        ).status
      ).toBe(404);
    });

    it('creates downloadable full backup ZIP bundles (3.1) and exports .ics calendar deadlines (3.4)', async () => {
      const backupRes = await request(app).post('/api/backups');
      expect(backupRes.status).toBe(200);
      expect(backupRes.body.bundle_name).toMatch(/^tender_tracker_.*_manual_bundle\.zip$/);

      const dlZip = await request(app).get(`/api/backups/${encodeURIComponent(backupRes.body.bundle_name)}/download`);
      expect(dlZip.status).toBe(200);

      expect((await request(app).get('/api/backups/..%2Fsecret.db/download')).status).toBe(400);
      expect((await request(app).get('/api/backups/missing.zip/download')).status).toBe(404);

      insertTestTender('t-ics-api-1', {
        title: 'Grid Automation RFP',
        pipeline_status: 'Preparing Bid',
        closing_date: '2026-12-25T10:00:00.000Z'
      });
      insertTestTender('t-ics-api-nodate', {
        title: 'Undated Bid',
        pipeline_status: 'Under Review',
        closing_date: null
      });
      insertTestTender('t-ics-api-watching', {
        title: 'Watched Inbox Tender',
        pipeline_status: 'Watching',
        closing_date: '2026-12-26T10:00:00.000Z'
      });

      const singleIcs = await request(app).get('/api/export/ics?tenderId=t-ics-api-1');
      expect(singleIcs.status).toBe(200);
      expect(singleIcs.headers['content-type']).toContain('text/calendar');
      expect(singleIcs.text).toContain('UID:t-ics-api-1@tender-tracker.local');
      expect(singleIcs.text).toContain('TRIGGER:-PT48H');

      expect((await request(app).get('/api/export/ics?tenderId=t-ics-api-nodate')).status).toBe(400);
      expect((await request(app).get('/api/export/ics?tenderId=missing-tender')).status).toBe(404);

      const pipelineIcs = await request(app).get('/api/export/ics?scope=pipeline');
      expect(pipelineIcs.status).toBe(200);
      expect(pipelineIcs.text).toContain('UID:t-ics-api-1@tender-tracker.local');
      expect(pipelineIcs.text).not.toContain('t-ics-api-nodate');
      // DA-15: the calendar uses the same Pipeline scope as the CSV, so Watching (an Inbox stage) stays out.
      expect(pipelineIcs.text).not.toContain('t-ics-api-watching');
      const inboxIcs = await request(app).get('/api/export/ics?scope=inbox');
      expect(inboxIcs.text).toContain('UID:t-ics-api-watching@tender-tracker.local');
      expect(inboxIcs.text).not.toContain('t-ics-api-1@');
    });
  });

  describe('GET /api/tenders/:id/agency-history (Upgrade 5.2)', () => {
    it('aggregates prior tenders of the same agency with normalised names', async () => {
      insertTestTender('agency-current', { organization: 'Higher Education Commission (HEC)' });
      insertTestTender('agency-won', {
        organization: 'The Higher Education Commission',
        title: 'Campus LAN Upgrade',
        pipeline_status: 'Won',
        publish_date: '2026-01-01',
        closing_date: '2026-01-21T00:00:00Z',
        has_corrigendum: 1
      });
      insertTestTender('agency-submitted', {
        organization: 'higher education commission',
        title: 'Library Solarization',
        pipeline_status: 'Submitted',
        publish_date: '2026-03-01',
        closing_date: '2026-03-11T00:00:00Z'
      });
      insertTestTender('agency-passed', {
        organization: 'Higher Education Commission',
        title: 'Hostel Furniture',
        pipeline_status: 'Passed',
        closing_date: null
      });
      insertTestTender('agency-other', { organization: 'Ministry of IT', pipeline_status: 'Won' });

      const res = await request(app).get('/api/tenders/agency-current/agency-history');
      expect(res.status).toBe(200);
      expect(res.body.organization).toBe('Higher Education Commission (HEC)');
      expect(res.body.normalizedName).toBe('higher education commission');
      expect(res.body.totalTenders).toBe(3);
      expect(res.body.corrigendumCount).toBe(1);
      expect(res.body.corrigendumRate).toBeCloseTo(1 / 3);
      expect(res.body.avgLeadTimeDays).toBe(15); // (20 + 10) / 2; undated tender ignored
      expect(res.body.outcomes).toMatchObject({ Won: 1, Submitted: 1, 'Under Review': 0, Passed: 1 });
      // Newest first: closing date, or first-seen time when undated (the Passed row was inserted just now)
      expect(res.body.recent.map((r: { id: string }) => r.id)).toEqual([
        'agency-passed',
        'agency-submitted',
        'agency-won'
      ]);
      expect(res.body.recent.some((r: { id: string }) => r.id === 'agency-current')).toBe(false);
    });

    it('returns an empty summary for a first-time agency and 404 for a missing tender', async () => {
      insertTestTender('agency-solo', { organization: 'Sindh Coastal Authority' });
      const empty = await request(app).get('/api/tenders/agency-solo/agency-history');
      expect(empty.status).toBe(200);
      expect(empty.body.totalTenders).toBe(0);
      expect(empty.body.avgLeadTimeDays).toBeNull();
      expect(empty.body.recent).toEqual([]);

      const missing = await request(app).get('/api/tenders/does-not-exist/agency-history');
      expect(missing.status).toBe(404);
      expect(missing.body.code).toBe('NOT_FOUND');
    });
  });

  describe('DELETE /api/tenders/:id post-submission protection', () => {
    it('requires a deletion reason for Submitted, Won, and Lost bids, logs it, and still deletes other stages without a body', async () => {
      const logPath = path.join(LOGS_DIR, REMOVAL_LOG_FILE);
      fs.rmSync(logPath, { force: true });

      for (const [id, status] of [
        ['t-del-sub', 'Submitted'],
        ['t-del-won', 'Won'],
        ['t-del-lost', 'Lost']
      ] as const) {
        insertTestTender(id, { pipeline_status: status });

        const missingReason = await request(app).delete(`/api/tenders/${id}`);
        expect(missingReason.status).toBe(400);
        expect(missingReason.body.code).toBe('VALIDATION_ERROR');
        expect(missingReason.body.details?.[0]?.field).toBe('reason');
        expect(getTenderById(id)).toBeTruthy();

        const blankReason = await request(app).delete(`/api/tenders/${id}`).send({ reason: '   ' });
        expect(blankReason.status).toBe(400);
        expect(blankReason.body.code).toBe('VALIDATION_ERROR');
        expect(getTenderById(id)).toBeTruthy();
      }

      const validDelete = await request(app)
        .delete('/api/tenders/t-del-won')
        .send({ reason: 'Duplicate entry from legacy sheet' });
      expect(validDelete.status).toBe(200);
      expect(validDelete.body).toEqual({ success: true, deleted: 1, id: 't-del-won' });
      expect(getTenderById('t-del-won')).toBeNull();

      const logContent = fs.readFileSync(logPath, 'utf8');
      expect(logContent).toContain('\tDuplicate entry from legacy sheet');

      insertTestTender('t-del-inbox', { pipeline_status: 'New Opportunity' });
      const inboxDelete = await request(app).delete('/api/tenders/t-del-inbox');
      expect(inboxDelete.status).toBe(200);
      expect(inboxDelete.body).toEqual({ success: true, deleted: 1, id: 't-del-inbox' });
      expect(getTenderById('t-del-inbox')).toBeNull();
    });
  });
});
