import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BACKUPS_DIR,
  FIRM_VAULT_DIR,
  SAFETY_DIR,
  backupDatabase,
  backupNow,
  createSafetyBackup,
  db,
  initDatabase,
  listBackups,
  pruneSafetyFolder,
  restoreBackupBundle,
  rotateBackups
} from '../../src/server/db/index.js';
import { createZipArchive, readZipArchive } from '../../src/server/domain/zipArchive.js';
import { getAppSetting, setAppSetting } from '../../src/server/db/repositories/appSettingsRepo.js';
import { getOffsiteStatus, runOffsiteCopy } from '../../src/server/services/backupOffsite.js';
import { maybeVacuumLiveDatabase } from '../../src/server/runtime/backupMaintenance.js';

const DAY = 24 * 60 * 60 * 1000;

const insertTender = (id: string, title: string) =>
  db
    .prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url)
       VALUES (?, ?, 'epms_ppra', 'Federal PPRA', ?, 'Ministry of IT', 'https://example.com/t')`
    )
    .run(id, id, title);

const searchHits = (term: string) =>
  (db.prepare('SELECT COUNT(*) AS c FROM tenders_fts WHERE tenders_fts MATCH ?').get(term) as { c: number }).c;

const touch = (file: string, ageDays: number) => {
  const when = new Date(Date.now() - ageDays * DAY);
  fs.utimesSync(file, when, when);
};

describe('compact backups, rotation and safety copies', () => {
  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM tenders').run();
    fs.rmSync(BACKUPS_DIR, { recursive: true, force: true });
    fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  });

  it('writes a bundle whose database has no search index and the same tender count', async () => {
    insertTender('t1', 'Solar park');
    insertTender('t2', 'Road works');
    const info = await backupNow();
    expect(info?.kind).toBe('daily');
    const entries = readZipArchive(path.resolve(BACKUPS_DIR, info!.bundle_name!));
    const dbEntry = entries.find(e => e.path.startsWith('database/'))!;
    const tmp = path.join(os.tmpdir(), `tt-compact-${Date.now()}.db`);
    fs.writeFileSync(tmp, dbEntry.data);
    const copy = new Database(tmp, { readonly: true });
    try {
      expect(copy.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE name LIKE 'tenders_fts%'").get()).toEqual({
        c: 0
      });
      expect(copy.prepare('SELECT COUNT(*) AS c FROM tenders').get()).toEqual({ c: 2 });
      expect(copy.pragma('integrity_check', { simple: true })).toBe('ok');
    } finally {
      copy.close();
      fs.rmSync(tmp, { force: true });
    }
    // The live database still has its index.
    expect(searchHits('solar')).toBe(1);
  });

  it('search works after restoring a backup that has no search index', async () => {
    insertTender('t1', 'Solar park');
    const info = await backupNow();
    db.prepare('DELETE FROM tenders').run();
    insertTender('t9', 'Bridge repair');
    await restoreBackupBundle(info!.bundle_name!);
    expect(db.prepare('SELECT id FROM tenders').all()).toEqual([{ id: 't1' }]);
    expect(searchHits('solar')).toBe(1);
    expect(searchHits('bridge')).toBe(0);
    // Triggers are back: new tenders are indexed again.
    insertTender('t3', 'Bridge repair');
    expect(searchHits('bridge')).toBe(1);
  });

  it('rotates top-level backups, leaving safety/ and foreign files alone and removing orphan wal/shm', async () => {
    const make = (name: string, ageDays: number) => {
      const p = path.resolve(BACKUPS_DIR, name);
      fs.writeFileSync(p, 'x');
      touch(p, ageDays);
    };
    make('tender_tracker_20260101_bundle.zip', 340); // older than 6 months
    make('tender_tracker_20260101.db', 340);
    make('tender_tracker_20260101.db-wal', 340);
    make('tender_tracker_20990101.db-shm', 0); // orphan: its .db is gone
    make('before-fix.db', 400); // foreign name
    fs.mkdirSync(SAFETY_DIR, { recursive: true });
    fs.writeFileSync(path.resolve(SAFETY_DIR, 'old-20250101_000000.zip'), 'x');
    touch(path.resolve(SAFETY_DIR, 'old-20250101_000000.zip'), 400);

    const removed = rotateBackups();
    expect(removed.sort()).toEqual(
      [
        'tender_tracker_20260101.db',
        'tender_tracker_20260101.db-wal',
        'tender_tracker_20260101_bundle.zip',
        'tender_tracker_20990101.db-shm'
      ].sort()
    );
    expect(fs.existsSync(path.resolve(BACKUPS_DIR, 'before-fix.db'))).toBe(true);
    expect(fs.existsSync(path.resolve(SAFETY_DIR, 'old-20250101_000000.zip'))).toBe(true);
  });

  it('daily backup rotates and lists kinds (daily, older, safety)', async () => {
    fs.writeFileSync(path.resolve(BACKUPS_DIR, 'tender_tracker_20200101.db'), 'x');
    touch(path.resolve(BACKUPS_DIR, 'tender_tracker_20200101.db'), 2000);
    const first = await backupDatabase();
    expect(first.success).toBe(true);
    expect(fs.existsSync(path.resolve(BACKUPS_DIR, 'tender_tracker_20200101.db'))).toBe(false);
    createSafetyBackup('listing check', db);
    const kinds = listBackups().map(b => b.kind);
    expect(kinds).toContain('daily');
    expect(kinds).toContain('safety');
  });

  it('safety copies get a label, keep the compact format and are pruned at 30 days / 5 copies', () => {
    insertTender('t1', 'Solar park');
    const made = createSafetyBackup('Before fix', db, { now: new Date(Date.now() - 100 * DAY) });
    expect(made.name).toMatch(/^before-fix-\d{8}_\d{6}\.zip$/);
    touch(made.path, 100);
    for (let i = 0; i < 12; i++) {
      const p = path.resolve(SAFETY_DIR, `copy-${String(i).padStart(2, '0')}.zip`);
      fs.writeFileSync(p, 'x');
      touch(p, 1 + i);
    }
    const removed = pruneSafetyFolder();
    expect(removed).toContain(made.name); // older than 30 days
    expect(removed.sort()).toEqual(
      [
        made.name,
        'copy-05.zip',
        'copy-06.zip',
        'copy-07.zip',
        'copy-08.zip',
        'copy-09.zip',
        'copy-10.zip',
        'copy-11.zip'
      ].sort()
    );
    expect(fs.readdirSync(SAFETY_DIR).filter(f => f.endsWith('.zip'))).toHaveLength(5);
  });

  it('lists and restores an early hand-made safety zip (one .db, no manifest) without touching the Firm Vault', async () => {
    insertTender('t-old', 'Old state');
    const handMade = path.join(os.tmpdir(), `before-hand-${Date.now()}.db`);
    await db.backup(handMade);
    fs.mkdirSync(SAFETY_DIR, { recursive: true });
    createZipArchive(
      [{ archivePath: path.basename(handMade), data: fs.readFileSync(handMade) }],
      path.resolve(SAFETY_DIR, 'before-hand-made.zip')
    );
    fs.rmSync(handMade, { force: true });

    fs.mkdirSync(path.join(FIRM_VAULT_DIR, 'comp'), { recursive: true });
    fs.writeFileSync(path.join(FIRM_VAULT_DIR, 'comp', 'keep.txt'), 'KEEP');
    db.prepare('DELETE FROM tenders').run();
    insertTender('t-new', 'New state');

    expect(listBackups().find(b => b.name === 'before-hand-made.zip')?.kind).toBe('safety');
    const result = await restoreBackupBundle('before-hand-made.zip', {
      bundlePath: path.resolve(SAFETY_DIR, 'before-hand-made.zip')
    });
    expect(db.prepare('SELECT id FROM tenders').all()).toEqual([{ id: 't-old' }]);
    expect(fs.readFileSync(path.join(FIRM_VAULT_DIR, 'comp', 'keep.txt'), 'utf8')).toBe('KEEP');
    expect(result.safetyBackup).toMatch(/^pre-restore-/);
    expect(searchHits('old')).toBe(1);
  });
});

describe('weekly OneDrive copy', () => {
  let oneDrive: string;
  const savedEnv = process.env.OneDrive;

  beforeEach(() => {
    initDatabase();
    setAppSetting('backup_offsite_status', null);
    fs.rmSync(BACKUPS_DIR, { recursive: true, force: true });
    fs.mkdirSync(BACKUPS_DIR, { recursive: true });
    oneDrive = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-onedrive-'));
    process.env.OneDrive = oneDrive;
    fs.writeFileSync(path.resolve(BACKUPS_DIR, 'tender_tracker_20261213_bundle.zip'), 'bundle');
  });

  afterEach(() => {
    if (savedEnv === undefined) delete process.env.OneDrive;
    else process.env.OneDrive = savedEnv;
    fs.rmSync(oneDrive, { recursive: true, force: true });
  });

  it('skips quietly and records why when OneDrive or "DNK Work" is missing', () => {
    expect(runOffsiteCopy()).toBe('skipped');
    expect(getOffsiteStatus()).toMatchObject({ outcome: 'skipped', lastCopyAt: null });
    expect(getOffsiteStatus().reason).toMatch(/DNK Work/);
    process.env.OneDrive = path.join(oneDrive, 'nope');
    expect(runOffsiteCopy()).toBe('skipped');
    expect(getOffsiteStatus().reason).toMatch(/not available/);
  });

  it('copies the newest bundle, is not due for a week, then keeps only the newest 4 copies', () => {
    const dest = path.join(oneDrive, 'DNK Work', 'Tender Tracker Backups');
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const t0 = Date.UTC(2026, 11, 13);
    expect(runOffsiteCopy({ now: t0 })).toBe('copied');
    expect(fs.readFileSync(path.join(dest, 'tender_tracker_20261213_bundle.zip'), 'utf8')).toBe('bundle');
    expect(getOffsiteStatus()).toMatchObject({ outcome: 'copied', lastCopyFile: 'tender_tracker_20261213_bundle.zip' });
    expect(runOffsiteCopy({ now: t0 + 3 * DAY })).toBe('not-due');

    for (const [i, day] of ['20261220', '20261227', '20270103', '20270110'].entries()) {
      fs.writeFileSync(path.resolve(BACKUPS_DIR, `tender_tracker_${day}_bundle.zip`), day);
      expect(runOffsiteCopy({ now: t0 + (i + 1) * 8 * DAY })).toBe('copied');
    }
    const kept = fs.readdirSync(dest).sort();
    expect(kept).toEqual([
      'tender_tracker_20261220_bundle.zip',
      'tender_tracker_20261227_bundle.zip',
      'tender_tracker_20270103_bundle.zip',
      'tender_tracker_20270110_bundle.zip'
    ]);
  });
});

describe('monthly VACUUM gating', () => {
  beforeEach(() => {
    initDatabase();
    setAppSetting('backup_vacuum_last_at', null);
  });

  it('runs once per month, only at the quiet hour and when nothing is running', () => {
    let runs = 0;
    const vacuum = () => {
      runs++;
    };
    const at = (h: number, day = 13) => new Date(2026, 11, day, h, 10);
    expect(maybeVacuumLiveDatabase({ now: at(14), isBusy: () => false, vacuum })).toBe('not-quiet-hour');
    expect(maybeVacuumLiveDatabase({ now: at(3), isBusy: () => true, vacuum })).toBe('busy');
    expect(runs).toBe(0);
    expect(maybeVacuumLiveDatabase({ now: at(3), isBusy: () => false, vacuum })).toBe('ran');
    expect(getAppSetting('backup_vacuum_last_at')).toBeTruthy();
    expect(maybeVacuumLiveDatabase({ now: at(4, 14), isBusy: () => false, vacuum })).toBe('not-due');
    expect(maybeVacuumLiveDatabase({ now: new Date(2027, 0, 2, 3, 5), isBusy: () => false, vacuum })).toBe('ran');
    expect(runs).toBe(2);
  });

  it('really vacuums the live database when no stub is given', () => {
    expect(maybeVacuumLiveDatabase({ now: new Date(2026, 5, 2, 3, 0), isBusy: () => false })).toBe('ran');
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
  });
});
