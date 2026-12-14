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
  savePortalCredentials,
  setAppSetting,
  updatePortalHealth
} from '../../src/server/db/index.js';
import {
  SYNC_LAST_PULL_AT_KEY,
  SYNC_MACHINE_ID_KEY,
  SYNC_MANIFEST_FILENAME,
  getOneDriveSyncStatus,
  pullOneDriveSnapshot,
  pushOneDriveSnapshot,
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
      "DELETE FROM app_settings WHERE key IN ('sync_machine_id','sync_last_push_at','sync_last_pull_at','sync_auto_push_on_scan','deepseek_api_key','anthropic_api_key','bid_folders_root','bid_folders_enabled')"
    ).run();
    cleanEnv();
  });

  afterEach(() => {
    cleanEnv();
  });

  it('pushes atomic snapshot + manifest, retains newest 4 bundles, and detects remote updates', () => {
    const dir = syncRoot();
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, pipeline_status, ingestion_status)
       VALUES ('t-sync-1', 't-sync-1', 'sppra', 'SPPRA', 'Solar Microgrid', 'Energy Dept', 'https://example.com/1', 'Under Review', 'ready')`
    ).run();

    for (let i = 0; i < 6; i++) {
      pushOneDriveSnapshot({ syncDir: dir, now: new Date(Date.UTC(2026, 11, 14, 10, i, 0)) });
    }

    const zips = fs.readdirSync(dir).filter(f => f.endsWith('.zip'));
    expect(zips).toHaveLength(4);
    expect(fs.existsSync(path.join(dir, SYNC_MANIFEST_FILENAME))).toBe(true);
    expect(fs.readdirSync(dir).some(f => f.endsWith('.part'))).toBe(false);

    const statusOwn = getOneDriveSyncStatus({ syncDir: dir });
    expect(statusOwn.available).toBe(true);
    expect(statusOwn.remoteManifest?.tenderCount).toBe(1);
    expect(statusOwn.remoteManifest?.activePipelineCount).toBe(1);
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
});
