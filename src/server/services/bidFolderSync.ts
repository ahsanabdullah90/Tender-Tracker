/**
 * OneDrive bid folders: when a bid is tracked, make `<root>\<inbox subfolder>\<Title (Ref)>` with the tender
 * documents in `01 Tender Documents`; when it is passed or sent back to the Inbox, send the whole folder to the
 * Windows Recycle Bin. Won/Lost bids are left alone. A hidden marker file (`.tender-tracker.json`) ties each folder
 * to its tender, so the operator can move or rename folders anywhere under the root. Removals are appended to
 * `<root>\.tender-tracker-log.txt` so other tools (the operator's Claude daily sync) can see what was passed.
 */
import { spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { CachedDossier, OpportunityStatus, Tender } from '../../shared/types.js';
import type {
  BidFolderSettings,
  BidFolderState,
  BidFolderStatus,
  BidFolderSummary
} from '../../shared/bidFolderTypes.js';
import { safeDecodeURIComponent } from '../../shared/documentUtils.js';
import { asErrorLike, reportIgnoredError } from '../../shared/errors.js';
import { getAppSetting, setAppSetting } from '../db/repositories/appSettingsRepo.js';
import { getTenderById } from '../db/repositories/tenderQueriesRepo.js';
import { buildBidFolderName, fitFileName, uniqueName } from '../domain/bidFolderNaming.js';
import { readCachedDossier } from './dossierMaintenance.js';

export const BID_FOLDER_SETTING_KEYS = {
  enabled: 'bid_folders_enabled',
  root: 'bid_folders_root',
  inboxSubfolder: 'bid_folders_inbox_subfolder',
  pending: 'bid_folders_pending'
} as const;

export const BID_FOLDER_MARKER = '.tender-tracker.json';
export const BID_FOLDER_LOG = '.tender-tracker-log.txt';
export const BID_DOCS_SUBFOLDER = '01 Tender Documents';
export const BID_PORTAL_SHORTCUT = 'Portal page.url';
export const DEFAULT_INBOX_SUBFOLDER = 'To Be Decided';

const TRACKED: readonly OpportunityStatus[] = ['Under Review', 'Preparing Bid', 'Submitted'];
const FROZEN: readonly OpportunityStatus[] = ['Won', 'Lost'];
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

export interface BidFolderPorts {
  getTender: (id: string) => Tender | null;
  readDossier: (tenderId: string, dossier: CachedDossier) => Buffer | null;
  recycle: (dirPath: string) => Promise<void>;
  openInExplorer: (dirPath: string) => void;
  now: () => Date;
}

/** `%OneDrive%\DNK Work\Opportunities` when OneDrive is installed, else empty (operator sets it). */
export function defaultBidFolderRoot(): string {
  const oneDrive = process.env.OneDrive || process.env.OneDriveConsumer || process.env.OneDriveCommercial;
  return oneDrive ? path.join(oneDrive, 'DNK Work', 'Opportunities') : '';
}

export function getBidFolderSettings(): BidFolderSettings {
  const root = getAppSetting(BID_FOLDER_SETTING_KEYS.root) || defaultBidFolderRoot();
  return {
    enabled: getAppSetting(BID_FOLDER_SETTING_KEYS.enabled) === 'true',
    root,
    inboxSubfolder: getAppSetting(BID_FOLDER_SETTING_KEYS.inboxSubfolder) || DEFAULT_INBOX_SUBFOLDER,
    rootExists: Boolean(root) && isDirectory(root)
  };
}

export function saveBidFolderSettings(update: { enabled?: boolean; root?: string; inboxSubfolder?: string }): void {
  if (update.enabled !== undefined) setAppSetting(BID_FOLDER_SETTING_KEYS.enabled, update.enabled ? 'true' : 'false');
  if (update.root !== undefined) setAppSetting(BID_FOLDER_SETTING_KEYS.root, update.root.trim() || null);
  if (update.inboxSubfolder !== undefined) {
    setAppSetting(BID_FOLDER_SETTING_KEYS.inboxSubfolder, update.inboxSubfolder.trim() || null);
  }
}

function isDirectory(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    /* missing or unreadable path */
    return false;
  }
}

