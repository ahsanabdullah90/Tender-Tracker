/**
 * OneDrive Machine-to-Machine Snapshot Sync (Phase 0B).
 * Exchanges atomic compact backup bundles (`VACUUM INTO`, ~3 MB) and `sync-manifest.json`
 * via `<OneDrive>\DNK Work\Tender Tracker Sync\` so two PCs share tenders, fit scores,
 * summaries, alerts, triage decisions, Firm Vault, and proposals while keeping each PC's
 * DPAPI-sealed API keys and portal logins isolated.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  OneDriveSyncPullResult,
  OneDriveSyncPushResult,
  OneDriveSyncStatus,
  SyncManifest
} from '../../shared/types.js';
import {
  BackupRestoreError,
  LATEST_SCHEMA_VERSION,
  db,
  getAppSetting,
  getSyncSnapshotStats,
  initDatabase,
  restoreBackupBundle,
  setAppSetting,
  writeCompactBundle
} from '../db/index.js';
import { isPlainBackupFileName } from '../domain/backupPolicy.js';
import { resolveInsideRoot } from '../domain/zipArchive.js';
import { isDirectory } from './bidFolderFs.js';
import { oneDriveRoot } from './bidFolderSettings.js';
import { defaultBidFolderSync } from './bidFolderSync.js';

export const SYNC_MACHINE_ID_KEY = 'sync_machine_id';
export const SYNC_LAST_PUSH_AT_KEY = 'sync_last_push_at';
export const SYNC_LAST_PULL_AT_KEY = 'sync_last_pull_at';
export const SYNC_AUTO_PUSH_ON_SCAN_KEY = 'sync_auto_push_on_scan';

export const SYNC_MANIFEST_FILENAME = 'sync-manifest.json';
export const SYNC_MAX_BUNDLES = 4;
export const SYNC_BUNDLE_RE = /^tender_tracker_sync_\d{8}_\d{6}(?:-\d+)?_bundle\.zip$/i;

function readAppVersion(): string {
  try {
    const pkgPath = path.resolve(process.cwd(), 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: unknown };
    if (typeof pkg.version === 'string' && pkg.version.trim()) return pkg.version.trim();
  } catch {
    /* fallback when launched outside repo root */
  }
  return '1.9.0';
}

export function getOrCreateMachineId(): string {
  const existing = getAppSetting(SYNC_MACHINE_ID_KEY)?.trim();
  if (existing) return existing;
  const created = crypto.randomUUID();
  setAppSetting(SYNC_MACHINE_ID_KEY, created);
  return created;
}

export function isAutoPushOnScanEnabled(): boolean {
  return getAppSetting(SYNC_AUTO_PUSH_ON_SCAN_KEY) === 'true';
}

export function resolveSyncDir(overrideDir?: string): { dir: string } | { reason: string } {
  if (overrideDir) return { dir: path.resolve(overrideDir) };
  const root = oneDriveRoot();
  if (!root || !isDirectory(root)) return { reason: 'OneDrive is not available on this PC.' };
  const work = path.join(root, 'DNK Work');
  if (!isDirectory(work)) return { reason: 'The OneDrive folder "DNK Work" was not found.' };
  return { dir: path.join(work, 'Tender Tracker Sync') };
}

function isValidSyncManifest(raw: unknown): raw is SyncManifest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const m = raw as Record<string, unknown>;
  return (
    typeof m.machineId === 'string' &&
    m.machineId.length > 0 &&
    typeof m.hostname === 'string' &&
    typeof m.publishedAt === 'string' &&
    Number.isFinite(Date.parse(m.publishedAt)) &&
    typeof m.schemaVersion === 'number' &&
    typeof m.appVersion === 'string' &&
    typeof m.bundleFile === 'string' &&
    m.bundleFile.length > 0 &&
    typeof m.tenderCount === 'number' &&
    typeof m.activePipelineCount === 'number' &&
    typeof m.vaultCardCount === 'number'
  );
}

