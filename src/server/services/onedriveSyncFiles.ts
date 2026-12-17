/** File, manifest, and marker helpers for OneDrive machine-to-machine snapshot sync (R-2). */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { SyncManifest, SyncMarker } from '../../shared/types.js';

export const SYNC_MANIFEST_FILENAME = 'sync-manifest.json';
export const SYNC_MARKER_FILENAME = 'sync-marker.json';
export const SYNC_BUNDLE_RE = /^tender_tracker_sync_\d{8}_\d{6}(?:-\d+)?_bundle\.zip$/i;

export function computeFileSha256(filePath: string): string {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(64 * 1024);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

export function isValidSyncManifest(raw: unknown): raw is SyncManifest {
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

export function isValidSyncMarker(raw: unknown): raw is SyncMarker {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const m = raw as Record<string, unknown>;
  return (
    typeof m.hostname === 'string' &&
    typeof m.pushedAt === 'string' &&
    Number.isFinite(Date.parse(m.pushedAt)) &&
    (m.lastChangedAt === null || typeof m.lastChangedAt === 'string') &&
    typeof m.sha256 === 'string' &&
    m.sha256.length > 0
  );
}

export function readSyncMarker(syncDir: string): SyncMarker | null {
  const markerPath = path.resolve(syncDir, SYNC_MARKER_FILENAME);
  try {
    if (!fs.existsSync(markerPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(markerPath, 'utf8')) as unknown;
    return isValidSyncMarker(parsed) ? parsed : null;
  } catch {
    /* unreadable or partial marker */
    return null;
  }
}

/**
 * Places `srcPath` (written outside OneDrive) at `destPath` in one step via `renameSync`, or on cross-drive
 * moves (`EXDEV`) copies to `<destPath>.partial` inside the folder and atomically renames it into place.
 */
export function moveOrCopyAtomic(srcPath: string, destPath: string): void {
  try {
    fs.renameSync(srcPath, destPath);
    return;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code !== 'EXDEV') throw err;
  }
  const partialPath = `${destPath}.partial`;
  try {
    fs.copyFileSync(srcPath, partialPath);
    fs.renameSync(partialPath, destPath);
  } catch (err) {
    try {
      fs.rmSync(partialPath, { force: true });
    } catch {
      /* best-effort cleanup of failed partial copy */
    }
    throw err;
  }
}

export function writeJsonAtomic(tmpDir: string, destPath: string, payload: unknown): void {
  const tmpFile = path.resolve(tmpDir, `${path.basename(destPath)}.tmp`);
  fs.writeFileSync(tmpFile, JSON.stringify(payload, null, 2), 'utf8');
  moveOrCopyAtomic(tmpFile, destPath);
}

export function listSyncBundles(syncDir: string): Array<{ name: string; mtimeMs: number }> {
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

/** Removes all older snapshot bundles (retaining only `keepBundleFile`) and any stale `.part`/`.partial` files. */
export function pruneOlderSyncBundles(syncDir: string, keepBundleFile: string): string[] {
  const pruned: string[] = [];
  for (const old of listSyncBundles(syncDir)) {
    if (old.name === keepBundleFile) continue;
    try {
      fs.rmSync(path.resolve(syncDir, old.name), { force: true });
      pruned.push(old.name);
    } catch {
      /* OneDrive may briefly hold a file lock; retry next push */
    }
  }
  return pruned;
}
