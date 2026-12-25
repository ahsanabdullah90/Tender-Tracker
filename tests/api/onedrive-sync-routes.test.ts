import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../server.js';
import { db, initDatabase } from '../../src/server/db/index.js';
import { createRuntimeContext } from '../../src/server/runtime/context.js';
import * as bidFolderFs from '../../src/server/services/bidFolderFs.js';
import { SYNC_MANIFEST_FILENAME } from '../../src/server/services/onedriveSync.js';

describe('OneDrive machine sync API routes', () => {
  let oneDriveTmp: string;
  let origOneDrive: string | undefined;

  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM tenders').run();
    db.prepare("DELETE FROM app_settings WHERE key = 'sync_dir'").run();
    origOneDrive = process.env.OneDrive;
    oneDriveTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-sync-api-'));
    fs.mkdirSync(path.join(oneDriveTmp, 'DNK Work'), { recursive: true });
    process.env.OneDrive = oneDriveTmp;
  });

  afterEach(() => {
    vi.restoreAllMocks();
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
    await request(app).patch('/api/tenders/t-sync-api-1/notes').send({ notes: 'Call the client' }).expect(200);

    const conflict = await request(app).post('/api/sync/onedrive/pull').send({}).expect(409);
    expect(conflict.body.needsConfirmation).toBe(true);
    expect(announceSpy).not.toHaveBeenCalled();

    const pulled = await request(app).post('/api/sync/onedrive/pull').send({ force: true }).expect(200);
    expect(pulled.body.success).toBe(true);
    expect(announceSpy).toHaveBeenCalledTimes(1);
  });

  it('asks before replacing a snapshot from another PC (409 SYNC_REMOTE_NEWER) and pushes when forced', async () => {
    const app = createApp(createRuntimeContext());
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, pipeline_status, ingestion_status)
       VALUES ('t-sync-api-2', 't-sync-api-2', 'sppra', 'SPPRA', 'API Sync Tender 2', 'FDE', 'https://example.com/api2', 'New Opportunity', 'ready')`
    ).run();
    await request(app).post('/api/sync/onedrive/push').expect(200);

    const manifestPath = path.join(oneDriveTmp, 'DNK Work', 'Tender Tracker Sync', SYNC_MANIFEST_FILENAME);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({
        ...manifest,
        machineId: 'other-pc',
        hostname: 'OTHER-PC',
        publishedAt: '2099-01-01T00:00:00.000Z'
      })
    );

    const status = await request(app).get('/api/sync/onedrive/status').expect(200);
    expect(status.body.pushWouldReplaceNewer).toBe(true);
    expect(status.body.bidFoldersOnOtherPc).toBeNull();

    // F-9: the other PC runs bid folders, so turning them on here needs a confirmation
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({ ...JSON.parse(fs.readFileSync(manifestPath, 'utf8')), bidFoldersEnabled: true })
    );
    const root = path.join(oneDriveTmp, 'DNK Work', 'Opportunities');
    const blocked = await request(app)
      .put('/api/tenders/bid-folders/settings')
      .send({ enabled: true, root })
      .expect(409);
    expect(blocked.body.code).toBe('BID_FOLDERS_ON_OTHER_PC');
    const allowed = await request(app)
      .put('/api/tenders/bid-folders/settings')
      .send({ enabled: true, root, confirmOtherPc: true });
    expect(allowed.status).toBe(200);
    await request(app).put('/api/tenders/bid-folders/settings').send({ enabled: false });

    const refused = await request(app).post('/api/sync/onedrive/push').send({}).expect(409);
    expect(refused.body.code).toBe('SYNC_REMOTE_NEWER');
    expect(refused.body.needsConfirmation).toBe(true);
    expect(JSON.parse(fs.readFileSync(manifestPath, 'utf8')).machineId).toBe('other-pc');

    const forced = await request(app).post('/api/sync/onedrive/push').send({ force: true }).expect(200);
    expect(forced.body.success).toBe(true);
    expect(JSON.parse(fs.readFileSync(manifestPath, 'utf8')).machineId).not.toBe('other-pc');
  });

  it('returns 400 when pushing an empty database (0 tenders)', async () => {
    const app = createApp(createRuntimeContext());
    const res = await request(app).post('/api/sync/onedrive/push').send({}).expect(400);
    expect(res.body.error?.message || res.body.message).toMatch(/0 tenders/i);
  });

  it('supports editable machine-local syncDir, browse, and safe open-folder (G-8)', async () => {
    const app = createApp(createRuntimeContext());
    const customSyncDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-custom-sync-'));
    try {
      // Browse fallback
      const fallback = await request(app).post('/api/sync/onedrive/browse').expect(200);
      expect(fallback.body).toEqual({ path: null, cancelled: true, unsupported: true });

      vi.spyOn(bidFolderFs, 'pickFolderInDialog').mockResolvedValueOnce({ path: customSyncDir, cancelled: false });
      const picked = await request(app).post('/api/sync/onedrive/browse').expect(200);
      expect(picked.body).toEqual({ path: customSyncDir, cancelled: false });

      // Update syncDir via PUT /api/sync/onedrive/settings
      const updated = await request(app)
        .put('/api/sync/onedrive/settings')
        .send({ syncDir: customSyncDir })
        .expect(200);
      expect(updated.body.syncDir).toBe(path.resolve(customSyncDir));
      expect(updated.body.syncDirExists).toBe(true);

      // G-8: open-folder opens ONLY the saved syncDir, ignoring any body path
      const openSpy = vi.spyOn(bidFolderFs, 'openInExplorer').mockImplementation(() => {});
      const opened = await request(app).post('/api/sync/onedrive/open-folder').send({ path: os.tmpdir() }).expect(200);
      expect(opened.body).toEqual({ success: true, path: path.resolve(customSyncDir) });
      expect(openSpy).toHaveBeenCalledWith(path.resolve(customSyncDir));

      // Push and Pull preserve this PC's machine-local sync_dir
      db.prepare(
        `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, pipeline_status, ingestion_status)
         VALUES ('t-sync-custom-1', 't-sync-custom-1', 'sppra', 'SPPRA', 'Custom Sync Tender', 'FDE', 'https://example.com/c1', 'New Opportunity', 'ready')`
      ).run();
      await request(app).post('/api/sync/onedrive/push').expect(200);
      expect(fs.existsSync(path.join(customSyncDir, SYNC_MANIFEST_FILENAME))).toBe(true);
      const pulled = await request(app).post('/api/sync/onedrive/pull').send({ force: true }).expect(200);
      expect(pulled.body.status.syncDir).toBe(path.resolve(customSyncDir));

      // Reset syncDir to empty string falls back to default OneDrive folder
      const reset = await request(app).put('/api/sync/onedrive/settings').send({ syncDir: '' }).expect(200);
      expect(reset.body.syncDir).toBe(path.join(oneDriveTmp, 'DNK Work', 'Tender Tracker Sync'));
      expect(reset.body.syncDirExists).toBe(false);

      // open-folder returns 404 when the resolved sync folder does not exist on disk yet
      await request(app).post('/api/sync/onedrive/open-folder').expect(404);
    } finally {
      fs.rmSync(customSyncDir, { recursive: true, force: true });
    }
  });
});
