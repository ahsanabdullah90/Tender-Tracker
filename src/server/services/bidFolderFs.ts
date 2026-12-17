/**
 * Filesystem helpers for OneDrive bid folders: the hidden `.tender-tracker.json` marker, marker discovery under the
 * root, hidden in-place writes, and Recycle Bin / Explorer calls. Used by `bidFolderSync.ts`.
 */
import { spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { reportIgnoredError } from '../../shared/errors.js';
import type { BrowseFolderResult } from '../../shared/bidFolderTypes.js';
import { STAGE_FOLDERS, stageFolderNames, type StageFolder } from '../domain/bidFolderStages.js';

export const BID_FOLDER_MARKER = '.tender-tracker.json';
/** How deep below the root a marker is searched for (root\stage\folder = 2). */
const MAX_SCAN_DEPTH = 3;

/** One portal listing of the opportunity a folder holds (marker v2). */
export interface BidFolderListing {
  tenderId: string;
  portal: string | null;
  title: string;
  reference: string | null;
  addedAt: string;
}

/** v1 has one tender; v2 adds `listings` (one per portal listing). `tenderId`/`title`/`reference` stay the first. */
export interface BidFolderMarker {
  app: 'tender-tracker';
  version: 1 | 2;
  tenderId: string;
  title: string;
  reference: string | null;
  createdAt: string;
  shortcutWritten?: boolean;
  copied: { sha256: string; name: string }[];
  listings?: BidFolderListing[];
}

/** The listings of a marker; a v1 marker reads as one listing. */
export function markerListings(marker: BidFolderMarker): BidFolderListing[] {
  if (Array.isArray(marker.listings) && marker.listings.length > 0) return marker.listings;
  return [
    {
      tenderId: marker.tenderId,
      portal: null,
      title: marker.title,
      reference: marker.reference,
      addedAt: marker.createdAt
    }
  ];
}

export function isDirectory(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    /* missing or unreadable path */
    return false;
  }
}

/**
 * The folder on disk that holds `stage`: `<root>\<stage>`, or for Submitted the old `<root>\Applied` until the
 * operator renames it. Null when neither exists (the app never creates stage folders).
 */
export function stageDir(root: string, stage: StageFolder): string | null {
  for (const name of stageFolderNames(stage)) {
    const dir = path.join(root, name);
    if (isDirectory(dir)) return dir;
  }
  return null;
}

export function isInside(root: string, target: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** Plain-language error for a folder operation; an open (locked) file gets a "close it and we retry" message. */
export const lockedMessage = (err: { code?: string; message?: string }, action: string) =>
  err.code === 'EBUSY' || err.code === 'EPERM' || err.code === 'EACCES'
    ? `Couldn't ${action}, a file is open. Close it and the app will retry.`
    : err.message || String(err);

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
  if (process.platform !== 'win32' || process.env.VITEST) return;
  const child = spawn('explorer.exe', [dirPath], { detached: true, stdio: 'ignore', windowsHide: false });
  child.on('error', err => reportIgnoredError('BidFolders', err));
  child.unref();
}

/**
 * Opens the native Windows folder picker (`System.Windows.Forms.FolderBrowserDialog`) in an STA PowerShell process.
 * Returns `{ path: null, cancelled: true, unsupported: true }` on non-Windows hosts or inside tests.
 */
