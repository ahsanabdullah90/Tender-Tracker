import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../server.js';
import { db, initDatabase } from '../../src/server/db/index.js';
import { createRuntimeContext } from '../../src/server/runtime/context.js';
import { SYNC_MANIFEST_FILENAME } from '../../src/server/services/onedriveSync.js';

describe('OneDrive machine sync API routes', () => {
  let oneDriveTmp: string;
  let origOneDrive: string | undefined;

  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM tenders').run();
    origOneDrive = process.env.OneDrive;
    oneDriveTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-sync-api-'));
    fs.mkdirSync(path.join(oneDriveTmp, 'DNK Work'), { recursive: true });
    process.env.OneDrive = oneDriveTmp;
  });

  afterEach(() => {
    if (origOneDrive === undefined) delete process.env.OneDrive;
    else process.env.OneDrive = origOneDrive;
    fs.rmSync(oneDriveTmp, { recursive: true, force: true });
  });

  it('supports GET status, PUT settings, POST push, 409 pull confirmation, and forced pull with data_restored', async () => {
    const ctx = createRuntimeContext();
    const announceSpy = vi.spyOn(ctx.scanState, 'announceDataRestored');
    const app = createApp(ctx);

    const s0 = await request(app).get('/api/sync/onedrive/status').expect(200);
    expect(s0.body.available).toBe(true);
    expect(s0.body.autoPushOnScan).toBe(false);

    const s1 = await request(app).put('/api/sync/onedrive/settings').send({ autoPushOnScan: true }).expect(200);
    expect(s1.body.autoPushOnScan).toBe(true);

    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, pipeline_status, ingestion_status)
       VALUES ('t-sync-api-1', 't-sync-api-1', 'sppra', 'SPPRA', 'API Sync Tender', 'FDE', 'https://example.com/api', 'New Opportunity', 'ready')`
    ).run();

    const pushed = await request(app).post('/api/sync/onedrive/push').expect(200);
    expect(pushed.body.success).toBe(true);
    expect(pushed.body.manifest.tenderCount).toBe(1);
    expect(fs.existsSync(path.join(oneDriveTmp, 'DNK Work', 'Tender Tracker Sync', SYNC_MANIFEST_FILENAME))).toBe(true);

    // Modify local DB after push so localChangesSinceSync triggers 409 confirmation
    db.prepare("UPDATE tenders SET updated_at = '2099-01-01T00:00:00.000Z' WHERE id = 't-sync-api-1'").run();

    const conflict = await request(app).post('/api/sync/onedrive/pull').send({}).expect(409);
    expect(conflict.body.needsConfirmation).toBe(true);
    expect(announceSpy).not.toHaveBeenCalled();

    const pulled = await request(app).post('/api/sync/onedrive/pull').send({ force: true }).expect(200);
    expect(pulled.body.success).toBe(true);
    expect(announceSpy).toHaveBeenCalledTimes(1);
  });
});
