import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { db, initDatabase, upsertCompany } from '../../src/server/db/index.js';
import { createRuntimeContext } from '../../src/server/runtime/context.js';
import { resetVaultImportJobForTests } from '../../src/server/runtime/vaultImportJob.js';
import { pktDateFromNow } from '../setup/dates.js';

describe('Phase 1A Firm Vault readiness & bulk import API routes', () => {
  const app = createApp(createRuntimeContext());
  const tempDirs: string[] = [];

  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM knowledge_cards').run();
    db.prepare('DELETE FROM knowledge_base_chunks').run();
    db.prepare('DELETE FROM knowledge_base_items').run();
    db.prepare('DELETE FROM companies').run();
    resetVaultImportJobForTests();
  });

  afterEach(() => {
    for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true });
    tempDirs.length = 0;
  });

  it('serves GET /api/vault/readiness and POST /api/vault/import-folder', async () => {
    const comp = upsertCompany({
      legal_name: 'DNK Education Services',
      short_name: 'DNK',
      ntn: '1234567-8',
      registered_address: 'Islamabad',
      authorized_signatory_name: 'Nadeem Kiani'
    });

    const readyRes = await request(app).get('/api/vault/readiness');
    expect(readyRes.status).toBe(200);
    expect(readyRes.body.totalPillars).toBe(5);
    expect(readyRes.body.readyCount).toBe(1);

    const badRes = await request(app)
      .post('/api/vault/import-folder')
      .send({ folderPath: 'C:\\path-that-definitely-does-not-exist-xyz', companyId: comp.id });
    expect(badRes.status).toBe(400);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-vault-api-'));
    tempDirs.push(dir);
    fs.writeFileSync(path.join(dir, 'SECP_Certificate.txt'), 'SECP Incorporation No: 0099881');

    const previewRes = await request(app)
      .post('/api/vault/import-folder/preview')
      .send({ folderPath: dir, companyId: comp.id });
    expect(previewRes.status).toBe(200);
    expect(previewRes.body).toMatchObject({ supportedFiles: 1, newFiles: 1, willImport: 1, perRunCap: 50 });
    expect((await request(app).post('/api/vault/import-folder/preview').send({ folderPath: 'relative' })).status).toBe(
      400
    );

    const okRes = await request(app).post('/api/vault/import-folder').send({ folderPath: dir, companyId: comp.id });
    expect(okRes.status).toBe(202);
    expect(okRes.body.success).toBe(true);
    expect(okRes.body.job.status).toBe('running');

    let status = await request(app).get('/api/vault/import-folder/status');
    for (let i = 0; i < 300 && status.body.status === 'running'; i++) {
      await new Promise(r => setTimeout(r, 10));
      status = await request(app).get('/api/vault/import-folder/status');
    }
    expect(status.body.status).toBe('done');
    expect(status.body.importedFiles).toBe(1);
    expect(status.body.result.cancelled).toBe(false);

    const cancelRes = await request(app).post('/api/vault/import-folder/cancel');
    expect(cancelRes.body.cancelled).toBe(false); // nothing is running any more
  });

  it('serves GET /api/vault/expiry-warnings with optional ?days= validation', async () => {
    upsertCompany({
      legal_name: 'DNK Education Services',
      short_name: 'DNK',
      firm_role: 'own_primary',
      registrations: [
        { id: 'r-exp', authorityKey: 'pec', authorityLabel: 'PEC', regNo: 'PEC-1', validUntil: pktDateFromNow(-3) },
        { id: 'r-soon', authorityKey: 'pra', authorityLabel: 'PRA', regNo: 'PRA-2', validUntil: pktDateFromNow(20) },
        { id: 'r-later', authorityKey: 'srb', authorityLabel: 'SRB', regNo: 'SRB-3', validUntil: pktDateFromNow(90) },
        { id: 'r-bad', authorityKey: 'iso', authorityLabel: 'ISO', regNo: 'ISO-4', validUntil: 'invalid' }
      ]
    });

    const defRes = await request(app).get('/api/vault/expiry-warnings');
    expect(defRes.status).toBe(200);
    expect(defRes.body.expiredCount).toBe(1);
    expect(defRes.body.expiringSoonCount).toBe(1);
    expect(defRes.body.warnings.map((w: { registrationId: string }) => w.registrationId)).toEqual(['r-exp', 'r-soon']);

    const wideRes = await request(app).get('/api/vault/expiry-warnings?days=120');
    expect(wideRes.status).toBe(200);
    expect(wideRes.body.expiringSoonCount).toBe(2);

    const badRes = await request(app).get('/api/vault/expiry-warnings?days=999');
    expect(badRes.status).toBe(400);
  });
});