export function pickFolderInDialog(
  options: { title?: string; initialPath?: string } = {}
): Promise<BrowseFolderResult> {
  if (process.platform !== 'win32' || process.env.VITEST) {
    return Promise.resolve({ path: null, cancelled: true, unsupported: true });
  }
  return new Promise(resolve => {
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '[System.Windows.Forms.Application]::EnableVisualStyles()',
      '$dlg = New-Object System.Windows.Forms.FolderBrowserDialog',
      'if ($env:TT_BROWSE_TITLE) { $dlg.Description = $env:TT_BROWSE_TITLE }',
      'if ($env:TT_BROWSE_INIT -and (Test-Path -LiteralPath $env:TT_BROWSE_INIT -PathType Container)) { $dlg.SelectedPath = $env:TT_BROWSE_INIT }',
      '$dlg.ShowNewFolderButton = $true',
      '$owner = New-Object System.Windows.Forms.Form',
      '$owner.TopMost = $true',
      '$result = $dlg.ShowDialog($owner)',
      '$owner.Dispose()',
      'if ($result -eq [System.Windows.Forms.DialogResult]::OK -and $dlg.SelectedPath) {',
      '  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      '  [Console]::Write($dlg.SelectedPath)',
      '}'
    ].join('; ');
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', script], {
      env: {
        ...process.env,
        TT_BROWSE_TITLE: options.title ?? '',
        TT_BROWSE_INIT: options.initialPath ?? ''
      },
      windowsHide: true
    });
    let stdout = '';
    child.stdout.on('data', chunk => {
      stdout += String(chunk);
    });
    child.on('error', err => {
      reportIgnoredError('FolderPicker', err);
      resolve({ path: null, cancelled: true, unsupported: true });
    });
    child.on('close', code => {
      const selected = stdout.trim();
      if (code === 0 && selected) resolve({ path: selected, cancelled: false });
      else resolve({ path: null, cancelled: true });
    });
  });
}

/** Creates any missing fixed stage folders under `root` on explicit operator request (never called automatically). */
export function createMissingStageFolders(root: string): string[] {
  const created: string[] = [];
  for (const stage of STAGE_FOLDERS) {
    if (!stageDir(root, stage)) {
      fs.mkdirSync(path.join(root, stage));
      created.push(stage);
    }
  }
  return created;
}

function hideFile(filePath: string): void {
  if (process.platform !== 'win32') return;
  const child = spawn('attrib', ['+h', filePath], { stdio: 'ignore', windowsHide: true });
  child.on('error', err => reportIgnoredError('BidFolders', err));
}

/** Writes a (possibly hidden) file in place: Windows refuses to truncate-and-recreate a hidden file. */
function writeInPlace(filePath: string, content: string): void {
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
    if (!parsed || parsed.app !== 'tender-tracker' || typeof parsed.tenderId !== 'string') return null;
    if (!Array.isArray(parsed.copied)) parsed.copied = [];
    return parsed;
  } catch {
    /* no marker, or one the operator edited by hand */
    return null;
  }
}

/** Writes the marker as version 2 (a v1 marker gains its one listing). */
export function writeMarker(folder: string, marker: BidFolderMarker): void {
  const v2: BidFolderMarker = { ...marker, version: 2, listings: markerListings(marker) };
  writeInPlace(path.join(folder, BID_FOLDER_MARKER), `${JSON.stringify(v2, null, 2)}\n`);
}

export interface MarkedFolder {
  dir: string;
  marker: BidFolderMarker;
}

/** Every folder under `root` (up to three levels) that carries a Tender Tracker marker, duplicates included. */
export function scanMarkedFolders(root: string): MarkedFolder[] {
  const found: MarkedFolder[] = [];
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
      if (marker) found.push({ dir, marker });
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

/** Tender id -> its folder, for every listing of every folder (the first one found when two folders carry an id). */
export function findMarkedFolders(root: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const { dir, marker } of scanMarkedFolders(root)) {
    for (const listing of markerListings(marker)) {
      if (!found.has(listing.tenderId)) found.set(listing.tenderId, dir);
    }
  }
  return found;
}

/** Counts files in a bid folder outside `docsSubfolder`, the marker and the portal shortcut (the operator's work). */
export function countOwnFiles(folder: string, docsSubfolder: string, shortcut: string): number {
  let count = 0;
  const walk = (dir: string, top: boolean) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      /* unreadable folder; nothing to count */
      return;
    }
    for (const entry of entries) {
      if (top && (entry.name === docsSubfolder || entry.name === BID_FOLDER_MARKER || entry.name === shortcut))
        continue;
      if (entry.isDirectory()) walk(path.join(dir, entry.name), false);
      else if (entry.isFile()) count++;
    }
  };
  walk(folder, true);
  return count;
}
