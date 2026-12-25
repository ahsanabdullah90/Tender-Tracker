/**
 * OneDrive Machine-to-Machine Snapshot Sync (Phase 0B / R-2).
 * Exchanges atomic compact backup bundles (`VACUUM INTO`, ~3 MB), `sync-manifest.json`, and
 * `sync-marker.json` via `<OneDrive>\DNK Work\Tender Tracker Sync\` so two PCs share tenders,
 * fit scores, summaries, alerts, triage decisions, Firm Vault, and proposals while keeping each
 * PC's DPAPI-sealed API keys and portal logins isolated.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  OneDriveSyncAutoResult,
  OneDriveSyncPullResult,
  OneDriveSyncPushResult,
  OneDriveSyncStatus,
  SyncManifest,
  SyncMarker
} from '../../shared/types.js';
import {
  BackupRestoreError,
  LATEST_SCHEMA_VERSION,
  SYNC_LOCAL_LAST_CHANGED_AT_KEY,
  db,
  getAppSetting,
  getDefaultProfileId,
  getSyncSnapshotStats,
  initDatabase,
  isRestoreInProgress,
  lastSyncMs,
  latestRowWriteMs,
  restoreBackupBundle,
  setAppSetting,
  startOperatorChangeTracking,
  writeCompactBundle
} from '../db/index.js';
import { runWithProfile } from '../db/profileContext.js';
import { isPlainBackupFileName } from '../domain/backupPolicy.js';
import { resolveInsideRoot } from '../domain/zipArchive.js';
import { isDirectory } from './bidFolderFs.js';
import { getBidFolderSettings, oneDriveRoot } from './bidFolderSettings.js';
import { defaultBidFolderSync } from './bidFolderSync.js';
import { markDocumentsOnOtherPc } from './dossierOtherPc.js';
import { readOtherOpenNote, runOpenNote } from './onedrivePresence.js';
import {
  SYNC_MANIFEST_FILENAME,
  SYNC_MARKER_FILENAME,
  computeFileSha256,
  listSyncBundles,
  moveOrCopyAtomic,
  pruneOlderSyncBundles,
  readSyncManifest,
  readSyncMarker,
  writeJsonAtomic
} from './onedriveSyncFiles.js';

export { SYNC_MANIFEST_FILENAME, SYNC_MARKER_FILENAME };

export const SYNC_MACHINE_ID_KEY = 'sync_machine_id';
const SYNC_DIR_KEY = 'sync_dir';
export const SYNC_LAST_PUSH_AT_KEY = 'sync_last_push_at';
export const SYNC_LAST_PULL_AT_KEY = 'sync_last_pull_at';
const SYNC_LAST_MARKER_SHA256_KEY = 'sync_last_marker_sha256';
const SYNC_AUTO_PUSH_ON_SCAN_KEY = 'sync_auto_push_on_scan';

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

function getOrCreateMachineId(): string {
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
  const customDir = getAppSetting(SYNC_DIR_KEY)?.trim();
  if (customDir) return { dir: path.resolve(customDir) };
  const root = oneDriveRoot();
  if (!root || !isDirectory(root)) return { reason: 'OneDrive is not available on this PC.' };
  const work = path.join(root, 'DNK Work');
  if (!isDirectory(work)) return { reason: 'The OneDrive folder "DNK Work" was not found.' };
  return { dir: path.join(work, 'Tender Tracker Sync') };
}

/**
 * Raised by a Push when the latest snapshot in OneDrive is from another PC and this PC has not pulled it (F-4,
 * D2-3, R-2): pushing would replace that PC's work. A manual Push can repeat with `force`; automatic never does.
 */
export class SyncPushConflictError extends Error {
  constructor(readonly remote: SyncManifest) {
    super(
      `${remote.hostname} pushed a newer snapshot that this PC has not pulled. Pull it first, or push anyway to replace it.`
    );
    this.name = 'SyncPushConflictError';
  }
}

