import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SCHEMA_MIGRATIONS } from '../../src/server/db/schema.js';
import { runMigrations, setBeforeMigrationsHook } from '../../src/server/db/migrations.js';
import { registerProfileFunctions } from '../../src/server/db/profileContext.js';
import {
  PRE_UPGRADE_KEEP,
  PreUpgradeBackupError,
  createPreUpgradeCopy,
  prunePreUpgradeFolders
} from '../../src/server/db/repositories/preUpgradeBackupRepo.js';
import { verifyBackupBundle } from '../../src/server/domain/zipArchive.js';

/** UP-1: a verified copy is made before pending migrations run; a failed copy stops them. */
describe('verified copy before an upgrade (UP-1)', () => {
  let dir: string;
  let backupsDir: string;
  let database: Database.Database;
  /** Mid-way schema: the first 10 migrations are applied, the rest are pending. */
  const OLD = 10;

  /** Every `<backups>/pre-upgrade-v<N>-<time>/<same name>.zip` written so far. */
  const copyZips = (dir: string): string[] =>
    fs.existsSync(dir)
      ? fs
          .readdirSync(dir)
          .filter(n => /^pre-upgrade-v\d+-\d{8}_\d{6}(-\d+)?$/.test(n))
          .map(n => path.join(dir, n, `${n}.zip`))
          .filter(z => fs.existsSync(z))
      : [];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-up1-'));
    backupsDir = path.join(dir, 'backups');
    database = new Database(path.join(dir, 'live.db'));
    registerProfileFunctions(database);
    runMigrations(database, SCHEMA_MIGRATIONS.slice(0, OLD));
    database
      .prepare(
        `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, pipeline_status, ingestion_status)
         VALUES ('t-up1', 't-up1', 'sppra', 'SPPRA', 'Upgrade copy tender', 'FDE', 'https://example.com/up1', 'New Opportunity', 'ready')`
      )
      .run();
  });

  afterEach(() => {
    setBeforeMigrationsHook(null);
    database.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('writes a verified copy of the old database first, then migrates', () => {
    let copyExistedWhenFirstMigrationRan: boolean | null = null;
    setBeforeMigrationsHook((db, info) => {
      createPreUpgradeCopy(db, info, backupsDir);
    });
    const probe = [
      ...SCHEMA_MIGRATIONS.slice(0, OLD),
      {
        ...SCHEMA_MIGRATIONS[OLD],
        up: (db: Database.Database) => {
          copyExistedWhenFirstMigrationRan = copyZips(backupsDir).length === 1;
          SCHEMA_MIGRATIONS[OLD].up(db);
        }
      },
      ...SCHEMA_MIGRATIONS.slice(OLD + 1)
    ];
    const result = runMigrations(database, probe);
    expect(result.fromVersion).toBe(OLD);
    expect(result.toVersion).toBe(SCHEMA_MIGRATIONS.length);
    expect(copyExistedWhenFirstMigrationRan).toBe(true);

    const zip = copyZips(backupsDir)[0];
    expect(path.basename(zip)).toMatch(/^pre-upgrade-v10-\d{8}_\d{6}\.zip$/);
    expect(fs.statSync(zip).size).toBeGreaterThan(0);
    expect(() => verifyBackupBundle(zip)).not.toThrow();
  });

  it('never replaces an earlier copy: a second upgrade from the same version gets its own folder (P-1)', () => {
    const noon = new Date('2020-12-24T12:00:00.000Z');
    const first = createPreUpgradeCopy(database, { fromVersion: OLD }, backupsDir, noon);
    const sameSecond = createPreUpgradeCopy(database, { fromVersion: OLD }, backupsDir, noon);
    const later = createPreUpgradeCopy(
      database,
      { fromVersion: OLD },
      backupsDir,
      new Date('2020-12-25T08:30:00.000Z')
    );
    const zips = [first!.zipPath, sameSecond!.zipPath, later!.zipPath];
    expect(new Set(zips).size).toBe(3);
    expect(path.basename(first!.zipPath)).toBe('pre-upgrade-v10-20201224_120000.zip');
    expect(path.basename(sameSecond!.zipPath)).toBe('pre-upgrade-v10-20201224_120000-2.zip');
    expect(path.basename(later!.zipPath)).toBe('pre-upgrade-v10-20201225_083000.zip');
    for (const z of zips) expect(() => verifyBackupBundle(z)).not.toThrow();
    expect(copyZips(backupsDir)).toHaveLength(3);
  });

  it('a failed attempt leaves no folder and never pushes out a good copy (R-1)', () => {
    const at = (day: number) => new Date(`2026-12-${day}T10:00:00.000Z`);
    const good = createPreUpgradeCopy(database, { fromVersion: OLD }, backupsDir, at(20))!;
    // The same database, but the copy step itself fails (a full disk).
    const failing = new Proxy(database, {
      get(target, key) {
        if (key === 'prepare') {
          return (sql: string) => {
            if (sql.startsWith('VACUUM')) throw new Error('database or disk is full');
            return target.prepare(sql);
          };
        }
        const value = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      }
    });
    for (const day of [21, 22, 23]) {
      expect(() => createPreUpgradeCopy(failing, { fromVersion: OLD }, backupsDir, at(day))).toThrow(
        PreUpgradeBackupError
      );
    }
    expect(fs.readdirSync(backupsDir)).toEqual([path.basename(path.dirname(good.zipPath))]);
    // An empty leftover folder (for example from a killed process) is not counted either.
    fs.mkdirSync(path.join(backupsDir, `pre-upgrade-v${OLD}-20261223_235959`));
    createPreUpgradeCopy(database, { fromVersion: OLD }, backupsDir, at(24));
    expect(fs.existsSync(good.zipPath)).toBe(true);
    expect(copyZips(backupsDir)).toHaveLength(2);
  });

  it('refuses to migrate when the copy cannot be made, and changes nothing', () => {
    // A plain file where the backups folder should be: the copy cannot be written.
    const blocker = path.join(dir, 'not-a-folder');
    fs.writeFileSync(blocker, 'x');
    setBeforeMigrationsHook((db, info) => {
      createPreUpgradeCopy(db, info, blocker);
    });
    let migrationRan = false;
    const probe = [
      ...SCHEMA_MIGRATIONS.slice(0, OLD),
      {
        ...SCHEMA_MIGRATIONS[OLD],
        up: (db: Database.Database) => {
          migrationRan = true;
          SCHEMA_MIGRATIONS[OLD].up(db);
        }
      },
      ...SCHEMA_MIGRATIONS.slice(OLD + 1)
    ];
    expect(() => runMigrations(database, probe)).toThrow(PreUpgradeBackupError);
    expect(migrationRan).toBe(false);
    expect(database.pragma('user_version', { simple: true })).toBe(OLD);
    expect(database.prepare('SELECT COUNT(*) AS n FROM tenders').get()).toEqual({ n: 1 });
  });

  it('says what to do when the copy fails', () => {
    const blocker = path.join(dir, 'not-a-folder');
    fs.writeFileSync(blocker, 'x');
    let message = '';
    try {
      createPreUpgradeCopy(database, { fromVersion: OLD }, blocker);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain('safety copy');
    expect(message).toContain('Nothing was changed');
    expect(message).toContain('Free some disk space');
  });

  it('makes no copy when nothing is pending', () => {
    let calls = 0;
    setBeforeMigrationsHook(() => {
      calls++;
    });
    runMigrations(database, SCHEMA_MIGRATIONS.slice(0, OLD));
    expect(calls).toBe(0);
  });

  it('makes no copy on a brand-new empty database (nothing to protect)', () => {
    const fresh = new Database(path.join(dir, 'fresh.db'));
    try {
      expect(createPreUpgradeCopy(fresh, { fromVersion: 0 }, backupsDir)).toBeNull();
      expect(fs.existsSync(backupsDir)).toBe(false);
    } finally {
      fresh.close();
    }
  });

  it('keeps only the newest few pre-upgrade folders and leaves other backups alone', () => {
    fs.mkdirSync(backupsDir, { recursive: true });
    const now = Date.now();
    for (let i = 0; i < PRE_UPGRADE_KEEP + 2; i++) {
      const folder = path.join(backupsDir, `pre-upgrade-v${i}-2026120${i}_100000`);
      fs.mkdirSync(folder);
      fs.writeFileSync(path.join(folder, `${path.basename(folder)}.zip`), 'zip');
      const when = new Date(now - (PRE_UPGRADE_KEEP + 2 - i) * 86_400_000);
      fs.utimesSync(folder, when, when);
    }
    fs.writeFileSync(path.join(backupsDir, 'tender_tracker_20261201_bundle.zip'), 'keep me');
    fs.mkdirSync(path.join(backupsDir, 'safety'));
    const removed = prunePreUpgradeFolders(backupsDir);
    expect(removed.sort()).toEqual(['pre-upgrade-v0-20261200_100000', 'pre-upgrade-v1-20261201_100000']);
    expect(fs.existsSync(path.join(backupsDir, 'tender_tracker_20261201_bundle.zip'))).toBe(true);
    expect(fs.existsSync(path.join(backupsDir, 'safety'))).toBe(true);
  });
});
