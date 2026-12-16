import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { db, enqueueDocumentJobs, initDatabase } from '../../src/server/db/index.js';
import { resetBackgroundActivityForTests } from '../../src/server/runtime/backgroundTasksService.js';
import type { BackgroundTasksDashboardSnapshot } from '../../src/shared/backgroundTasks.js';

const TENDER_ID = 't-bg-tasks-route-1';

describe('Background tasks routes', () => {
  const app = createApp();

  beforeEach(() => {
    initDatabase();
    resetBackgroundActivityForTests();
    db.prepare('DELETE FROM document_ingest_jobs WHERE tender_id = ?').run(TENDER_ID);
    db.prepare('DELETE FROM tenders WHERE id = ?').run(TENDER_ID);
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url, pipeline_status, ingestion_status)
       VALUES (?, ?, 'Solar Grid Feasibility', 'Energy Dept', 'ppra', 'PPRA', 'https://example.com/t1', 'New Opportunity', 'ready')`
    ).run(TENDER_ID, TENDER_ID);
  });

  afterEach(() => {
    db.prepare('DELETE FROM document_ingest_jobs WHERE tender_id = ?').run(TENDER_ID);
    db.prepare('DELETE FROM tenders WHERE id = ?').run(TENDER_ID);
    resetBackgroundActivityForTests();
  });

  it('GET /api/system/tasks returns all 10 subsystem snapshots and document queue details', async () => {
    enqueueDocumentJobs(TENDER_ID, [{ url: 'https://example.com/rfp.pdf', label: 'RFP Document' }]);

    const res = await request(app).get('/api/system/tasks').expect(200);
    const body = res.body as BackgroundTasksDashboardSnapshot;

    expect(body.generatedAt).toBeTruthy();
    expect(body.tasks).toHaveLength(10);
    expect(body.tasks.map(t => t.id)).toEqual([
      'portal_scan',
      'document_queue',
      'tender_summaries',
      'tender_fit',
      'eligibility_check',
      'embedding_backfill',
      'bid_folders',
      'vault_import',
      'alerts_background',
      'maintenance'
    ]);
    expect(body.activeDocumentJobs.some(j => j.tender_id === TENDER_ID)).toBe(true);
    expect(body.summary.queuedItemsCount).toBeGreaterThanOrEqual(1);
  });

  it('POST /api/system/tasks/:taskId/run rejects unknown or non-runnable tasks with 400 VALIDATION_ERROR', async () => {
    const resNonRunnable = await request(app).post('/api/system/tasks/portal_scan/run').expect(400);
    expect(resNonRunnable.body.code).toBe('VALIDATION_ERROR');

    const resUnknown = await request(app).post('/api/system/tasks/nonexistent/run').expect(400);
    expect(resUnknown.body.code).toBe('VALIDATION_ERROR');
  });

  it('POST /api/system/tasks/:taskId/cancel only accepts cancellable tasks and reports an idle import', async () => {
    const bad = await request(app).post('/api/system/tasks/portal_scan/cancel').expect(400);
    expect(bad.body.code).toBe('VALIDATION_ERROR');
    const idle = await request(app).post('/api/system/tasks/vault_import/cancel').expect(200);
    expect(idle.body.cancelled).toBe(false);
    const card = (idle.body.snapshot as BackgroundTasksDashboardSnapshot).tasks.find(t => t.id === 'vault_import');
    expect(card?.canCancel).toBe(false);
  });

  it('POST /api/system/tasks/maintenance/run triggers maintenance and records recent activity', async () => {
    const res = await request(app).post('/api/system/tasks/maintenance/run').expect(200);
    expect(res.body.success).toBe(true);
    expect(res.body.started).toBe(true);

    const snapshot = res.body.snapshot as BackgroundTasksDashboardSnapshot;
    expect(snapshot.recentActivity.length).toBeGreaterThanOrEqual(1);
    expect(snapshot.recentActivity[0].taskId).toBe('maintenance');
  });
});
