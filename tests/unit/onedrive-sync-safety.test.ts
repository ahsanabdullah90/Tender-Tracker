import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BACKUPS_DIR,
  DOSSIERS_DIR,
  SAFETY_DIR,
  db,
  getAppSetting,
  initDatabase,
  isRestoreInProgress,
  restoreBackupBundle,
  setAppSetting
} from '../../src/server/db/index.js';
import {
  SYNC_LAST_PULL_AT_KEY,
  SYNC_LAST_PUSH_AT_KEY,
  SYNC_MACHINE_ID_KEY,
  SYNC_MANIFEST_FILENAME,
  SYNC_MARKER_FILENAME,
  SyncPushConflictError,
  getOneDriveSyncStatus,
  pullOneDriveSnapshot,
  pushOneDriveSnapshot
} from '../../src/server/services/onedriveSync.js';
import { reconcileDossiers } from '../../src/server/services/dossierMaintenance.js';

/** B1: two-PC sync safety (F-3, F-4, F-6, F-9, D2-3, D2-5, D2-8). */
describe('OneDrive sync safety', () => {
  const dir = () => path.resolve(BACKUPS_DIR, '..', 'test-onedrive-sync-safety');
  const clean = () => {
    fs.rmSync(dir(), { recursive: true, force: true });
    fs.rmSync(SAFETY_DIR, { recursive: true, force: true });
    fs.rmSync(DOSSIERS_DIR, { recursive: true, force: true });
  };
  const insertTender = (id: string, dossiers: object[] = []) =>
    db
      .prepare(
        `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, ingestion_status, cached_dossiers)
         VALUES (?, ?, 'sppra', 'SPPRA', ?, 'Org', 'https://example.com/x', 'ready', ?)`
      )
      .run(id, id, `Tender ${id}`, JSON.stringify(dossiers));
  const writeRemoteManifest = (patch: Record<string, unknown>) => {
    const p = path.join(dir(), SYNC_MANIFEST_FILENAME);
    const m = JSON.parse(fs.readFileSync(p, 'utf8'));
    fs.writeFileSync(p, JSON.stringify({ ...m, ...patch }));
  };

  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM tenders').run();
    db.prepare(
      "DELETE FROM app_settings WHERE key IN ('sync_machine_id','sync_last_push_at','sync_last_pull_at','sync_auto_push_on_scan','sync_last_marker_sha256','sync_local_last_changed_at','bid_folders_enabled','bid_folders_stages','bid_folders_pending')"
    ).run();
    clean();
    setAppSetting(SYNC_MACHINE_ID_KEY, 'pc-a');
    insertTender('t1');
  });
  afterEach(clean);

  it('refuses to replace another PC’s snapshot that this PC has not pulled, unless forced', () => {
    pushOneDriveSnapshot({ syncDir: dir(), now: new Date('2026-12-14T10:00:00Z') });
    // PC B pushes afterwards
    writeRemoteManifest({ machineId: 'pc-b', hostname: 'PC-B', publishedAt: '2026-12-14T11:00:00.000Z' });

    expect(getOneDriveSyncStatus({ syncDir: dir() }).pushWouldReplaceNewer).toBe(true);
    expect(() => pushOneDriveSnapshot({ syncDir: dir(), now: new Date('2026-12-14T12:00:00Z') })).toThrow(
      SyncPushConflictError
    );
    const manifestAfterRefusal = JSON.parse(fs.readFileSync(path.join(dir(), SYNC_MANIFEST_FILENAME), 'utf8'));
    expect(manifestAfterRefusal.machineId).toBe('pc-b');

    const forced = pushOneDriveSnapshot({ syncDir: dir(), force: true, now: new Date('2026-12-14T12:00:00Z') });
    expect(forced.manifest.machineId).toBe('pc-a');
  });

  it('lets this PC push again on top of its own snapshot, and after it has pulled the other one', async () => {
    pushOneDriveSnapshot({ syncDir: dir(), now: new Date('2026-12-14T10:00:00Z') });
    expect(() => pushOneDriveSnapshot({ syncDir: dir(), now: new Date('2026-12-14T10:30:00Z') })).not.toThrow();

    writeRemoteManifest({ machineId: 'pc-b', hostname: 'PC-B', publishedAt: '2026-12-14T11:00:00.000Z' });
    await pullOneDriveSnapshot({ syncDir: dir(), force: true });
    expect(getOneDriveSyncStatus({ syncDir: dir() }).pushWouldReplaceNewer).toBe(false);
    expect(() => pushOneDriveSnapshot({ syncDir: dir(), now: new Date('2026-12-14T13:00:00Z') })).not.toThrow();
  });

  it('keeps this PC’s own push and pull times through a Pull (F-6)', async () => {
    pushOneDriveSnapshot({ syncDir: dir(), now: new Date('2026-12-14T10:00:00Z') });
    writeRemoteManifest({ machineId: 'pc-b', hostname: 'PC-B', publishedAt: '2026-12-14T11:00:00.000Z' });
    setAppSetting(SYNC_LAST_PUSH_AT_KEY, '2026-12-10T08:00:00.000Z');
    await pullOneDriveSnapshot({ syncDir: dir(), force: true });
    expect(getAppSetting(SYNC_LAST_PUSH_AT_KEY)).toBe('2026-12-10T08:00:00.000Z');
    expect(getAppSetting(SYNC_LAST_PULL_AT_KEY)).toBe('2026-12-14T11:00:00.000Z');
  });

  it('asks before pulling a snapshot older than this PC’s own last push (D2-3)', async () => {
    pushOneDriveSnapshot({ syncDir: dir(), now: new Date('2026-12-14T10:00:00Z') });
    writeRemoteManifest({ machineId: 'pc-b', hostname: 'PC-B', publishedAt: '2026-12-14T09:00:00.000Z' });
    setAppSetting(SYNC_LAST_PUSH_AT_KEY, '2026-12-14T10:00:00.000Z');

    const result = await pullOneDriveSnapshot({ syncDir: dir() });
    expect(result.success).toBe(false);
    expect(result.confirmReason).toBe('older_snapshot');
  });

  it('refuses a snapshot from a newer app version before touching anything (D2-8)', async () => {
    pushOneDriveSnapshot({ syncDir: dir(), now: new Date('2026-12-14T10:00:00Z') });
    writeRemoteManifest({ machineId: 'pc-b', schemaVersion: 9999, appVersion: '9.9.9' });
    await expect(pullOneDriveSnapshot({ syncDir: dir(), force: true })).rejects.toThrow(/newer version of the app/i);
    expect(fs.existsSync(SAFETY_DIR)).toBe(false);
  });

  it('keeps document lists after a Pull, marks them as on the other PC, and clears the mark when the file arrives (F-3)', async () => {
    insertTender('t-doc', [
      {
        label: 'Bidding document',
        localPath: '/api/tenders/t-doc/dossiers/bid.pdf',
        originalUrl: 'https://example.com/bid.pdf',
        mimeType: 'application/pdf',
        sha256: 'abc'
      }
    ]);
    pushOneDriveSnapshot({ syncDir: dir(), now: new Date('2026-12-14T10:00:00Z') });
    writeRemoteManifest({ machineId: 'pc-b', hostname: 'PC-B' });

    await pullOneDriveSnapshot({ syncDir: dir(), force: true }); // this PC has no bid.pdf
    reconcileDossiers({ graceMinutes: 0 });

    const read = () =>
      JSON.parse(
        (db.prepare('SELECT cached_dossiers FROM tenders WHERE id = ?').get('t-doc') as { cached_dossiers: string })
          .cached_dossiers
      ) as Array<{ onOtherPc?: boolean }>;
    expect(read()).toHaveLength(1);
    expect(read()[0].onOtherPc).toBe(true);

    fs.mkdirSync(path.resolve(DOSSIERS_DIR, 't-doc'), { recursive: true });
    fs.writeFileSync(path.resolve(DOSSIERS_DIR, 't-doc', 'bid.pdf'), 'pdf');
    reconcileDossiers({ graceMinutes: 0 });
    expect(read()).toHaveLength(1);
    expect(read()[0].onOtherPc).toBeUndefined();
  });

  it('keeps the bid folder memory on this PC and tells the card when the other PC runs bid folders (F-9)', async () => {
    setAppSetting('bid_folders_enabled', 'true');
    pushOneDriveSnapshot({ syncDir: dir(), now: new Date('2026-12-14T10:00:00Z') });
    const pushed = JSON.parse(fs.readFileSync(path.join(dir(), SYNC_MANIFEST_FILENAME), 'utf8'));
    expect(pushed.bidFoldersEnabled).toBe(true);

    // as the other PC: remote runs bid folders, this PC has its own stage memory
    writeRemoteManifest({ machineId: 'pc-b', hostname: 'PC-B', bidFoldersEnabled: true });
    setAppSetting('bid_folders_enabled', 'false');
    setAppSetting('bid_folders_stages', JSON.stringify({ t1: { seen: 'Planned' } }));
    expect(getOneDriveSyncStatus({ syncDir: dir() }).bidFoldersOnOtherPc).toBe('PC-B');

    await pullOneDriveSnapshot({ syncDir: dir(), force: true });
    expect(getAppSetting('bid_folders_enabled')).toBe('false');
    expect(getAppSetting('bid_folders_stages')).toBe(JSON.stringify({ t1: { seen: 'Planned' } }));
  });

  it('blocks a Push while a restore or Pull is swapping data (D2-5)', async () => {
    pushOneDriveSnapshot({ syncDir: dir(), now: new Date('2026-12-14T10:00:00Z') });
    const bundle = fs.readdirSync(dir()).find(f => f.endsWith('_bundle.zip'))!;
    const running = restoreBackupBundle(bundle, { bundlePath: path.join(dir(), bundle) });
    expect(isRestoreInProgress()).toBe(true);
    expect(() => pushOneDriveSnapshot({ syncDir: dir(), force: true })).toThrow(/restore or Pull is running/i);
    await running;
    expect(isRestoreInProgress()).toBe(false);
  });

  it('refuses Push when sync-marker.json changed since last sync (R-2 safeguard 4)', () => {
    pushOneDriveSnapshot({ syncDir: dir(), now: new Date('2026-12-14T10:00:00Z') });
    const markerPath = path.join(dir(), SYNC_MARKER_FILENAME);
    const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
    marker.sha256 = 'a'.repeat(64);
    marker.hostname = 'PC-B';
    fs.writeFileSync(markerPath, JSON.stringify(marker));

    expect(getOneDriveSyncStatus({ syncDir: dir() }).pushWouldReplaceNewer).toBe(true);
    expect(() => pushOneDriveSnapshot({ syncDir: dir(), now: new Date('2026-12-14T11:00:00Z') })).toThrow(
      SyncPushConflictError
    );

    const forced = pushOneDriveSnapshot({ syncDir: dir(), force: true, now: new Date('2026-12-14T11:00:00Z') });
    expect(forced.manifest.machineId).toBe('pc-a');
  });
});
