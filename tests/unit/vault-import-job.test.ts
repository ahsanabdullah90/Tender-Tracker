import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, initDatabase, listKnowledgeItems, upsertCompany } from '../../src/server/db/index.js';
import {
  VAULT_IMPORT_FILE_CAP,
  VaultImportError,
  importVaultFolder,
  previewVaultFolder
} from '../../src/server/services/vaultBulkImport.js';
import {
  cancelVaultImportJob,
  getVaultImportJobState,
  resetVaultImportJobForTests,
  startVaultImportJob
} from '../../src/server/runtime/vaultImportJob.js';

/** F-8 and D6-3: the folder import checks first, takes at most one capped batch per run, and can be cancelled. */
describe('Firm Vault folder import as a background task', () => {
  const tempDirs: string[] = [];
  const makeFolder = (files: number) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-vault-job-'));
    tempDirs.push(dir);
    for (let i = 0; i < files; i++) fs.writeFileSync(path.join(dir, `Note_${i}.txt`), `Company note number ${i}`);
    return dir;
  };
  const waitUntil = async (check: () => boolean) => {
    for (let i = 0; i < 400 && !check(); i++) await new Promise(r => setTimeout(r, 10));
    expect(check()).toBe(true);
  };

  beforeEach(() => {
    initDatabase();
    for (const t of ['knowledge_cards', 'knowledge_base_chunks', 'knowledge_base_items', 'companies'])
      db.prepare(`DELETE FROM ${t}`).run();
    resetVaultImportJobForTests();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true });
    tempDirs.length = 0;
  });

  it('tells the operator when OneDrive is missing instead of calling the path "not absolute" (D6-3)', () => {
    vi.stubEnv('OneDrive', '');
    vi.stubEnv('OneDriveConsumer', '');
    vi.stubEnv('OneDriveCommercial', '');
    upsertCompany({ legal_name: 'DNK Education Services', short_name: 'DNK' });
    expect(() => previewVaultFolder({})).toThrow(/OneDrive was not found on this PC/);
    expect(() => previewVaultFolder({ folderPath: 'relative\\folder' })).toThrow(/not a full folder path/);
  });

  it('previews file counts, the per-run cap and the AI estimate without importing anything', () => {
    const comp = upsertCompany({ legal_name: 'DNK Education Services', short_name: 'DNK' });
    const dir = makeFolder(VAULT_IMPORT_FILE_CAP + 5);
    fs.writeFileSync(path.join(dir, 'Empty.txt'), '');
    const preview = previewVaultFolder({ folderPath: dir, companyId: comp.id });
    expect(preview.supportedFiles).toBe(VAULT_IMPORT_FILE_CAP + 6);
    expect(preview.unreadable).toBe(1);
    expect(preview.newFiles).toBe(VAULT_IMPORT_FILE_CAP + 5);
    expect(preview.willImport).toBe(VAULT_IMPORT_FILE_CAP);
    expect(preview.remainingAfterRun).toBe(5);
    expect(preview.estimatedAiCalls === 0 || preview.estimatedAiCalls === VAULT_IMPORT_FILE_CAP).toBe(true);
    expect(listKnowledgeItems(comp.id)).toHaveLength(0);
  });

  it('imports at most the per-run cap and reports what is left for another run', async () => {
    const comp = upsertCompany({ legal_name: 'DNK Education Services', short_name: 'DNK' });
    const dir = makeFolder(VAULT_IMPORT_FILE_CAP + 3);
    const first = await importVaultFolder({ folderPath: dir, companyId: comp.id });
    expect(first.importedFiles).toBe(VAULT_IMPORT_FILE_CAP);
    expect(first.remainingFiles).toBe(3);
    const second = await importVaultFolder({ folderPath: dir, companyId: comp.id });
    expect(second.importedFiles).toBe(3);
    expect(second.skippedExisting).toBe(VAULT_IMPORT_FILE_CAP);
    expect(second.remainingFiles).toBe(0);
  });

  it('runs in the background with progress, finishes, and refuses a second start while running', async () => {
    const comp = upsertCompany({ legal_name: 'DNK Education Services', short_name: 'DNK' });
    const dir = makeFolder(6);
    const outcomes: string[] = [];
    const started = startVaultImportJob({ folderPath: dir, companyId: comp.id }, o => outcomes.push(o.level));
    expect(started.status).toBe('running');
    expect(() => startVaultImportJob({ folderPath: dir, companyId: comp.id })).toThrow(VaultImportError);
    await waitUntil(() => getVaultImportJobState().status === 'done');
    const done = getVaultImportJobState();
    expect(done.processed).toBe(6);
    expect(done.importedFiles).toBe(6);
    expect(done.result?.cancelled).toBe(false);
    expect(outcomes).toEqual(['success']);
  });

  it('stops after the current file when cancelled and leaves the rest for a later run', async () => {
    const comp = upsertCompany({ legal_name: 'DNK Education Services', short_name: 'DNK' });
    const dir = makeFolder(30);
    const outcomes: string[] = [];
    startVaultImportJob({ folderPath: dir, companyId: comp.id }, o => outcomes.push(o.level));
    expect(cancelVaultImportJob()).toBe(true);
    expect(getVaultImportJobState().status).toBe('cancelling');
    await waitUntil(() => getVaultImportJobState().status === 'cancelled');
    const state = getVaultImportJobState();
    expect(state.result?.cancelled).toBe(true);
    expect(state.importedFiles).toBeLessThan(30);
    expect(state.result?.remainingFiles).toBeGreaterThan(0);
    expect(outcomes).toEqual(['warn']);
    expect(cancelVaultImportJob()).toBe(false);
  });
});