/** The latest snapshot is another PC's and is not the one this PC last pulled (that is, its work would be replaced). */
function remoteNotYetPulled(remote: SyncManifest | null, machineId: string, lastPullAt: string | null): boolean {
  if (!remote || remote.machineId === machineId) return false;
  return remote.publishedAt !== (lastPullAt || '');
}

/** Safeguard 4: marker file beside the copy changed since this PC's last sync (another PC pushed). */
function markerChangedSinceLastSync(
  marker: SyncMarker | null,
  lastKnownSha256: string | null,
  hasSyncedBefore: boolean
): boolean {
  if (!marker) return false;
  if (lastKnownSha256) return marker.sha256 !== lastKnownSha256;
  if (!hasSyncedBefore) return true;
  return marker.hostname !== os.hostname();
}

function fallbackManifestFromMarker(marker: SyncMarker): SyncManifest {
  return {
    machineId: 'other-pc',
    hostname: marker.hostname,
    publishedAt: marker.pushedAt,
    schemaVersion: LATEST_SCHEMA_VERSION,
    appVersion: readAppVersion(),
    bundleFile: '',
    tenderCount: 0,
    activePipelineCount: 0,
    vaultCardCount: 0,
    lastChangedAt: marker.lastChangedAt
  };
}

function formatStampUtc(date: Date): string {
  return date.toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
}

export function getOneDriveSyncStatus(opts: { syncDir?: string } = {}): OneDriveSyncStatus {
  const machineId = getOrCreateMachineId();
  const hostname = os.hostname();
  const lastPushAt = getAppSetting(SYNC_LAST_PUSH_AT_KEY) || null;
  const lastPullAt = getAppSetting(SYNC_LAST_PULL_AT_KEY) || null;
  const lastMarkerSha256 = getAppSetting(SYNC_LAST_MARKER_SHA256_KEY) || null;
  const autoPushOnScan = isAutoPushOnScanEnabled();
  startOperatorChangeTracking();
  const stats = getSyncSnapshotStats();

  // Recorded on operator actions and cleared by a Push or Pull, so no clock of either PC is compared.
  const localChangesSinceSync = stats.latestLocalWriteAt !== null;

  const resolved = resolveSyncDir(opts.syncDir);
  if ('reason' in resolved) {
    return {
      available: false,
      reason: resolved.reason,
      syncDir: null,
      syncDirExists: false,
      machineId,
      hostname,
      lastPushAt,
      lastPullAt,
      autoPushOnScan,
      localChangesSinceSync,
      latestLocalWriteAt: stats.latestLocalWriteAt,
      remoteManifest: null,
      remoteMarker: null,
      updateAvailable: false,
      rollbackCount: 0,
      pushWouldReplaceNewer: false,
      bothChanged: false,
      bidFoldersOnOtherPc: null,
      otherPcOpen: null
    };
  }

  const remoteManifest = readSyncManifest(resolved.dir);
  const remoteMarker = readSyncMarker(resolved.dir);
  const bundles = listSyncBundles(resolved.dir);
  const lastPullMs = lastPullAt ? Date.parse(lastPullAt) : 0;
  const remotePublishedMs = remoteManifest ? Date.parse(remoteManifest.publishedAt) : 0;
  const updateAvailable = Boolean(
    remoteManifest &&
    remoteManifest.machineId !== machineId &&
    (!lastPullAt || (Number.isFinite(remotePublishedMs) && remotePublishedMs > lastPullMs))
  );
  const pushWouldReplaceNewer =
    remoteNotYetPulled(remoteManifest, machineId, lastPullAt) ||
    markerChangedSinceLastSync(remoteMarker, lastMarkerSha256, Boolean(lastPushAt || lastPullAt));

  return {
    available: true,
    reason: null,
    syncDir: resolved.dir,
    syncDirExists: isDirectory(resolved.dir),
    machineId,
    hostname,
    lastPushAt,
    lastPullAt,
    autoPushOnScan,
    localChangesSinceSync,
    latestLocalWriteAt: stats.latestLocalWriteAt,
    remoteManifest,
    remoteMarker,
    updateAvailable,
    rollbackCount: bundles.length,
    pushWouldReplaceNewer,
    bothChanged: Boolean(updateAvailable && localChangesSinceSync),
    bidFoldersOnOtherPc:
      remoteManifest && remoteManifest.machineId !== machineId && remoteManifest.bidFoldersEnabled
        ? remoteManifest.hostname
        : null,
    otherPcOpen: readOtherOpenNote(resolved.dir)
  };
}