function isInside(root: string, target: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function sha256(buf: Buffer): string {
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

function openInExplorer(dirPath: string): void {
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
    return parsed && parsed.app === 'tender-tracker' && typeof parsed.tenderId === 'string' ? parsed : null;
  } catch {
    /* no marker, or one the operator edited by hand */
    return null;
  }
}

function writeMarker(folder: string, marker: BidFolderMarker): void {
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

function dossierFileName(dossier: CachedDossier): string {
  const fromPath = safeDecodeURIComponent(path.basename(dossier.localPath || ''));
  return dossier.originalName?.trim() || fromPath || `${dossier.label || 'document'}.pdf`;
}

export class BidFolderSync {
  private readonly ports: BidFolderPorts;
  private readonly statuses = new Map<string, BidFolderStatus>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(ports: Partial<BidFolderPorts> = {}) {
    this.ports = {
      getTender: getTenderById,
      readDossier: readCachedDossier,
      recycle: recycleDirectory,
      openInExplorer,
      now: () => new Date(),
      ...ports
    };
  }

  /** Runs folder work one job at a time, so a sweep and a status change never race on the same folder. */
  private serialize<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.then(job, job);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private setStatus(tenderId: string, state: BidFolderState, folder: string | null, message: string | null = null) {
    const status: BidFolderStatus = {
      tenderId,
      state,
      path: folder,
      message,
      updatedAt: this.ports.now().toISOString()
    };
    this.statuses.set(tenderId, status);
    return status;
  }

  private getPending(): string[] {
    try {
      const parsed = JSON.parse(getAppSetting(BID_FOLDER_SETTING_KEYS.pending) || '[]') as unknown;
      return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
    } catch {
      /* corrupt pending list; start over */
      return [];
    }
  }

  private setPending(ids: string[]): void {
    const unique = Array.from(new Set(ids));
    setAppSetting(BID_FOLDER_SETTING_KEYS.pending, unique.length ? JSON.stringify(unique) : null);
  }

  /** Called after every pipeline status change; never throws (tracking must keep working). */
  onStatusChanged(tenderId: string): Promise<BidFolderStatus | null> {
    const settings = getBidFolderSettings();
    if (!settings.enabled) return Promise.resolve(null);
    const tender = this.ports.getTender(tenderId);
    if (!tender) return Promise.resolve(null);
    if (TRACKED.includes(tender.pipeline_status)) this.setPending([...this.getPending(), tenderId]);
    else this.setPending(this.getPending().filter(id => id !== tenderId));
    return this.serialize(() => this.reconcile(tenderId, findMarkedFolders(settings.root).get(tenderId) ?? null));
  }

  /** Brings every marked folder and every pending creation in line with its bid's stage. */
  sweep(): Promise<{ checked: number; errors: number }> {
    return this.serialize(async () => {
      const settings = getBidFolderSettings();
      if (!settings.enabled || !settings.rootExists) return { checked: 0, errors: 0 };
      const folders = findMarkedFolders(settings.root);
      const ids = new Set([...folders.keys(), ...this.getPending()]);
      let errors = 0;
      for (const id of ids) {
        const status = await this.reconcile(id, folders.get(id) ?? null);
        if (status?.state === 'error') errors++;
      }
      return { checked: ids.size, errors };
    });
  }

  private async reconcile(tenderId: string, folder: string | null): Promise<BidFolderStatus | null> {
    const settings = getBidFolderSettings();
    const tender = this.ports.getTender(tenderId);
    if (!tender) {
      // Deleted tender (full reset): leave any folder exactly as it is.
      this.setPending(this.getPending().filter(id => id !== tenderId));
      return null;
    }
    if (!settings.rootExists) {
      return this.setStatus(tenderId, 'error', folder, `The bid folder location is missing: ${settings.root}`);
    }
    try {
      if (TRACKED.includes(tender.pipeline_status)) {
        let target = folder;
        if (!target) {
          if (!this.getPending().includes(tenderId)) return this.setStatus(tenderId, 'none', null);
          target = this.createFolder(tender, settings);
        }
        this.copyDocuments(tender, target);
        this.setPending(this.getPending().filter(id => id !== tenderId));
        return this.setStatus(tenderId, 'ok', target);
      }
      if (FROZEN.includes(tender.pipeline_status)) {
        return this.setStatus(tenderId, folder ? 'ok' : 'none', folder);
      }
      // Passed, Watching or back in the Inbox: the folder goes to the Recycle Bin.
      if (folder) await this.removeFolder(tender, folder, settings);
      return this.setStatus(tenderId, 'none', null);
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      const code = err.code === 'EBUSY' || err.code === 'EPERM' || err.code === 'EACCES' ? 'a file is open' : null;
      const message = code
        ? `Couldn't update the folder, ${code}. Close it and the app will retry.`
        : err.message || String(err);
      return this.setStatus(tenderId, 'error', folder, message);
    }
  }

  private createFolder(tender: Tender, settings: BidFolderSettings): string {
    const parent = path.join(settings.root, settings.inboxSubfolder);
    fs.mkdirSync(parent, { recursive: true });
    const name = uniqueName(buildBidFolderName(tender.title, tender.reference_no), candidate =>
      fs.existsSync(path.join(parent, candidate))
    );
    const folder = path.join(parent, name);
    fs.mkdirSync(path.join(folder, BID_DOCS_SUBFOLDER), { recursive: true });
    writeMarker(folder, this.newMarker(tender));
    return folder;
  }

  private newMarker(tender: Tender): BidFolderMarker {
    return {
      app: 'tender-tracker',
      version: 1,
      tenderId: tender.id,
      title: tender.title,
      reference: tender.reference_no,
      createdAt: this.ports.now().toISOString(),
      copied: []
    };
  }

  /** Copies documents not yet copied. Never overwrites, and never re-copies a file the operator deleted. */
  private copyDocuments(tender: Tender, folder: string): void {
    const marker = readMarker(folder) ?? this.newMarker(tender);
    const docsDir = path.join(folder, BID_DOCS_SUBFOLDER);
    let changed = false;

    if (!marker.shortcutWritten) {
      if (/^https?:\/\//i.test(tender.direct_url || '')) {
        const shortcut = path.join(folder, BID_PORTAL_SHORTCUT);
        if (!fs.existsSync(shortcut)) fs.writeFileSync(shortcut, `[InternetShortcut]\r\nURL=${tender.direct_url}\r\n`);
      }
      marker.shortcutWritten = true;
      changed = true;
    }

    const copiedHashes = new Set(marker.copied.map(c => c.sha256));
    for (const dossier of tender.cached_dossiers || []) {
      if (dossier.sha256 && copiedHashes.has(dossier.sha256)) continue;
      const buffer = this.ports.readDossier(tender.id, dossier);
      if (!buffer) continue; // still downloading, or slimmed; picked up on a later sweep
      const hash = dossier.sha256 || sha256(buffer);
      if (copiedHashes.has(hash)) continue;
      fs.mkdirSync(docsDir, { recursive: true });
      const wanted = fitFileName(docsDir, dossierFileName(dossier));
      const existing = path.join(docsDir, wanted);
      let name = wanted;
      if (fs.existsSync(existing)) {
        const same =
          fs.statSync(existing).size === buffer.length && sha256(fs.readFileSync(existing)) === sha256(buffer);
        if (!same) name = uniqueName(wanted, candidate => fs.existsSync(path.join(docsDir, candidate)));
        else name = '';
      }
      if (name) fs.writeFileSync(path.join(docsDir, name), buffer, { flag: 'wx' });
      marker.copied.push({ sha256: hash, name: name || wanted });
      copiedHashes.add(hash);
      changed = true;
    }
    if (changed) writeMarker(folder, marker);
  }

  private async removeFolder(tender: Tender, folder: string, settings: BidFolderSettings): Promise<void> {
    const marker = readMarker(folder);
    if (!marker || marker.tenderId !== tender.id || !isInside(settings.root, folder)) {
      throw new Error('Refused to remove a folder that is not this bid’s Tender Tracker folder.');
    }
    // Renaming first proves nothing inside is locked, so the folder is never half-removed.
    const staging = `${folder}.removing`;
    fs.renameSync(folder, staging);
    try {
      await this.ports.recycle(staging);
    } catch (err) {
      try {
        fs.renameSync(staging, folder);
      } catch (restoreErr) {
        reportIgnoredError('BidFolders', restoreErr);
      }
      throw err;
    }
    const line = [
      this.ports.now().toISOString(),
      'removed',
      tender.id,
      tender.reference_no || '',
      tender.title.replace(/\s+/g, ' '),
      tender.pipeline_status,
      path.basename(folder)
    ].join('\t');
    fs.appendFileSync(path.join(settings.root, BID_FOLDER_LOG), `${line}\r\n`, 'utf8');
  }

  /** Makes the folder now for a bid tracked before this feature existed. */
  makeFolder(tenderId: string): Promise<BidFolderStatus> {
    return this.serialize(async () => {
      const tender = this.ports.getTender(tenderId);
      if (!tender) throw new Error('Tender not found');
      const settings = getBidFolderSettings();
      if (!settings.enabled) return this.setStatus(tenderId, 'disabled', null);
      this.setPending([...this.getPending(), tenderId]);
      const status = await this.reconcile(tenderId, findMarkedFolders(settings.root).get(tenderId) ?? null);
      return status ?? this.setStatus(tenderId, 'none', null);
    });
  }

  /** Adopts a folder the operator already made (one-time clean-up): adds the marker, then copies missing documents. */
  linkExistingFolder(tenderId: string, folderPath: string): Promise<BidFolderStatus> {
    return this.serialize(async () => {
      const tender = this.ports.getTender(tenderId);
      if (!tender) throw new Error('Tender not found');
      const settings = getBidFolderSettings();
      const folder = path.resolve(folderPath);
      if (!isInside(settings.root, folder) || !isDirectory(folder)) {
        throw new Error('The folder must be an existing folder inside the bid folder location.');
      }
      const existing = readMarker(folder);
      if (existing && existing.tenderId !== tenderId) throw new Error('That folder already belongs to another bid.');
      const other = findMarkedFolders(settings.root).get(tenderId);
      if (other && path.resolve(other) !== folder) throw new Error(`This bid is already linked to ${other}.`);
      const marker = existing ?? this.newMarker(tender);
      marker.shortcutWritten = true;
      // Count documents already in the folder as copied, so linking never duplicates them.
      const known = new Set(marker.copied.map(c => c.sha256));
      const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) walk(full);
          else if (entry.isFile() && entry.name !== BID_FOLDER_MARKER) {
            const hash = sha256(fs.readFileSync(full));
            if (!known.has(hash)) marker.copied.push({ sha256: hash, name: path.relative(folder, full) });
            known.add(hash);
          }
        }
      };
      walk(folder);
      writeMarker(folder, marker);
      this.setPending(this.getPending().filter(id => id !== tenderId));
      if (TRACKED.includes(tender.pipeline_status)) this.copyDocuments(tender, folder);
      return this.setStatus(tenderId, 'ok', folder);
    });
  }

  getStatus(tenderId: string): BidFolderStatus {
    const settings = getBidFolderSettings();
    if (!settings.enabled) return this.setStatus(tenderId, 'disabled', null);
    const known = this.statuses.get(tenderId);
    if (known?.state === 'error') return known;
    const folder = findMarkedFolders(settings.root).get(tenderId) ?? null;
    if (folder) return this.setStatus(tenderId, 'ok', folder);
    if (this.getPending().includes(tenderId)) return this.setStatus(tenderId, 'pending', null);
    return this.setStatus(tenderId, 'none', null);
  }

  /** Opens the bid's folder in File Explorer; returns false when it has none. */
  openFolder(tenderId: string): boolean {
    const status = this.getStatus(tenderId);
    if (!status.path) return false;
    this.ports.openInExplorer(status.path);
    return true;
  }

  summary(): BidFolderSummary {
    const settings = getBidFolderSettings();
    const errors = Array.from(this.statuses.values()).filter(s => s.state === 'error');
    return {
      settings,
      folders: settings.enabled ? findMarkedFolders(settings.root).size : 0,
      pending: this.getPending().length,
      errors
    };
  }
}

export const defaultBidFolderSync = new BidFolderSync();
