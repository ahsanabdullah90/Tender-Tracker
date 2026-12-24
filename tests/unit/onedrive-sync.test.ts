import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BACKUPS_DIR,
  SAFETY_DIR,
  db,
  getAppSetting,
  getPortalHealthList,
  initDatabase,
  recordLocalDbChange,
  savePortalCredentials,
  setAppSetting,
  updatePortalHealth
} from '../../src/server/db/index.js';
import {
  SYNC_LAST_PULL_AT_KEY,
  SYNC_MACHINE_ID_KEY,
  SYNC_MANIFEST_FILENAME,
  SYNC_MARKER_FILENAME,
  getOneDriveSyncStatus,
  pullOneDriveSnapshot,
  pushOneDriveSnapshot,
  syncOnClose,
  syncOnLaunch,
  updateOneDriveSyncSettings
} from '../../src/server/services/onedriveSync.js';

describe('OneDrive machine-to-machine snapshot sync (Phase 0B)', () => {
  const syncRoot = () => path.resolve(BACKUPS_DIR, '..', 'test-onedrive-sync');

  const cleanEnv = () => {
    fs.rmSync(syncRoot(), { recursive: true, force: true });
    if (fs.existsSync(SAFETY_DIR)) fs.rmSync(SAFETY_DIR, { recursive: true, force: true });
  };

  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM tenders').run();
    db.prepare('DELETE FROM triage_decisions').run();
    db.prepare('DELETE FROM knowledge_cards').run();
    db.prepare('DELETE FROM proposal_drafts').run();
    db.prepare(
      "DELETE FROM app_settings WHERE key IN ('sync_machine_id','sync_last_push_at','sync_last_pull_at','sync_auto_push_on_scan','sync_last_marker_sha256','sync_local_last_changed_at','deepseek_api_key','anthropic_api_key','bid_folders_root','bid_folders_enabled')"
    ).run();
    cleanEnv();
  });

  afterEach(() => {
    cleanEnv();
  });

  it('pushes atomic snapshot + manifest + marker, retains exactly 1 bundle, and detects remote updates', () => {
    const dir = syncRoot();
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, pipeline_status, ingestion_status)
       VALUES ('t-sync-1', 't-sync-1', 'sppra', 'SPPRA', 'Solar Microgrid', 'Energy Dept', 'https://example.com/1', 'Under Review', 'ready')`
    ).run();
    const changedAt = recordLocalDbChange('2099-01-01T10:04:00.000Z');

    for (let i = 0; i < 6; i++) {
      recordLocalDbChange(changedAt);
      pushOneDriveSnapshot({ syncDir: dir, now: new Date(Date.UTC(2026, 11, 14, 10, i, 0)) });
    }

    const zips = fs.readdirSync(dir).filter(f => f.endsWith('.zip'));
    expect(zips).toHaveLength(1);
    expect(fs.existsSync(path.join(dir, SYNC_MANIFEST_FILENAME))).toBe(true);
    expect(fs.existsSync(path.join(dir, SYNC_MARKER_FILENAME))).toBe(true);
    expect(fs.readdirSync(dir).some(f => f.endsWith('.part') || f.endsWith('.partial'))).toBe(false);

    const marker = JSON.parse(fs.readFileSync(path.join(dir, SYNC_MARKER_FILENAME), 'utf8'));
    expect(marker.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(marker.lastChangedAt).toBe(changedAt);

    const statusOwn = getOneDriveSyncStatus({ syncDir: dir });
    expect(statusOwn.available).toBe(true);
    expect(statusOwn.rollbackCount).toBe(1);
    expect(statusOwn.remoteManifest?.tenderCount).toBe(1);
    expect(statusOwn.remoteManifest?.activePipelineCount).toBe(1);
    expect(statusOwn.remoteManifest?.lastChangedAt).toBe(changedAt);
    expect(statusOwn.remoteMarker?.sha256).toBe(marker.sha256);
    expect(statusOwn.updateAvailable).toBe(false);

    // Simulate another PC publishing a newer manifest
    const manifestPath = path.join(dir, SYNC_MANIFEST_FILENAME);
    const remote = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    remote.machineId = 'other-pc-uuid';
    remote.hostname = 'OTHER-PC';
    remote.publishedAt = '2026-12-14T12:00:00.000Z';
    fs.writeFileSync(manifestPath, JSON.stringify(remote));

    const statusRemote = getOneDriveSyncStatus({ syncDir: dir });
    expect(statusRemote.updateAvailable).toBe(true);
    expect(statusRemote.remoteManifest?.hostname).toBe('OTHER-PC');
  });

  it('preserves local DPAPI secrets, machineId, bid folder root, and portal logins on Pull while restoring data & FTS5', async () => {
    const dir = syncRoot();

    // 1. Machine A data + Machine A secrets
    setAppSetting(SYNC_MACHINE_ID_KEY, 'machine-a-id');
    setAppSetting('deepseek_api_key', 'sk-machine-a-secret');
    setAppSetting('anthropic_api_key', 'sk-ant-machine-a');
    setAppSetting('bid_folders_root', 'C:\\Users\\Alice\\OneDrive\\DNK Work\\Opportunities');
    const portalId = getPortalHealthList()[0].portal_id;
    savePortalCredentials(portalId, { username: 'alice', password: 'alice-pw' });

    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, pipeline_status, ingestion_status)
       VALUES ('t-from-a', 't-from-a', 'sppra', 'SPPRA', 'Quantum Education Grid', 'MoFEPT', 'https://example.com/a', 'Preparing Bid', 'ready')`
    ).run();

    const pushed = pushOneDriveSnapshot({ syncDir: dir, now: new Date('2026-12-14T11:00:00.000Z') });
    expect(pushed.manifest.machineId).toBe('machine-a-id');

    // 2. Now simulate Machine B with completely different local data, keys, and portal credentials
    db.prepare('DELETE FROM tenders').run();
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, pipeline_status, ingestion_status, updated_at)
       VALUES ('t-local-b', 't-local-b', 'kppra', 'KPPRA', 'Local Unsynced Tender', 'KPPRA', 'https://example.com/b', 'New Opportunity', 'ready', '2026-12-14T11:30:00.000Z')`
    ).run();
    recordLocalDbChange('2026-12-14T11:30:00.000Z');
    setAppSetting(SYNC_MACHINE_ID_KEY, 'machine-b-id');
    setAppSetting('sync_last_push_at', null);
    setAppSetting('sync_last_pull_at', null);
    setAppSetting('deepseek_api_key', 'sk-machine-b-secret');
    setAppSetting('anthropic_api_key', null);
    setAppSetting('bid_folders_root', 'C:\\Users\\Bob\\OneDrive\\DNK Work\\Opportunities');
    savePortalCredentials(portalId, { username: 'bob', password: 'bob-pw' });
    updatePortalHealth(portalId, { session_cookies: 'BOB_COOKIE=1' } as never);
    updateOneDriveSyncSettings({ autoPushOnScan: true }, { syncDir: dir });

    // Local changes present -> Pull without force asks for confirmation
    const blocked = await pullOneDriveSnapshot({ syncDir: dir, force: false });
    expect(blocked.success).toBe(false);
    expect(blocked.needsConfirmation).toBe(true);

    // Forced Pull replaces DB, rebuilds FTS5, takes pre-sync safety backup, and preserves Machine B's secrets
    const pulled = await pullOneDriveSnapshot({ syncDir: dir, force: true });
    expect(pulled.success).toBe(true);
    expect(pulled.restore?.safetyBackup).toMatch(/^pre-sync-/);

    // Machine A's tender is present and searchable via FTS5; Machine B's old tender was replaced
    const ftsHits = db
      .prepare("SELECT id FROM tenders WHERE id IN (SELECT id FROM tenders_fts WHERE tenders_fts MATCH 'Quantum')")
      .all() as Array<{ id: string }>;
    expect(ftsHits.map(r => r.id)).toEqual(['t-from-a']);
    expect(db.prepare('SELECT id FROM tenders WHERE id = ?').get('t-local-b')).toBeUndefined();

    // Machine B's local secrets, machineId, bid folder root, and portal auth survived intact; Machine A's did not leak in
    expect(getAppSetting(SYNC_MACHINE_ID_KEY)).toBe('machine-b-id');
    expect(getAppSetting('deepseek_api_key')).toBe('sk-machine-b-secret');
    expect(getAppSetting('anthropic_api_key')).toBeNull();
    expect(getAppSetting('bid_folders_root')).toBe('C:\\Users\\Bob\\OneDrive\\DNK Work\\Opportunities');
    expect(getAppSetting(SYNC_LAST_PULL_AT_KEY)).toBe('2026-12-14T11:00:00.000Z');

    const portalRow = db.prepare('SELECT auth_username FROM portal_health WHERE portal_id = ?').get(portalId) as {
      auth_username: string;
    };
    expect(portalRow.auth_username).toBe('bob');
  });

  it('rejects tampered bundleFile traversal paths in sync-manifest.json', async () => {
    const dir = syncRoot();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, SYNC_MANIFEST_FILENAME),
      JSON.stringify({
        machineId: 'other-pc',
        hostname: 'EVIL',
        publishedAt: '2026-12-14T10:00:00.000Z',
        schemaVersion: 23,
        appVersion: '1.9.0',
        bundleFile: '../secret.zip',
        tenderCount: 1,
        activePipelineCount: 0,
        vaultCardCount: 0
      })
    );

    await expect(pullOneDriveSnapshot({ syncDir: dir, force: true })).rejects.toThrow(/Invalid bundle filename/i);
  });

  it('refuses to push an empty database (0 tenders) (R-2 safeguard 2)', () => {
    const dir = syncRoot();
    expect(() => pushOneDriveSnapshot({ syncDir: dir })).toThrow(/0 tenders/i);
  });

  it('syncOnLaunch auto-pulls when remote is newer and local is unchanged, and skips on both-changed conflict', async () => {
    const dir = syncRoot();
    setAppSetting(SYNC_MACHINE_ID_KEY, 'pc-a');
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, pipeline_status, ingestion_status, updated_at)
       VALUES ('t-launch-1', 't-launch-1', 'sppra', 'SPPRA', 'Launch Sync Tender', 'Org', 'https://example.com/l', 'Under Review', 'ready', '2026-12-14T09:00:00.000Z')`
    ).run();
    pushOneDriveSnapshot({ syncDir: dir, now: new Date('2026-12-14T10:00:00.000Z') });

    // Switch to fresh PC-B with 0 tenders (unchanged local) -> syncOnLaunch should auto-pull
    db.prepare('DELETE FROM tenders').run();
    setAppSetting(SYNC_MACHINE_ID_KEY, 'pc-b');
    setAppSetting('sync_last_push_at', null);
    setAppSetting('sync_last_pull_at', null);
    setAppSetting('sync_last_marker_sha256', null);

    const pulled = await syncOnLaunch({ syncDir: dir });
    expect(pulled.action).toBe('pulled');
    expect(db.prepare('SELECT id FROM tenders WHERE id = ?').get('t-launch-1')).toBeDefined();

    // Now simulate both PCs changed: remote newer + local write newer than lastPullAt
    const manifestPath = path.join(dir, SYNC_MANIFEST_FILENAME);
    const remote = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    remote.machineId = 'pc-a';
    remote.publishedAt = '2026-12-14T12:00:00.000Z';
    fs.writeFileSync(manifestPath, JSON.stringify(remote));
    recordLocalDbChange('2026-12-14T11:30:00.000Z');

    const conflict = await syncOnLaunch({ syncDir: dir });
    expect(conflict.action).toBe('conflict');
    expect(conflict.reason).toBe('both_changed');
  });

  it('syncOnClose auto-pushes when local is newer, and skips safely on remote conflict', () => {
    const dir = syncRoot();
    setAppSetting(SYNC_MACHINE_ID_KEY, 'pc-a');
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, pipeline_status, ingestion_status, updated_at)
       VALUES ('t-close-1', 't-close-1', 'sppra', 'SPPRA', 'Close Sync Tender', 'Org', 'https://example.com/c', 'Under Review', 'ready', '2026-12-14T10:00:00.000Z')`
    ).run();

    recordLocalDbChange('2026-12-14T10:00:00.000Z');
    const pushed = syncOnClose({ syncDir: dir });
    expect(pushed.action).toBe('pushed');

    // No further changes -> skipped
    const skipped = syncOnClose({ syncDir: dir });
    expect(skipped.action).toBe('skipped');

    // Local changes + remote marker changed by another PC -> conflict (skips safely)
    recordLocalDbChange('2099-01-01T12:00:00.000Z');
    const markerPath = path.join(dir, SYNC_MARKER_FILENAME);
    const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
    marker.sha256 = 'f'.repeat(64);
    marker.hostname = 'OTHER-PC';
    fs.writeFileSync(markerPath, JSON.stringify(marker));

    const conflict = syncOnClose({ syncDir: dir });
    expect(conflict.action).toBe('conflict');
  });
  it('keeps what a PC only scanned through the next Pull, on both PCs (UP-9b, U-1)', async () => {
    const dir = syncRoot();
    const add = (id: string, when = "datetime('now')") =>
      db
        .prepare(
          `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, pipeline_status, ingestion_status, updated_at)
           VALUES (?, ?, 'sppra', 'SPPRA', 'Two PC Tender', 'Org', 'https://example.com/2', 'New Opportunity', 'ready', ${when})`
        )
        .run(id, id);
    const has = (id: string) => Boolean(db.prepare('SELECT 1 FROM tenders WHERE id = ?').get(id));
    /** This database now stands for the other PC: its own name and sync times. */
    const asPc = (id: string, lastPushAt: string | null, lastPullAt: string | null) => {
      setAppSetting(SYNC_MACHINE_ID_KEY, id);
      setAppSetting('sync_last_push_at', lastPushAt);
      setAppSetting('sync_last_pull_at', lastPullAt);
      setAppSetting('sync_local_last_changed_at', null);
      setAppSetting('sync_last_marker_sha256', null);
    };

    // PC A pushes, then a scan finds a tender and A is closed.
    asPc('pc-a', null, null);
    add('t-two-1');
    const first = pushOneDriveSnapshot({ syncDir: dir });
    add('t-two-scanned', "datetime('now', '+2 seconds')");
    expect(syncOnClose({ syncDir: dir }).action).toBe('pushed');
    const aPushedAt = getOneDriveSyncStatus({ syncDir: dir }).lastPushAt;
    expect(aPushedAt).not.toBe(first.manifest.publishedAt);

    // PC B never saw the scan: it gets the tender on launch, writes a note and closes.
    db.prepare("DELETE FROM tenders WHERE id = 't-two-scanned'").run();
    asPc('pc-b', null, first.manifest.publishedAt);
    expect((await syncOnLaunch({ syncDir: dir })).action).toBe('pulled');
    expect(has('t-two-scanned')).toBe(true);
    db.prepare("UPDATE tenders SET status_notes = 'from B' WHERE id = 't-two-1'").run();
    recordLocalDbChange();
    expect(syncOnClose({ syncDir: dir }).action).toBe('pushed');

    // Back on A, which has not changed anything since its own Push: it pulls B's copy and keeps the tender.
    db.prepare("UPDATE tenders SET status_notes = NULL WHERE id = 't-two-1'").run();
    asPc('pc-a', aPushedAt, null);
    expect((await syncOnLaunch({ syncDir: dir })).action).toBe('pulled');
    expect(has('t-two-scanned')).toBe(true);
  });
});
