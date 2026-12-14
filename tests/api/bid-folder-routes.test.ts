import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { createManualTender, db, initDatabase } from '../../src/server/db/index.js';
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
});
