import fs from 'fs';
import path from 'path';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db, initDatabase, setAppSetting } from '../../src/server/db/index.js';
import { writeCompactBundle } from '../../src/server/db/repositories/backupCompactRepo.js';
import { RESTORE_DRILL_KEY } from '../../src/server/db/repositories/restoreDrillRepo.js';
import { BACKUPS_DIR, FIRM_VAULT_DIR } from '../../src/server/domain/paths.js';
import {
  isRestoreDrillDue,
  readRestoreDrill,
  runRestoreDrill,
  runRestoreDrillIfDue
} from '../../src/server/services/restoreDrill.js';
import { deriveHealthReport, type RestoreDrillResult } from '../../src/shared/healthReport.js';

const NOW = Date.now();
const DAY = 24 * 3_600_000;
const bundlePath = path.join(BACKUPS_DIR, 'tender_tracker_20260101_bundle.zip');

const passed: RestoreDrillResult = {
  at: new Date(NOW).toISOString(),
  ok: true,
  detail: null,
  backup: 'tender_tracker_20260101_bundle.zip',
  backupAt: new Date(NOW - DAY).toISOString(),
  tenders: 10,
  liveTenders: 10,
  files: 2,
  missingFiles: 0
};

const section = (drill: RestoreDrillResult | null) =>
  deriveHealthReport({
    nowMs: NOW,
    portals: [],
    keyPortalIds: [],
    documents: { waiting: 0, processing: 0, failed: 0, oldestWaitingAt: null },
    ai: { connections: [], spentTodayUsd: 0, capUsd: 0, capReached: false },
    lastBackupAt: null,
    lastSyncAt: null,
    disk: null,
    quickCheck: null,
    lastCrash: null,
    restoreDrill: drill
  }).sections.find(s => s.id === 'restore');

function leftovers(): string[] {
  return fs.readdirSync(BACKUPS_DIR).filter(n => n.startsWith('.restore-drill-'));
}

describe('UP-8 monthly restore drill', () => {
  beforeAll(() => {
    initDatabase();
    fs.mkdirSync(path.join(FIRM_VAULT_DIR, 'comp-drill'), { recursive: true });
    fs.writeFileSync(path.join(FIRM_VAULT_DIR, 'comp-drill', 'certificate.txt'), 'made-up certificate');
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url)
       VALUES ('drill-1', 'drill-1', 'T', 'O', 'p', 'P', 'u')`
    ).run();
    db.prepare(`INSERT INTO companies (id, legal_name, short_name) VALUES ('comp-drill', 'Made-up Firm', 'MF')`).run();
    db.prepare(
      `INSERT INTO knowledge_base_items (id, company_id, title, filename, local_path)
       VALUES ('kb-drill', 'comp-drill', 'Certificate', 'certificate.txt', 'firm-vault/comp-drill/certificate.txt')`
    ).run();
  });

  beforeEach(() => {
    setAppSetting(RESTORE_DRILL_KEY, null);
    fs.rmSync(bundlePath, { force: true });
  });

  it('does nothing and saves nothing when there is no backup yet', () => {
    expect(runRestoreDrill({ nowMs: NOW })).toBeNull();
    expect(readRestoreDrill()).toBeNull();
  });

  it('restores the newest backup, counts it and deletes the copy', () => {
    writeCompactBundle(db, bundlePath);
    fs.mkdirSync(path.join(BACKUPS_DIR, '.restore-drill-interrupted'), { recursive: true });

    const result = runRestoreDrill({ nowMs: NOW });

    expect(result).toMatchObject({ ok: true, detail: null, tenders: 1, liveTenders: 1, files: 1, missingFiles: 0 });
    expect(readRestoreDrill()).toEqual(result);
    expect(leftovers()).toEqual([]);
    expect(fs.existsSync(bundlePath)).toBe(true);
  });

  it('reports a listed file that the backup does not hold', () => {
    db.prepare(
      `INSERT INTO knowledge_base_items (id, company_id, title, filename, local_path)
       VALUES ('kb-gone', 'comp-drill', 'Gone', 'gone.txt', 'firm-vault/comp-drill/gone.txt')`
    ).run();
    writeCompactBundle(db, bundlePath);

    expect(runRestoreDrill({ nowMs: NOW })).toMatchObject({ ok: true, files: 1, missingFiles: 1 });
    db.prepare(`DELETE FROM knowledge_base_items WHERE id = 'kb-gone'`).run();
  });

  it('fails a damaged backup, leaving no copy behind', () => {
    fs.writeFileSync(bundlePath, 'not a zip file');

    const result = runRestoreDrill({ nowMs: NOW });

    expect(result?.ok).toBe(false);
    expect(result?.detail).toBeTruthy();
    expect(leftovers()).toEqual([]);
  });

  it('runs once a month, and tries a failed one again a day later', () => {
    expect(isRestoreDrillDue(null, NOW)).toBe(true);
    expect(isRestoreDrillDue(passed, NOW + 60_000)).toBe(false);
    expect(isRestoreDrillDue(passed, NOW + 32 * DAY)).toBe(true);
    const failed = { ...passed, ok: false };
    expect(isRestoreDrillDue(failed, NOW + DAY / 2)).toBe(false);
    expect(isRestoreDrillDue(failed, NOW + DAY)).toBe(true);

    writeCompactBundle(db, bundlePath);
    expect(runRestoreDrillIfDue(NOW)?.ok).toBe(true);
    expect(runRestoreDrillIfDue(NOW + 60_000)).toBeNull();
  });

  it('shows the result on the Health page', () => {
    expect(section(null)).toMatchObject({ tone: 'muted' });
    expect(section(passed)).toMatchObject({ tone: 'ok' });
    expect(section(passed)?.line).toContain('10 tenders and 2 saved files');
    expect(section({ ...passed, ok: false, detail: 'Hash mismatch' })).toMatchObject({ tone: 'danger' });
    expect(section({ ...passed, missingFiles: 1 })?.line).toContain('1 file the app lists is not in the backup');
    expect(section({ ...passed, liveTenders: 100 })).toMatchObject({ tone: 'warn' });
    expect(section({ ...passed, at: new Date(NOW - 50 * DAY).toISOString() })).toMatchObject({ tone: 'warn' });
  });
});
