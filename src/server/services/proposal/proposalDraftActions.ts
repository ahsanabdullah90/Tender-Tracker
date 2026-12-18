import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import type { ProposalDraft } from '../../../shared/types.js';
import type { ProposalDraftDeleteResult, ProposalDraftFileKind } from '../../../shared/bidControlTypes.js';
import { reportIgnoredError } from '../../../shared/errors.js';
import { deleteProposalDraft, getProposalDraftById, listProposalSnapshots } from '../../db/index.js';
import { defaultBidFolderSync } from '../bidFolderSync.js';
import {
  ProposalDraftActionError,
  draftPathFor,
  isInsideProposalsDir,
  resolveDraftFile
} from './proposalDraftFiles.js';
import { sha256File } from './proposalShared.js';

/** The calls that reach outside the app. Tests swap them; the defaults use Windows Explorer and the Recycle Bin. */
export interface ProposalDraftOsPorts {
  openFile: (filePath: string) => void;
  revealFile: (filePath: string) => void;
  recycleFile: (filePath: string) => Promise<void>;
  /** The tender's OneDrive bid folder, or null when it has none. */
  bidFolderPath: (tenderId: string) => string | null;
}

function spawnDetached(command: string, args: string[], options: { verbatim?: boolean } = {}): void {
  const child = spawn(command, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
    windowsVerbatimArguments: options.verbatim === true
  });
  child.on('error', err => reportIgnoredError('ProposalDraftActions', err));
  child.unref();
}

function requireWindows(what: string): void {
  if (process.platform !== 'win32') {
    throw new ProposalDraftActionError(`${what} is only available on the Windows PC that runs the app.`, 400);
  }
}

function recycleWindowsFile(filePath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const script =
      'Add-Type -AssemblyName Microsoft.VisualBasic; ' +
      "[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($env:TT_RECYCLE_PATH, 'OnlyErrorDialogs', 'SendToRecycleBin')";
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...process.env, TT_RECYCLE_PATH: filePath },
      windowsHide: true
    });
    let stderr = '';
    child.stderr.on('data', chunk => (stderr += String(chunk)));
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0 && !fs.existsSync(filePath)) resolve();
      else reject(new Error(stderr.trim() || `Recycle Bin move failed (exit ${code})`));
    });
  });
}

const defaultPorts: ProposalDraftOsPorts = {
  openFile: filePath => {
    requireWindows('Opening a file in Word or Excel');
    spawnDetached('explorer.exe', [filePath]);
  },
  revealFile: filePath => {
    requireWindows('Showing a file in its folder');
    spawnDetached('explorer.exe', [`/select,"${filePath}"`], { verbatim: true });
  },
  recycleFile: async filePath => {
    if (process.platform === 'win32') return recycleWindowsFile(filePath);
    fs.rmSync(filePath, { force: true });
  },
  bidFolderPath: tenderId => defaultBidFolderSync.getStatus(tenderId).path ?? null
};

let ports: ProposalDraftOsPorts = defaultPorts;

/** Swaps the outside calls (tests); call with no argument to restore the defaults. */
export function configureProposalDraftOsPorts(overrides?: Partial<ProposalDraftOsPorts>): void {
  ports = overrides ? { ...defaultPorts, ...overrides } : defaultPorts;
}

function requireDraft(draftId: string): ProposalDraft {
  const draft = getProposalDraftById(draftId);
  if (!draft) throw new ProposalDraftActionError('Proposal draft not found', 404);
  return draft;
}

/** Opens the draft's file in the program Windows uses for it (Word or Excel). */
export function openDraftFile(draftId: string, kind?: ProposalDraftFileKind): { filename: string } {
  const { filePath } = resolveDraftFile(requireDraft(draftId), kind);
  ports.openFile(filePath);
  return { filename: path.basename(filePath) };
}

/** Shows the draft's file selected in its folder in File Explorer. */
export function revealDraftFile(draftId: string, kind?: ProposalDraftFileKind): { filename: string } {
  const { filePath } = resolveDraftFile(requireDraft(draftId), kind);
  ports.revealFile(filePath);
  return { filename: path.basename(filePath) };
}

const sameFile = (a: string, b: string) => {
  const x = path.resolve(a);
  const y = path.resolve(b);
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
};

/** The draft's own files that still exist, once each, every one checked to be inside `data/proposals/`. */
function ownFiles(draft: ProposalDraft): string[] {
  const found: string[] = [];
  for (const kind of ['docx', 'working', 'xlsx'] as const) {
    const stored = draftPathFor(draft, kind);
    if (!stored) continue;
    const filePath = path.resolve(stored);
    if (!isInsideProposalsDir(filePath)) throw new ProposalDraftActionError('Invalid proposal file path', 400);
    if (fs.existsSync(filePath) && !found.some(f => sameFile(f, filePath))) found.push(filePath);
  }
  return found;
}

/** Why the draft may not be deleted, or null: it was submitted, or one of its files is in a frozen snapshot (G-10). */
function frozenReason(draft: ProposalDraft, files: string[], hashes: Set<string>): string | null {
  if (draft.status === 'submitted') return 'This draft was submitted and is frozen, so it cannot be deleted.';
  for (const snapshot of listProposalSnapshots(draft.tender_id)) {
    for (const f of snapshot.files) {
      if (files.some(own => sameFile(own, f.path)) || (f.sha256 && hashes.has(f.sha256))) {
        return 'A file of this draft is part of a frozen submitted snapshot, so it cannot be deleted.';
      }
    }
  }
  return null;
}

/**
 * Unchanged copies of the draft's files in `02 Internal Analysis/`, `04 Submission Package/`,
 * or legacy `Proposal Drafts/` (an edited copy is left alone; `Frozen-*` and `Evidence/` are never touched).
 */
function oneDriveCopies(tenderId: string, hashes: Set<string>): string[] {
  let folder: string | null = null;
  try {
    folder = ports.bidFolderPath(tenderId);
  } catch (err) {
    reportIgnoredError('ProposalDraftActions', err);
  }
  if (!folder) return [];
  const copies: string[] = [];
  for (const sub of ['02 Internal Analysis', '04 Submission Package', 'Proposal Drafts']) {
    const dir = path.join(folder, sub);
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const candidate = path.join(dir, entry.name);
      try {
        if (hashes.has(sha256File(candidate))) copies.push(candidate);
      } catch (err) {
        reportIgnoredError('ProposalDraftActions', err);
      }
    }
  }
  return copies;
}

/**
 * Deletes a draft: its files go to the Recycle Bin (OneDrive copies first), then the row is removed.
 * Blocked for submitted drafts and for files held in a frozen snapshot. A copy the operator edited in OneDrive stays.
 */
export async function deleteDraftWithFiles(draftId: string): Promise<ProposalDraftDeleteResult> {
  const draft = requireDraft(draftId);
  const files = ownFiles(draft);
  const hashes = new Set(files.map(f => sha256File(f)));
  const blocked = frozenReason(draft, files, hashes);
  if (blocked) throw new ProposalDraftActionError(blocked, 409);

  const copies = oneDriveCopies(draft.tender_id, hashes);
  for (const copy of copies) await ports.recycleFile(copy);
  for (const file of files) await ports.recycleFile(file);
  deleteProposalDraft(draftId);
  return { removedLocal: files.map(f => path.basename(f)), removedOneDrive: copies.map(c => path.basename(c)) };
}
