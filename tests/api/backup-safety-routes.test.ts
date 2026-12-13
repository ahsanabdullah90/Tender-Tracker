import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { BACKUPS_DIR, SAFETY_DIR, createSafetyBackup, db, initDatabase } from '../../src/server/db/index.js';

describe('safety copy endpoints (/api/backups/safety/...)', () => {
  const app = createApp();

  beforeEach(() => {
    initDatabase();
    fs.rmSync(SAFETY_DIR, { recursive: true, force: true });
    fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  });

  it('lists safety copies with their kind, and storage carries the backup status', async () => {
    const made = createSafetyBackup('api check', db);
    const list = await request(app).get('/api/backups');
    expect(list.body.find((b: { name: string }) => b.name === made.name)).toMatchObject({ kind: 'safety' });
    const storage = await request(app).get('/api/storage');
    expect(storage.body.backup_status).toHaveProperty('offsite');
    expect(storage.body.backup_status).toHaveProperty('lastVacuumAt');
  });

  it('downloads and deletes a safety copy, 404 once it is gone', async () => {
    const made = createSafetyBackup('delete me', db);
    const download = await request(app).get(`/api/backups/safety/${encodeURIComponent(made.name)}/download`);
    expect(download.status).toBe(200);
    const del = await request(app).delete(`/api/backups/safety/${encodeURIComponent(made.name)}`);
    expect(del.status).toBe(200);
    expect(fs.existsSync(made.path)).toBe(false);
    const again = await request(app).delete(`/api/backups/safety/${encodeURIComponent(made.name)}`);
    expect(again.status).toBe(404);
  });

  it('rejects traversal and non-zip names on delete, download and restore, and never deletes outside safety/', async () => {
    const outside = path.resolve(BACKUPS_DIR, 'tender_tracker_20261201_bundle.zip');
    fs.writeFileSync(outside, 'keep');
    const bad = [
      '..%2Ftender_tracker_20261201_bundle.zip',
      '..%5Ctender_tracker_20261201_bundle.zip',
      '%2e%2e',
      'x.db',
      'a%2Fb.zip',
      'C%3Ax.zip'
    ];
    for (const name of bad) {
      expect((await request(app).delete(`/api/backups/safety/${name}`)).status).toBe(400);
      expect((await request(app).get(`/api/backups/safety/${name}/download`)).status).toBe(400);
      expect((await request(app).post(`/api/backups/safety/${name}/restore`)).status).toBe(400);
    }
    expect(fs.existsSync(outside)).toBe(true);
    // A real top-level backup name is not reachable through the safety routes.
    expect((await request(app).delete('/api/backups/safety/tender_tracker_20261201_bundle.zip')).status).toBe(404);
    expect(fs.existsSync(outside)).toBe(true);
  });

  it('restores a safety copy through the API', async () => {
    db.prepare('DELETE FROM tenders').run();
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url)
       VALUES ('t-safe', 't-safe', 'epms_ppra', 'Federal PPRA', 'Safe tender', 'Org', 'https://example.com/t')`
    ).run();
    const made = createSafetyBackup('restore me', db);
    db.prepare('DELETE FROM tenders').run();
    const res = await request(app).post(`/api/backups/safety/${encodeURIComponent(made.name)}/restore`);
    expect(res.status).toBe(200);
    expect(db.prepare('SELECT id FROM tenders').all()).toEqual([{ id: 't-safe' }]);
  });
});
