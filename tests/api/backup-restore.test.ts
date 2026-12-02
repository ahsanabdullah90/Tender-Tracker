import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { BACKUPS_DIR, FIRM_VAULT_DIR, PROPOSALS_DIR, DATA_DIR, db, initDatabase } from '../../src/server/db/index.js';
import { createZipArchive, readZipArchive } from '../../src/server/domain/zipArchive.js';

describe('Upgrade 4.1: POST /api/backups/:filename/restore', () => {
  const app = createApp();

  beforeEach(() => {
    // Never the live data folder — the node setup points TENDER_DATA_DIR at a temp dir.
    if (DATA_DIR === path.resolve(__dirname, '..', '..', 'data')) throw new Error('refusing to run on live data');
    initDatabase();
    db.prepare('DELETE FROM tenders').run();
    fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  });

  const insertTender = (id: string, title: string) => {
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url)
       VALUES (?, ?, 'epms_ppra', 'Federal PPRA', ?, 'Ministry of IT', 'https://example.com/t')`
    ).run(id, id, title);
  };

  it('returns 400 for non-zip names and 404 for missing bundles', async () => {
    const bad = await request(app).post('/api/backups/tender_tracker_x.db/restore');
    expect(bad.status).toBe(400);
    const traversal = await request(app).post('/api/backups/..%2F..%2Fevil_bundle.zip/restore');
    expect(traversal.status).toBe(400);
    const missing = await request(app).post('/api/backups/nope_bundle.zip/restore');
    expect(missing.status).toBe(404);
  });

  it('returns 400 and leaves live data untouched for a tampered bundle', async () => {
    insertTender('t-keep', 'Live tender');
    const backup = await request(app).post('/api/backups');
    expect(backup.status).toBe(200);
    const bundleName: string = backup.body.bundle_name;
    const bundlePath = path.resolve(BACKUPS_DIR, bundleName);
    const tampered = readZipArchive(bundlePath).map(e => ({
      archivePath: e.path,
      data: e.path.startsWith('database/') ? Buffer.concat([e.data, Buffer.from('x')]) : e.data
    }));
    createZipArchive(tampered, path.resolve(BACKUPS_DIR, 'tampered_bundle.zip'));

    const res = await request(app).post('/api/backups/tampered_bundle.zip/restore');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/SHA-256/);
    expect(db.prepare('SELECT COUNT(*) AS c FROM tenders').get()).toEqual({ c: 1 });
  });

  it('restores database, Firm Vault and proposals after mutation and keeps a pre_restore safety copy', async () => {
    insertTender('t-original', 'Original tender');
    fs.mkdirSync(path.join(FIRM_VAULT_DIR, 'comp-a'), { recursive: true });
    fs.writeFileSync(path.join(FIRM_VAULT_DIR, 'comp-a', 'profile.pdf'), 'ORIGINAL-VAULT');
    fs.mkdirSync(path.join(PROPOSALS_DIR, 't-original'), { recursive: true });
    fs.writeFileSync(path.join(PROPOSALS_DIR, 't-original', 'draft-WORKING.docx'), 'ORIGINAL-DRAFT');

    const backup = await request(app).post('/api/backups');
    expect(backup.status).toBe(200);
    const bundleName: string = backup.body.bundle_name;
    expect(bundleName).toMatch(/_bundle\.zip$/);

    // Mutate everything after the backup.
    db.prepare('DELETE FROM tenders').run();
    insertTender('t-later', 'Added after backup');
    fs.writeFileSync(path.join(FIRM_VAULT_DIR, 'comp-a', 'profile.pdf'), 'MUTATED');
    fs.writeFileSync(path.join(FIRM_VAULT_DIR, 'comp-a', 'new.pdf'), 'NEW');
    fs.rmSync(path.join(PROPOSALS_DIR, 't-original'), { recursive: true, force: true });

    const res = await request(app).post(`/api/backups/${encodeURIComponent(bundleName)}/restore`);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.safetyBackup).toMatch(/_pre_restore\.db$/);
    expect(res.body.vaultFiles).toBe(1);
    expect(res.body.proposalFiles).toBe(1);

    const ids = (db.prepare('SELECT id FROM tenders ORDER BY id').all() as { id: string }[]).map(r => r.id);
    expect(ids).toEqual(['t-original']);
    expect(fs.readFileSync(path.join(FIRM_VAULT_DIR, 'comp-a', 'profile.pdf'), 'utf8')).toBe('ORIGINAL-VAULT');
    expect(fs.existsSync(path.join(FIRM_VAULT_DIR, 'comp-a', 'new.pdf'))).toBe(false);
    expect(fs.readFileSync(path.join(PROPOSALS_DIR, 't-original', 'draft-WORKING.docx'), 'utf8')).toBe(
      'ORIGINAL-DRAFT'
    );

    // The safety copy captured the mutated state and is listed with the other backups.
    expect(fs.existsSync(path.resolve(BACKUPS_DIR, res.body.safetyBackup))).toBe(true);
    const list = await request(app).get('/api/backups');
    expect(list.body.some((b: { name: string }) => b.name === res.body.safetyBundle)).toBe(true);
    // No staging folders are left behind.
    expect(fs.readdirSync(BACKUPS_DIR).some(f => f.startsWith('.restore-staging'))).toBe(false);
  });

  it('restore-upload validates and restores a base64 bundle', async () => {
    insertTender('t-up', 'Uploaded tender');
    const backup = await request(app).post('/api/backups');
    const zipBytes = fs.readFileSync(path.resolve(BACKUPS_DIR, backup.body.bundle_name));
    db.prepare('DELETE FROM tenders').run();

    const empty = await request(app).post('/api/backups/restore-upload').send({});
    expect(empty.status).toBe(400);
    const junk = await request(app)
      .post('/api/backups/restore-upload')
      .send({ base64Data: Buffer.from('nonsense').toString('base64') });
    expect(junk.status).toBe(400);

    const ok = await request(app)
      .post('/api/backups/restore-upload')
      .send({ base64Data: zipBytes.toString('base64') });
    expect(ok.status).toBe(200);
    expect(db.prepare('SELECT id FROM tenders').all()).toEqual([{ id: 't-up' }]);
  });
});
