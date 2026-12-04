/**
 * Filesystem helpers for OneDrive bid folders: the hidden `.tender-tracker.json` marker, marker discovery under the
 * root, hidden in-place writes, and Recycle Bin / Explorer calls. Used by `bidFolderSync.ts`.
 */
import { spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { reportIgnoredError } from '../../shared/errors.js';

export const BID_FOLDER_MARKER = '.tender-tracker.json';
/** How deep below the root a marker is searched for (root\stage\folder = 2). */
const MAX_SCAN_DEPTH = 3;

export interface BidFolderMarker {
  app: 'tender-tracker';
  version: 1;
  tenderId: string;
  title: string;
  reference: string | null;
  createdAt: string;
  shortcutWritten?: boolean;
  copied: { sha256: string; name: string }[];
}

export function isDirectory(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    /* missing or unreadable path */
    return false;
  }
}

export function isInside(root: string, target: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** Sends a folder to the Windows Recycle Bin (never a permanent delete); plain removal elsewhere. */
export function recycleDirectory(dirPath: string): Promise<void> {
  if (process.platform !== 'win32') {
    fs.rmSync(dirPath, { recursive: true, force: true });
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const script =
      'Add-Type -AssemblyName Microsoft.VisualBasic; ' +
      "[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($env:TT_RECYCLE_PATH, 'OnlyErrorDialogs', 'SendToRecycleBin')";
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...process.env, TT_RECYCLE_PATH: dirPath },
      windowsHide: true
    });
    let stderr = '';
    child.stderr.on('data', chunk => (stderr += String(chunk)));
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0 && !fs.existsSync(dirPath)) resolve();
      else reject(new Error(stderr.trim() || `Recycle Bin move failed (exit ${code})`));
    });
  });
}

export function openInExplorer(dirPath: string): void {
  if (process.platform !== 'win32') return;
  const child = spawn('explorer.exe', [dirPath], { detached: true, stdio: 'ignore', windowsHide: false });
  child.on('error', err => reportIgnoredError('BidFolders', err));
  child.unref();
}

function hideFile(filePath: string): void {
  if (process.platform !== 'win32') return;
  const child = spawn('attrib', ['+h', filePath], { stdio: 'ignore', windowsHide: true });
  child.on('error', err => reportIgnoredError('BidFolders', err));
}

/** Writes a (possibly hidden) file in place: Windows refuses to truncate-and-recreate a hidden file. */
export function writeInPlace(filePath: string, content: string): void {
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, content, 'utf8');
    hideFile(filePath);
    return;
  }
  const fd = fs.openSync(filePath, 'r+');
  try {
    const data = Buffer.from(content, 'utf8');
    fs.ftruncateSync(fd, 0);
    fs.writeSync(fd, data, 0, data.length, 0);
  } finally {
    fs.closeSync(fd);
  }
}

export function readMarker(folder: string): BidFolderMarker | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(folder, BID_FOLDER_MARKER), 'utf8')) as BidFolderMarker;
    return parsed && parsed.app === 'tender-tracker' && typeof parsed.tenderId === 'string' ? parsed : null;
  } catch {
    /* no marker, or one the operator edited by hand */
    return null;
  }
}

export function writeMarker(folder: string, marker: BidFolderMarker): void {
  writeInPlace(path.join(folder, BID_FOLDER_MARKER), `${JSON.stringify(marker, null, 2)}\n`);
}

/** Finds every folder under `root` (up to three levels) that carries a Tender Tracker marker. */
export function findMarkedFolders(root: string): Map<string, string> {
  const found = new Map<string, string>();
  const walk = (dir: string, depth: number) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      /* unreadable folder (permissions, OneDrive offline); skip it */
      return;
    }
    if (depth > 0 && entries.some(e => e.isFile() && e.name === BID_FOLDER_MARKER)) {
      const marker = readMarker(dir);
      if (marker && !found.has(marker.tenderId)) found.set(marker.tenderId, dir);
      return;
    }
    if (depth >= MAX_SCAN_DEPTH) return;
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith('.')) walk(path.join(dir, entry.name), depth + 1);
    }
  };
  if (root && isDirectory(root)) walk(root, 0);
  return found;
}