export function readSyncManifest(syncDir: string): SyncManifest | null {
  const manifestPath = path.resolve(syncDir, SYNC_MANIFEST_FILENAME);
  try {
    if (!fs.existsSync(manifestPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as unknown;
    return isValidSyncManifest(parsed) ? parsed : null;
  } catch {
    /* unreadable or partial manifest */
    return null;
  }
}

function listSyncBundles(syncDir: string): Array<{ name: string; mtimeMs: number }> {
  if (!fs.existsSync(syncDir)) return [];
  return fs
    .readdirSync(syncDir, { withFileTypes: true })
    .filter(e => e.isFile() && SYNC_BUNDLE_RE.test(e.name))
    .map(e => ({
      name: e.name,
      mtimeMs: fs.statSync(path.resolve(syncDir, e.name)).mtimeMs
    }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
}

function formatStampUtc(date: Date): string {
  return date.toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
}

export function getOneDriveSyncStatus(opts: { syncDir?: string } = {}): OneDriveSyncStatus {
  const machineId = getOrCreateMachineId();
  const hostname = os.hostname();
  const lastPushAt = getAppSetting(SYNC_LAST_PUSH_AT_KEY) || null;
  const lastPullAt = getAppSetting(SYNC_LAST_PULL_AT_KEY) || null;
  const autoPushOnScan = isAutoPushOnScanEnabled();
  const stats = getSyncSnapshotStats();

  const lastSyncMs = Math.max(Date.parse(lastPushAt || '') || 0, Date.parse(lastPullAt || '') || 0);
  const latestWriteMs = stats.latestLocalWriteAt ? Date.parse(stats.latestLocalWriteAt) : 0;
  const localChangesSinceSync = Boolean(
    stats.latestLocalWriteAt &&
    ((lastSyncMs === 0 && stats.tenderCount > 0) || (lastSyncMs > 0 && latestWriteMs > lastSyncMs))
  );

  const resolved = resolveSyncDir(opts.syncDir);
  if ('reason' in resolved) {
    return {
      available: false,
      reason: resolved.reason,
      syncDir: null,
      machineId,
      hostname,
      lastPushAt,
      lastPullAt,
      autoPushOnScan,
      localChangesSinceSync,
      latestLocalWriteAt: stats.latestLocalWriteAt,
      remoteManifest: null,
      updateAvailable: false,
      rollbackCount: 0
    };
  }

  const remoteManifest = readSyncManifest(resolved.dir);
  const bundles = listSyncBundles(resolved.dir);
  const lastPullMs = lastPullAt ? Date.parse(lastPullAt) : 0;
  const remotePublishedMs = remoteManifest ? Date.parse(remoteManifest.publishedAt) : 0;
  const updateAvailable = Boolean(
    remoteManifest &&
    remoteManifest.machineId !== machineId &&
    (!lastPullAt || (Number.isFinite(remotePublishedMs) && remotePublishedMs > lastPullMs))
  );

  return {
    available: true,
    reason: null,
    syncDir: resolved.dir,
    machineId,
    hostname,
    lastPushAt,
    lastPullAt,
    autoPushOnScan,
    localChangesSinceSync,
    latestLocalWriteAt: stats.latestLocalWriteAt,
    remoteManifest,
    updateAvailable,
    rollbackCount: bundles.length
  };
}

export function updateOneDriveSyncSettings(
  input: { autoPushOnScan?: boolean },
  opts: { syncDir?: string } = {}
): OneDriveSyncStatus {
  if (input.autoPushOnScan !== undefined) {
    setAppSetting(SYNC_AUTO_PUSH_ON_SCAN_KEY, input.autoPushOnScan ? 'true' : 'false');
  }
  return getOneDriveSyncStatus(opts);
}

export function pushOneDriveSnapshot(opts: { syncDir?: string; now?: Date } = {}): OneDriveSyncPushResult {
  const resolved = resolveSyncDir(opts.syncDir);
  if ('reason' in resolved) {
    throw new BackupRestoreError(resolved.reason);
  }
  const syncDir = resolved.dir;
  fs.mkdirSync(syncDir, { recursive: true });

  const now = opts.now ?? new Date();
  const stamp = formatStampUtc(now);
  let bundleFile = `tender_tracker_sync_${stamp}_bundle.zip`;
  for (let n = 2; fs.existsSync(path.resolve(syncDir, bundleFile)); n++) {
    bundleFile = `tender_tracker_sync_${stamp}-${n}_bundle.zip`;
  }

  const finalBundlePath = path.resolve(syncDir, bundleFile);
  const partBundlePath = `${finalBundlePath}.part`;
  const { sizeBytes } = writeCompactBundle(db, partBundlePath);
  fs.renameSync(partBundlePath, finalBundlePath);

  const stats = getSyncSnapshotStats();
  const manifest: SyncManifest = {
    machineId: getOrCreateMachineId(),
    hostname: os.hostname(),
    publishedAt: now.toISOString(),
    schemaVersion: LATEST_SCHEMA_VERSION,
    appVersion: readAppVersion(),
    bundleFile,
    tenderCount: stats.tenderCount,
    activePipelineCount: stats.activePipelineCount,
    vaultCardCount: stats.vaultCardCount
  };

  const manifestPath = path.resolve(syncDir, SYNC_MANIFEST_FILENAME);
  const partManifestPath = `${manifestPath}.part`;
  fs.writeFileSync(partManifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  fs.renameSync(partManifestPath, manifestPath);

  // Retain latest + 3 rollback copies
  const pruned: string[] = [];
  const allBundles = listSyncBundles(syncDir).filter(b => b.name !== bundleFile);
  for (const old of allBundles.slice(Math.max(0, SYNC_MAX_BUNDLES - 1))) {
    try {
      fs.rmSync(path.resolve(syncDir, old.name), { force: true });
      pruned.push(old.name);
    } catch {
      /* OneDrive may briefly hold a file lock; retry next push */
    }
  }

  setAppSetting(SYNC_LAST_PUSH_AT_KEY, manifest.publishedAt);
  return {
    success: true,
    manifest,
    sizeBytes,
    pruned,
    status: getOneDriveSyncStatus(opts)
  };
}

export async function pullOneDriveSnapshot(
  opts: { syncDir?: string; force?: boolean; postRestore?: () => void } = {}
): Promise<OneDriveSyncPullResult> {
  const resolved = resolveSyncDir(opts.syncDir);
  if ('reason' in resolved) {
    throw new BackupRestoreError(resolved.reason);
  }
  const syncDir = resolved.dir;
  const remoteManifest = readSyncManifest(syncDir);
  if (!remoteManifest) {
    throw new BackupRestoreError('No OneDrive sync snapshot (sync-manifest.json) was found.');
  }
  if (!isPlainBackupFileName(remoteManifest.bundleFile, /\.zip$/i)) {
    throw new BackupRestoreError('Invalid bundle filename in sync-manifest.json.');
  }
  const bundlePath = resolveInsideRoot(syncDir, remoteManifest.bundleFile);
  if (!bundlePath || !fs.existsSync(bundlePath)) {
    throw new BackupRestoreError(`Snapshot bundle ${remoteManifest.bundleFile} is missing from OneDrive.`);
  }

  const status = getOneDriveSyncStatus(opts);
  if (status.localChangesSinceSync && !opts.force) {
    return {
      success: false,
      needsConfirmation: true,
      manifest: remoteManifest,
      status
    };
  }

  const restore = await restoreBackupBundle(remoteManifest.bundleFile, {
    bundlePath,
    safetyLabel: 'pre-sync',
    preserveLocalSecrets: true,
    postRestore: opts.postRestore ?? (() => initDatabase())
  });

  setAppSetting(SYNC_LAST_PULL_AT_KEY, remoteManifest.publishedAt);
  defaultBidFolderSync.skipNextSweep();

  return {
    success: true,
    needsConfirmation: false,
    manifest: remoteManifest,
    restore: {
      restoredFrom: restore.restoredFrom,
      safetyBackup: restore.safetyBackup,
      vaultFiles: restore.vaultFiles,
      proposalFiles: restore.proposalFiles
    },
    status: getOneDriveSyncStatus(opts)
  };
}