export function updateOneDriveSyncSettings(
  input: { autoPushOnScan?: boolean; syncDir?: string | null },
  opts: { syncDir?: string } = {}
): OneDriveSyncStatus {
  if (input.autoPushOnScan !== undefined) {
    setAppSetting(SYNC_AUTO_PUSH_ON_SCAN_KEY, input.autoPushOnScan ? 'true' : 'false');
  }
  if (input.syncDir !== undefined) {
    const trimmed = typeof input.syncDir === 'string' ? input.syncDir.trim() : '';
    setAppSetting(SYNC_DIR_KEY, trimmed || null);
  }
  return getOneDriveSyncStatus(opts);
}

/**
 * Writes this PC's single verified snapshot + marker to OneDrive.
 * Safeguards: (2) integrity_check + tenderCount > 0 before Push, (3) build temp file outside OneDrive
 * then rename/atomic-.partial into place and remove older copies, (4) refuse if marker/manifest changed.
 */
export function pushOneDriveSnapshot(
  opts: { syncDir?: string; now?: Date; force?: boolean } = {}
): OneDriveSyncPushResult {
  const resolved = resolveSyncDir(opts.syncDir);
  if ('reason' in resolved) {
    throw new BackupRestoreError(resolved.reason);
  }
  if (isRestoreInProgress()) {
    throw new BackupRestoreError('A restore or Pull is running. Try again when it has finished.');
  }

  // Safeguard 2: integrity_check + non-empty tenders before Push
  if (db.pragma('integrity_check', { simple: true }) !== 'ok') {
    throw new BackupRestoreError('Local database failed SQLite integrity_check; refusing to push.');
  }
  const stats = getSyncSnapshotStats();
  if (stats.tenderCount <= 0) {
    throw new BackupRestoreError('Local database has 0 tenders; refusing to push an empty database.');
  }

  const syncDir = resolved.dir;
  const machineId = getOrCreateMachineId();
  const lastPushAt = getAppSetting(SYNC_LAST_PUSH_AT_KEY) || null;
  const lastPullAt = getAppSetting(SYNC_LAST_PULL_AT_KEY) || null;
  const lastMarkerSha256 = getAppSetting(SYNC_LAST_MARKER_SHA256_KEY) || null;
  const existing = readSyncManifest(syncDir);
  const existingMarker = readSyncMarker(syncDir);

  if (!opts.force) {
    const manifestConflict = remoteNotYetPulled(existing, machineId, lastPullAt);
    const markerConflict = markerChangedSinceLastSync(
      existingMarker,
      lastMarkerSha256,
      Boolean(lastPushAt || lastPullAt)
    );
    if (manifestConflict || markerConflict) {
      const remote = existing ?? (existingMarker ? fallbackManifestFromMarker(existingMarker) : null);
      if (remote) throw new SyncPushConflictError(remote);
    }
  }

  fs.mkdirSync(syncDir, { recursive: true });
  const now = opts.now ?? new Date();
  const stamp = formatStampUtc(now);
  let bundleFile = `tender_tracker_sync_${stamp}_bundle.zip`;
  for (let n = 2; fs.existsSync(path.resolve(syncDir, bundleFile)); n++) {
    bundleFile = `tender_tracker_sync_${stamp}-${n}_bundle.zip`;
  }

  // Safeguard 3: build compact bundle in a temp folder OUTSIDE OneDrive, then rename into place
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-onedrive-push-'));
  let sizeBytes = 0;
  let sha256 = '';
  try {
    const tmpBundlePath = path.resolve(tmpRoot, bundleFile);
    ({ sizeBytes } = writeCompactBundle(db, tmpBundlePath));
    sha256 = computeFileSha256(tmpBundlePath);
    const finalBundlePath = path.resolve(syncDir, bundleFile);
    moveOrCopyAtomic(tmpBundlePath, finalBundlePath);

    const lastChangedAt = stats.latestLocalWriteAt ?? now.toISOString();
    const manifest: SyncManifest = {
      machineId,
      hostname: os.hostname(),
      publishedAt: now.toISOString(),
      schemaVersion: LATEST_SCHEMA_VERSION,
      appVersion: readAppVersion(),
      bundleFile,
      tenderCount: stats.tenderCount,
      activePipelineCount: stats.activePipelineCount,
      vaultCardCount: stats.vaultCardCount,
      // The sync routes carry no profile; the manifest flag is the first profile's, as it always was.
      bidFoldersEnabled: runWithProfile(getDefaultProfileId(), () => getBidFolderSettings().enabled),
      lastChangedAt
    };
    const marker: SyncMarker = {
      hostname: os.hostname(),
      pushedAt: manifest.publishedAt,
      lastChangedAt,
      sha256
    };

    writeJsonAtomic(tmpRoot, path.resolve(syncDir, SYNC_MANIFEST_FILENAME), manifest);
    writeJsonAtomic(tmpRoot, path.resolve(syncDir, SYNC_MARKER_FILENAME), marker);

    // Keep exactly 1 sync snapshot copy in OneDrive
    const pruned = pruneOlderSyncBundles(syncDir, bundleFile);

    setAppSetting(SYNC_LAST_PUSH_AT_KEY, manifest.publishedAt);
    setAppSetting(SYNC_LAST_MARKER_SHA256_KEY, sha256);
    setAppSetting(SYNC_LOCAL_LAST_CHANGED_AT_KEY, null);
    return {
      success: true,
      manifest,
      sizeBytes,
      pruned,
      status: getOneDriveSyncStatus(opts)
    };
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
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

  // D2-8: a snapshot from a newer app version cannot be opened here; say so before anything is touched
  if (remoteManifest.schemaVersion > LATEST_SCHEMA_VERSION) {
    throw new BackupRestoreError(
      `This snapshot was made by a newer version of the app (${remoteManifest.appVersion}). Update the app on this PC first, then Pull again.`
    );
  }

  const status = getOneDriveSyncStatus(opts);
  if (!opts.force) {
    // D2-3: a snapshot older than this PC's own last Push would bring older work back
    const lastPushMs = Date.parse(status.lastPushAt || '') || 0;
    const olderThanOwnPush =
      remoteManifest.machineId !== status.machineId && lastPushMs > Date.parse(remoteManifest.publishedAt);
    if (olderThanOwnPush || status.localChangesSinceSync) {
      return {
        success: false,
        needsConfirmation: true,
        confirmReason: olderThanOwnPush ? 'older_snapshot' : 'local_changes',
        manifest: remoteManifest,
        status
      };
    }
  }

  // Safeguard 1 (pre-sync safety copy outside OneDrive) + Safeguard 2 (integrity_check & tenderCount > 0)
  const restore = await restoreBackupBundle(remoteManifest.bundleFile, {
    bundlePath,
    safetyLabel: 'pre-sync',
    preserveLocalSecrets: true,
    requireNonEmptyTenders: true,
    postRestore:
      opts.postRestore ??
      (() => {
        initDatabase();
        markDocumentsOnOtherPc(); // before the lock is released, so no clean-up can drop the lists first
      })
  });

  setAppSetting(SYNC_LAST_PULL_AT_KEY, remoteManifest.publishedAt);
  setAppSetting(SYNC_LOCAL_LAST_CHANGED_AT_KEY, null);
  const remoteMarker = readSyncMarker(syncDir);
  setAppSetting(SYNC_LAST_MARKER_SHA256_KEY, remoteMarker?.sha256 ?? computeFileSha256(bundlePath));
  defaultBidFolderSync.skipNextSweep();
  // F-3: documents are not in a snapshot, so keep their list entries and mark them as "on the other PC"
  markDocumentsOnOtherPc();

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

/**
 * R-2 Launch sync: if remote is newer and local is unchanged since last sync -> auto Pull;
 * if both changed -> do nothing and leave for operator confirmation.
 */
export async function syncOnLaunch(opts: { syncDir?: string } = {}): Promise<OneDriveSyncAutoResult> {
  const status = getOneDriveSyncStatus(opts);
  if (!status.available) return { action: 'skipped', reason: status.reason || 'unavailable' };
  if (!status.remoteManifest) return { action: 'skipped', reason: 'no_remote_snapshot' };
  if (!status.updateAvailable) return { action: 'skipped', reason: 'up_to_date' };
  if (status.localChangesSinceSync) {
    console.warn(
      `[OneDriveSync] Launch sync skipped: both this PC and ${status.remoteManifest.hostname} have changes. Operator confirmation needed.`
    );
    return { action: 'conflict', reason: 'both_changed' };
  }
  try {
    const res = await pullOneDriveSnapshot({ syncDir: opts.syncDir, force: false });
    if (res.needsConfirmation) return { action: 'conflict', reason: res.confirmReason || 'needs_confirmation' };
    console.log(`[OneDriveSync] Auto-pulled newer snapshot from ${res.manifest.hostname} on launch.`);
    return { action: 'pulled', reason: 'remote_newer' };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[OneDriveSync] Launch auto-pull skipped: ${msg}`);
    return { action: 'skipped', reason: msg };
  }
}

/**
 * R-2 Close sync: if anything is new here, scan results included -> auto Push (unless conflict -> skip safely).
 */
export function syncOnClose(opts: { syncDir?: string } = {}): OneDriveSyncAutoResult {
  const status = getOneDriveSyncStatus(opts);
  if (!status.available) return { action: 'skipped', reason: status.reason || 'unavailable' };
  // What a scan found is pushed too, or the other PC never gets it and the next Pull removes it here (U-1).
  if (!status.localChangesSinceSync && latestRowWriteMs() <= lastSyncMs()) {
    return { action: 'skipped', reason: 'no_local_changes' };
  }
  if (status.pushWouldReplaceNewer) {
    console.warn('[OneDriveSync] Close sync skipped: remote snapshot is newer and not yet pulled.');
    return { action: 'conflict', reason: 'remote_newer' };
  }
  try {
    const res = pushOneDriveSnapshot({ syncDir: opts.syncDir, force: false });
    console.log(`[OneDriveSync] Auto-pushed snapshot (${res.manifest.tenderCount} tenders) on close.`);
    return { action: 'pushed', reason: 'local_newer' };
  } catch (err) {
    if (err instanceof SyncPushConflictError) {
      console.warn(`[OneDriveSync] Close sync skipped: ${err.message}`);
      return { action: 'conflict', reason: 'remote_newer' };
    }
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[OneDriveSync] Close auto-push skipped: ${msg}`);
    return { action: 'skipped', reason: msg };
  }
}

/** Says "open on this PC" beside the snapshot while the app runs (UP-9); returns the function that removes it. */
export function startOpenNote(opts: { syncDir?: string } = {}): () => void {
  return runOpenNote(
    () => {
      const resolved = resolveSyncDir(opts.syncDir);
      return 'dir' in resolved ? resolved.dir : null;
    },
    getOrCreateMachineId(),
    () => Boolean(getAppSetting(SYNC_LAST_PUSH_AT_KEY) || getAppSetting(SYNC_LAST_PULL_AT_KEY))
  );
}
