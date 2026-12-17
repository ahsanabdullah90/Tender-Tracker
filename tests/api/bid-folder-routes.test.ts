import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../server.js';
import { createManualTender, db, initDatabase } from '../../src/server/db/index.js';
import * as bidFolderFs from '../../src/server/services/bidFolderFs.js';
import { findMarkedFolders } from '../../src/server/services/bidFolderSync.js';

describe('OneDrive bid folder routes', () => {
  const app = createApp();
  let root: string;

  beforeEach(() => {
    initDatabase();
    db.prepare("DELETE FROM app_settings WHERE key LIKE 'bid_folders_%'").run();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-bid-api-'));
    for (const stage of ['To Be Decided', 'Planned', 'In Progress', 'Submitted', 'Closed']) {
      fs.mkdirSync(path.join(root, stage));
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const newTender = () =>
    createManualTender({ title: 'Solarization of Schools', organization: 'PWWF', reference_no: 'PWWF/2026/7' });

  it('is off by default and reports the per-bid status as disabled', async () => {
    const summary = await request(app).get('/api/tenders/bid-folders');
    expect(summary.status).toBe(200);
    expect(summary.body).toMatchObject({ settings: { enabled: false }, folders: 0 });
    expect(summary.body.settings).not.toHaveProperty('inboxSubfolder');
    const tender = newTender();
    expect((await request(app).get(`/api/tenders/${tender.id}/bid-folder`)).body).toMatchObject({
      state: 'disabled'
    });
    expect((await request(app).get('/api/tenders/missing-id/bid-folder')).status).toBe(404);
  });

  it('validates and saves settings', async () => {
    expect((await request(app).put('/api/tenders/bid-folders/settings').send({ enabled: 'yes' })).status).toBe(400);
    const saved = await request(app).put('/api/tenders/bid-folders/settings').send({ enabled: true, root });
    expect(saved.status).toBe(200);
    expect(saved.body.settings).toMatchObject({ enabled: true, root, rootExists: true });
  });

  it('makes the folder when a bid is tracked through the status endpoint, and opens or links folders', async () => {
    await request(app).put('/api/tenders/bid-folders/settings').send({ enabled: true, root });
    const tender = newTender();
    expect((await request(app).patch(`/api/tenders/${tender.id}/status`).send({ status: 'Under Review' })).status).toBe(
      200
    );
    // Folder work runs in the background; the sync endpoint waits for queued work.
    const synced = await request(app).post('/api/tenders/bid-folders/sync');
    expect(synced.body).toMatchObject({ folders: 1, errors: [] });
    const folder = findMarkedFolders(root).get(tender.id);
    expect(folder).toBe(path.join(root, 'To Be Decided', 'Solarization of Schools (PWWF-2026-7)'));
    expect((await request(app).get(`/api/tenders/${tender.id}/bid-folder`)).body).toMatchObject({
      state: 'ok',
      path: folder
    });

    const other = newTender();
    expect((await request(app).post(`/api/tenders/${other.id}/bid-folder/open`)).status).toBe(404);
    const candidates = await request(app).get(`/api/tenders/${other.id}/bid-folder/candidates`);
    expect(candidates.body.folders).toEqual([expect.objectContaining({ path: folder, stage: 'To Be Decided' })]);
    // Another listing of the same opportunity joins the existing folder.
    const joined = await request(app).post(`/api/tenders/${other.id}/bid-folder/link`).send({ path: folder });
    expect(joined.body).toMatchObject({ state: 'ok', path: folder });
    expect(findMarkedFolders(root).get(other.id)).toBe(folder);
    const outside = await request(app).post(`/api/tenders/${other.id}/bid-folder/link`).send({ path: os.tmpdir() });
    expect(outside.status).toBe(400);
    expect((await request(app).post(`/api/tenders/${other.id}/bid-folder/link`).send({})).status).toBe(400);
  });

  it('makes a folder on request for a bid tracked before the feature', async () => {
    const tender = newTender();
    await request(app).patch(`/api/tenders/${tender.id}/status`).send({ status: 'Preparing Bid' });
    await request(app).put('/api/tenders/bid-folders/settings').send({ enabled: true, root });
    await request(app).post('/api/tenders/bid-folders/sync');
    expect((await request(app).get(`/api/tenders/${tender.id}/bid-folder`)).body).toMatchObject({ state: 'none' });
    const made = await request(app).post(`/api/tenders/${tender.id}/bid-folder`);
    expect(made.body).toMatchObject({ state: 'ok' });
    expect(findMarkedFolders(root).has(tender.id)).toBe(true);
  });

  it('browses safely, opens only the saved Opportunities folder (G-8), and creates missing stage folders on request', async () => {
    // Test fallback for browse never hangs
    const fallback = await request(app).post('/api/tenders/bid-folders/browse').expect(200);
    expect(fallback.body).toEqual({ path: null, cancelled: true, unsupported: true });

    const pickSpy = vi.spyOn(bidFolderFs, 'pickFolderInDialog').mockResolvedValueOnce({ path: root, cancelled: false });
    const picked = await request(app).post('/api/tenders/bid-folders/browse').expect(200);
    expect(picked.body).toEqual({ path: root, cancelled: false });
    expect(pickSpy).toHaveBeenCalledTimes(1);

    // Save a fresh empty folder (no stage folders yet)
    const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-bid-empty-'));
    try {
      const saved = await request(app).put('/api/tenders/bid-folders/settings').send({ root: emptyRoot }).expect(200);
      expect(saved.body.settings.missingStageFolders).toEqual([
        'To Be Decided',
        'Planned',
        'In Progress',
        'Submitted',
        'Closed'
      ]);

      // G-8: open-root ignores any path in request body and opens only the saved root
      const openSpy = vi.spyOn(bidFolderFs, 'openInExplorer').mockImplementation(() => {});
      const opened = await request(app)
        .post('/api/tenders/bid-folders/open-root')
        .send({ path: os.tmpdir() })
        .expect(200);
      expect(opened.body).toEqual({ success: true, path: emptyRoot });
      expect(openSpy).toHaveBeenCalledWith(emptyRoot);

      // Explicit click creates missing stage folders (respecting legacy Applied if present)
      fs.mkdirSync(path.join(emptyRoot, 'Applied'));
      const created = await request(app).post('/api/tenders/bid-folders/create-stage-folders').expect(200);
      expect(created.body.created).toEqual(['To Be Decided', 'Planned', 'In Progress', 'Closed']);
      expect(created.body.settings.missingStageFolders).toEqual([]);
      expect(fs.existsSync(path.join(emptyRoot, 'To Be Decided'))).toBe(true);
      expect(fs.existsSync(path.join(emptyRoot, 'Submitted'))).toBe(false);

      // Missing root on disk returns 404 for open-root and create-stage-folders
      const missingPath = path.join(emptyRoot, 'does-not-exist');
      await request(app).put('/api/tenders/bid-folders/settings').send({ root: missingPath }).expect(200);
      await request(app).post('/api/tenders/bid-folders/open-root').expect(404);
      await request(app).post('/api/tenders/bid-folders/create-stage-folders').expect(404);
    } finally {
      fs.rmSync(emptyRoot, { recursive: true, force: true });
    }
  });
});
