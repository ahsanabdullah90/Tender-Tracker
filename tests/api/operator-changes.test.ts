import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import {
  assignTenderToProfiles,
  db,
  getDefaultProfileId,
  getSyncSnapshotStats,
  initDatabase,
  setAppSetting,
  startOperatorChangeTracking
} from '../../src/server/db/index.js';
import { trackOperatorChanges } from '../../src/server/routes/operatorChangeTracker.js';
import { createRuntimeContext } from '../../src/server/runtime/context.js';
import { SYNC_MANIFEST_FILENAME } from '../../src/server/services/onedriveSync.js';

const ID = 't-operator-change';

describe('UP-9b: only operator actions are local changes for OneDrive sync', () => {
  const app = createApp(createRuntimeContext());
  let dir = '';

  const status = async () => (await request(app).get('/api/sync/onedrive/status').expect(200)).body;

  /** The snapshot in OneDrive becomes a newer one from the other PC. */
  const otherPcPushes = () => {
    const file = path.join(dir, SYNC_MANIFEST_FILENAME);
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    const publishedAt = new Date(Date.now() + 60_000).toISOString();
    fs.writeFileSync(file, JSON.stringify({ ...manifest, machineId: 'other-pc', hostname: 'OTHER-PC', publishedAt }));
  };

  /** What the app does by itself: a scan refreshes the listing and every matched profile's row. */
  const appsOwnWork = () => {
    db.prepare('UPDATE tenders SET updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(ID);
    assignTenderToProfiles(ID, [
      { profileId: getDefaultProfileId(), matchedTracks: ['t'], matchedKeywords: ['k'], matchScore: 70 }
    ]);
  };

  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM tenders').run();
    db.prepare("DELETE FROM app_settings WHERE key LIKE 'sync\\_%' ESCAPE '\\'").run();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-operator-changes-'));
    setAppSetting('sync_dir', dir);
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, pipeline_status, ingestion_status)
       VALUES (?, ?, 'sppra', 'SPPRA', 'Assessment services', 'Example Dept', 'https://example.com/o', 'New Opportunity', 'ready')`
    ).run(ID, ID);
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('never reports "both changed" on an untouched PC, whatever the app does by itself', async () => {
    await request(app).post('/api/sync/onedrive/push').expect(200);
    appsOwnWork();
    // Looking at a tender, claiming the tray notice and testing things change nothing the other PC could lose.
    await request(app).patch(`/api/tenders/${ID}/viewed`).send({ viewed: true }).expect(200);
    await request(app).post('/api/health/notice/claim').expect(200);
    otherPcPushes();
    expect(await status()).toMatchObject({
      updateAvailable: true,
      localChangesSinceSync: false,
      bothChanged: false
    });
  });

  it('reports stage, star and note changes, and a Push clears them', async () => {
    for (const change of [
      () => request(app).patch(`/api/tenders/${ID}/status`).send({ status: 'Planned' }),
      () => request(app).patch(`/api/tenders/${ID}/bookmark`),
      () => request(app).patch(`/api/tenders/${ID}/notes`).send({ notes: 'Call the client' })
    ]) {
      await request(app).post('/api/sync/onedrive/push').send({ force: true }).expect(200);
      expect((await status()).localChangesSinceSync).toBe(false);
      await change().expect(200);
      expect((await status()).localChangesSinceSync).toBe(true);
    }
    otherPcPushes();
    expect((await status()).bothChanged).toBe(true);
  });

  it('ignores a request that was refused', async () => {
    await request(app).post('/api/sync/onedrive/push').expect(200);
    await request(app).patch('/api/tenders/no-such-tender/notes').send({ notes: 'x' }).expect(404);
    expect((await status()).localChangesSinceSync).toBe(false);
  });

  it('records a change when the page is closed before the answer comes back', async () => {
    let received = () => {};
    let closed = () => {};
    const gotIt = new Promise<void>(resolve => (received = resolve));
    const gone = new Promise<void>(resolve => (closed = resolve));
    const slow = express();
    slow.use(trackOperatorChanges());
    slow.post('/drafts', (_req, res) => {
      res.on('close', () => closed());
      received();
    });
    const server = slow.listen(0);
    try {
      const { port } = server.address() as AddressInfo;
      const dropped = http.request({ port, method: 'POST', path: '/drafts' });
      dropped.on('error', () => {});
      dropped.end();
      await gotIt;
      dropped.destroy();
      await gone;
      expect(getSyncSnapshotStats().latestLocalWriteAt).not.toBeNull();
    } finally {
      server.close();
    }
  });

  it('keeps the warning once for work done before the update', () => {
    db.prepare("DELETE FROM app_settings WHERE key = 'sync_change_tracking'").run();
    setAppSetting('sync_last_push_at', '2020-01-01T00:00:00.000Z');
    startOperatorChangeTracking();
    expect(getSyncSnapshotStats().latestLocalWriteAt).not.toBeNull();

    // Only once: the app's later work never records a change.
    db.prepare("DELETE FROM app_settings WHERE key = 'sync_local_last_changed_at'").run();
    appsOwnWork();
    startOperatorChangeTracking();
    expect(getSyncSnapshotStats().latestLocalWriteAt).toBeNull();
  });
});
