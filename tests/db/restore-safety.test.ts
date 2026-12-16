import fs from 'fs';
import path from 'path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  BACKUPS_DIR,
  DOSSIERS_DIR,
  FIRM_VAULT_DIR,
  backupNow,
  db,
  initDatabase,
  recoverInterruptedRestore,
  restoreBackupBundle
} from '../../src/server/db/index.js';
import { readZipArchive } from '../../src/server/domain/zipArchive.js';
import { TRASH_DIR, reconcileDossiers } from '../../src/server/services/dossierMaintenance.js';

const DAY = 24 * 60 * 60 * 1000;

const insertTender = (id: string, dossiers: object[] = [], portalId = 'epms_ppra') =>
  db
    .prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, cached_dossiers)
       VALUES (?, ?, ?, 'Portal', ?, 'Org', 'https://example.com/t', ?)`
    )
    .run(id, id, portalId, `Tender ${id}`, JSON.stringify(dossiers));

const doc = (name: string, extra: object = {}) => ({
  label: name,
  localPath: `/api/tenders/x/dossiers/${name}`,
  originalUrl: '',
  mimeType: 'application/pdf',
  sha256: 'abc',
  ...extra
});

const writeDossier = (tenderId: string, name: string, text: string) => {
  fs.mkdirSync(path.resolve(DOSSIERS_DIR, tenderId), { recursive: true });
  fs.writeFileSync(path.resolve(DOSSIERS_DIR, tenderId, name), text);
};

const keptFolders = (id: string) =>
  fs.existsSync(TRASH_DIR) ? fs.readdirSync(TRASH_DIR).filter(n => n.startsWith(`${id}.kept_`)) : [];

describe('D2-1: orphan folders are parked, not deleted', () => {
  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM tenders').run();
    fs.rmSync(DOSSIERS_DIR, { recursive: true, force: true });
    fs.mkdirSync(TRASH_DIR, { recursive: true });
  });

  it('keeps an orphan folder and its files in .trash, with its age restarted', () => {
    writeDossier('orphan-1', 'own-upload.pdf', 'my file');
    const old = new Date(Date.now() - 40 * DAY);
    fs.utimesSync(path.resolve(DOSSIERS_DIR, 'orphan-1'), old, old);

    reconcileDossiers({ graceMinutes: 0 });

    expect(fs.existsSync(path.resolve(DOSSIERS_DIR, 'orphan-1'))).toBe(false);
    const [kept] = keptFolders('orphan-1');
    expect(kept).toBeDefined();
    expect(fs.readFileSync(path.resolve(TRASH_DIR, kept, 'own-upload.pdf'), 'utf8')).toBe('my file');
    // the next cycle must not delete it because of the folder's old modified time
    reconcileDossiers({ graceMinutes: 0 });
    expect(keptFolders('orphan-1')).toHaveLength(1);
  });

  it('puts the folder back, and keeps the document list, when the tender is back in the database', () => {
    writeDossier('back-1', 'bid.pdf', 'content');
    reconcileDossiers({ graceMinutes: 0 });
    expect(fs.existsSync(path.resolve(DOSSIERS_DIR, 'back-1'))).toBe(false);

    insertTender('back-1', [doc('bid.pdf')]);
    reconcileDossiers({ graceMinutes: 0 });

    expect(fs.readFileSync(path.resolve(DOSSIERS_DIR, 'back-1', 'bid.pdf'), 'utf8')).toBe('content');
    expect(keptFolders('back-1')).toHaveLength(0);
    const row = db.prepare('SELECT cached_dossiers FROM tenders WHERE id = ?').get('back-1') as {
      cached_dossiers: string;
    };
    expect(JSON.parse(row.cached_dossiers)).toHaveLength(1);
  });

  it('deletes parked folders only after 14 days', () => {
    writeDossier('aged-1', 'a.pdf', 'a');
    writeDossier('aged-2', 'b.pdf', 'b');
    reconcileDossiers({ graceMinutes: 0 });
    const [young] = keptFolders('aged-1');
    const [old] = keptFolders('aged-2');
    const tenDays = new Date(Date.now() - 10 * DAY);
    const fifteenDays = new Date(Date.now() - 15 * DAY);
    fs.utimesSync(path.resolve(TRASH_DIR, young), tenDays, tenDays);
    fs.utimesSync(path.resolve(TRASH_DIR, old), fifteenDays, fifteenDays);

    reconcileDossiers({ graceMinutes: 0 });

    expect(fs.existsSync(path.resolve(TRASH_DIR, young))).toBe(true);
    expect(fs.existsSync(path.resolve(TRASH_DIR, old))).toBe(false);
  });

  it('does not bring back a folder whose delete was queued by a purge', () => {
    insertTender('purged-1');
    const queued = path.resolve(TRASH_DIR, `purged-1_${Date.now()}`);
    fs.mkdirSync(queued, { recursive: true });
    fs.writeFileSync(path.resolve(queued, 'x.pdf'), 'x');

    reconcileDossiers({ graceMinutes: 0 });

    expect(fs.existsSync(path.resolve(DOSSIERS_DIR, 'purged-1'))).toBe(false);
  });
});

describe('D2-4: own uploaded files travel in backups', () => {
  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM tenders').run();
    fs.rmSync(DOSSIERS_DIR, { recursive: true, force: true });
    fs.rmSync(BACKUPS_DIR, { recursive: true, force: true });
    fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  });

  it('adds uploads (client or not) and manual-tender files, but not portal downloads', async () => {
    insertTender('t-up', [
      doc('portal.pdf', { source: 'portal_scrape' }),
      doc('mine.pdf', { source: 'manual_upload', clientDocument: false }),
      doc('client.pdf', { source: 'manual_upload' })
    ]);
    insertTender('t-manual', [doc('note.png')], 'manual');
    writeDossier('t-up', 'portal.pdf', 'p');
    writeDossier('t-up', 'mine.pdf', 'm');
    writeDossier('t-up', 'client.pdf', 'c');
    writeDossier('t-manual', 'note.png', 'n');

    const info = await backupNow();
    const paths = readZipArchive(path.resolve(BACKUPS_DIR, info!.bundle_name!))
      .map(e => e.path)
      .filter(p => p.startsWith('dossiers/'))
      .sort();

    expect(paths).toEqual(['dossiers/t-manual/note.png', 'dossiers/t-up/client.pdf', 'dossiers/t-up/mine.pdf']);
  });

  it('brings own uploads back on restore without replacing a file that is already there', async () => {
    insertTender('t-up', [doc('mine.pdf', { source: 'manual_upload' }), doc('also.pdf', { source: 'manual_upload' })]);
    writeDossier('t-up', 'mine.pdf', 'original');
    writeDossier('t-up', 'also.pdf', 'original too');
    const info = await backupNow();

    fs.rmSync(path.resolve(DOSSIERS_DIR, 't-up', 'mine.pdf'));
    fs.writeFileSync(path.resolve(DOSSIERS_DIR, 't-up', 'also.pdf'), 'edited since');
    const result = await restoreBackupBundle(info!.bundle_name!);

    expect(result.dossierFiles).toBe(2);
    expect(fs.readFileSync(path.resolve(DOSSIERS_DIR, 't-up', 'mine.pdf'), 'utf8')).toBe('original');
    expect(fs.readFileSync(path.resolve(DOSSIERS_DIR, 't-up', 'also.pdf'), 'utf8')).toBe('edited since');
  });

  it('keeps files of tenders added later after a restore and undo (safety copy carries them)', async () => {
    insertTender('t-old');
    const older = await backupNow();
    insertTender('t-new', [doc('upload.pdf', { source: 'manual_upload' })]);
    writeDossier('t-new', 'upload.pdf', 'precious');

    const restored = await restoreBackupBundle(older!.bundle_name!);
    reconcileDossiers({ graceMinutes: 0 }); // t-new is now an orphan: parked, not deleted
    expect(keptFolders('t-new')).toHaveLength(1);

    const safetyPath = path.resolve(BACKUPS_DIR, 'safety', restored.safetyBackup);
    const safetyEntries = readZipArchive(safetyPath).map(e => e.path);
    expect(safetyEntries).toContain('dossiers/t-new/upload.pdf');

    await restoreBackupBundle(restored.safetyBackup, { bundlePath: safetyPath });
    reconcileDossiers({ graceMinutes: 0 });
    expect(fs.readFileSync(path.resolve(DOSSIERS_DIR, 't-new', 'upload.pdf'), 'utf8')).toBe('precious');
  });
});

describe('D2-6: an interrupted restore is rolled back at start-up', () => {
  const staging = path.resolve(BACKUPS_DIR, '.restore-staging-test-1');
  const marker = path.resolve(BACKUPS_DIR, '.restore-in-progress.json');

  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM tenders').run();
    fs.rmSync(BACKUPS_DIR, { recursive: true, force: true });
    fs.mkdirSync(BACKUPS_DIR, { recursive: true });
    fs.rmSync(FIRM_VAULT_DIR, { recursive: true, force: true });
  });

  it('does nothing when no restore was cut short', async () => {
    expect(await recoverInterruptedRestore()).toBe(false);
  });

  it('puts the database and the previous Firm Vault back and clears the leftovers', async () => {
    insertTender('before-restore');
    fs.mkdirSync(staging, { recursive: true });
    await db.backup(path.resolve(staging, 'rollback.db'));
    fs.mkdirSync(path.resolve(staging, 'previous-firm-vault'), { recursive: true });
    fs.writeFileSync(path.resolve(staging, 'previous-firm-vault', 'old.txt'), 'old vault');
    fs.writeFileSync(marker, JSON.stringify({ stagingRoot: staging }));

    // the half-finished restore: new Vault in place, new database written
    db.prepare('DELETE FROM tenders').run();
    insertTender('from-backup');
    fs.mkdirSync(FIRM_VAULT_DIR, { recursive: true });
    fs.writeFileSync(path.resolve(FIRM_VAULT_DIR, 'new.txt'), 'new vault');

    expect(await recoverInterruptedRestore()).toBe(true);

    const ids = (db.prepare('SELECT id FROM tenders').all() as { id: string }[]).map(r => r.id);
    expect(ids).toEqual(['before-restore']);
    expect(fs.readFileSync(path.resolve(FIRM_VAULT_DIR, 'old.txt'), 'utf8')).toBe('old vault');
    expect(fs.existsSync(path.resolve(FIRM_VAULT_DIR, 'new.txt'))).toBe(false);
    expect(fs.existsSync(staging)).toBe(false);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('ignores a marker that points outside the backups folder', async () => {
    const outside = path.resolve(BACKUPS_DIR, '..', 'elsewhere');
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.resolve(outside, 'keep.txt'), 'keep');
    fs.writeFileSync(marker, JSON.stringify({ stagingRoot: outside }));

    await recoverInterruptedRestore();

    expect(fs.existsSync(path.resolve(outside, 'keep.txt'))).toBe(true);
    expect(fs.existsSync(marker)).toBe(false);
    fs.rmSync(outside, { recursive: true, force: true });
  });
});
