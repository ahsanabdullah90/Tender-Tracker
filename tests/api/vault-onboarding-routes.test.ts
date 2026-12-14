import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { db, initDatabase, upsertCompany } from '../../src/server/db/index.js';
import { createRuntimeContext } from '../../src/server/runtime/context.js';

describe('Phase 1A Firm Vault readiness & bulk import API routes', () => {
  const app = createApp(createRuntimeContext());
  const tempDirs: string[] = [];

  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM knowledge_cards').run();
    db.prepare('DELETE FROM knowledge_base_chunks').run();
    db.prepare('DELETE FROM knowledge_base_items').run();
    db.prepare('DELETE FROM companies').run();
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

    const okRes = await request(app).post('/api/vault/import-folder').send({ folderPath: dir, companyId: comp.id });
    expect(okRes.status).toBe(200);
    expect(okRes.body.success).toBe(true);
    expect(okRes.body.importedFiles).toBe(1);
  });
});
