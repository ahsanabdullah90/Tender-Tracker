/**
 * "Open on <PC> since <time>" notes beside the OneDrive snapshot (UP-9). Each PC writes its own small file while the
 * app runs and removes it on a clean close, so the other PC can warn before both work on the same data. A note that
 * was not refreshed for days is ignored (that PC closed without cleaning up).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { OneDriveOpenNote } from '../../shared/types.js';
import { reportIgnoredError } from '../../shared/errors.js';
import { isDirectory } from './bidFolderFs.js';
import { writeJsonAtomic } from './onedriveSyncFiles.js';

const NOTE_NAME = /^open-[a-zA-Z0-9_-]{1,140}\.json$/;
export const OPEN_NOTE_REFRESH_MS = 10 * 60_000;
export const OPEN_NOTE_STALE_MS = 3 * 24 * 60 * 60_000;

interface NoteFile extends OneDriveOpenNote {
  machineId: string;
}

const safe = (part: string): string => part.replace(/[^a-zA-Z0-9-]/g, '-').slice(0, 64);
// Host name and database id together: a copied data folder shares its id with the original.
const noteName = (hostname: string, machineId: string): string => `open-${safe(hostname)}_${safe(machineId)}.json`;

/** Writes this PC's note, keeping the time it was first opened. Does nothing until the sync folder exists. */
export function writeOpenNote(
  syncDir: string,
  machineId: string,
  openedAt: string,
  now = new Date(),
  hostname = os.hostname()
): boolean {
  if (!isDirectory(syncDir)) return false;
  const note: NoteFile = { machineId, hostname, openedAt, seenAt: now.toISOString() };
  writeJsonAtomic(os.tmpdir(), path.resolve(syncDir, noteName(hostname, machineId)), note);
  return true;
}

export function removeOpenNote(syncDir: string, machineId: string, hostname = os.hostname()): void {
  fs.rmSync(path.resolve(syncDir, noteName(hostname, machineId)), { force: true });
}

function readNote(file: string): NoteFile | null {
  try {
    const n = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<NoteFile>;
    if (typeof n.machineId !== 'string' || typeof n.hostname !== 'string') return null;
    if (typeof n.openedAt !== 'string' || typeof n.seenAt !== 'string') return null;
    return { machineId: n.machineId, hostname: n.hostname.slice(0, 80), openedAt: n.openedAt, seenAt: n.seenAt };
  } catch {
    return null; // A half-synced or damaged note is no warning.
  }
}

/**
 * The most recently seen note of another PC that has the app open, or null. Notes from this PC's own host name (a
 * sample server, a second copy) are not another PC.
 */
export function readOtherOpenNote(
  syncDir: string,
  now = Date.now(),
  hostname = os.hostname()
): OneDriveOpenNote | null {
  if (!isDirectory(syncDir)) return null;
  const own = hostname.toLowerCase();
  let newest: NoteFile | null = null;
  try {
    for (const name of fs.readdirSync(syncDir)) {
      if (!NOTE_NAME.test(name)) continue;
      const note = readNote(path.resolve(syncDir, name));
      if (!note || note.hostname.toLowerCase() === own) continue;
      const seen = Date.parse(note.seenAt);
      if (!Number.isFinite(seen) || now - seen > OPEN_NOTE_STALE_MS) continue;
      if (!newest || note.seenAt > newest.seenAt) newest = note;
    }
  } catch (err) {
    reportIgnoredError('OpenNote', err);
  }
  return newest && { hostname: newest.hostname, openedAt: newest.openedAt, seenAt: newest.seenAt };
}

/**
 * Writes this PC's note now and every few minutes, warns in the log when another PC has the app open, and returns the
 * function that removes the note on a clean close. `syncDir` is asked each time, as the operator can change it, and
 * `mayWrite` keeps a database that never pushed or pulled (a sample server) from announcing itself.
 */
export function runOpenNote(syncDir: () => string | null, machineId: string, mayWrite: () => boolean): () => void {
  const openedAt = new Date().toISOString();
  const withDir = (work: (dir: string) => void) => {
    try {
      const dir = syncDir();
      if (dir) work(dir);
    } catch (err) {
      reportIgnoredError('OpenNote', err);
    }
  };
  const beat = () => withDir(dir => void (mayWrite() && writeOpenNote(dir, machineId, openedAt)));
  withDir(dir => {
    const other = readOtherOpenNote(dir);
    if (other)
      console.warn(`[OneDriveSync] Tender Tracker is also open on ${other.hostname} (since ${other.openedAt}).`);
  });
  beat();
  const timer = setInterval(beat, OPEN_NOTE_REFRESH_MS);
  timer.unref?.();
  return () => {
    clearInterval(timer);
    withDir(dir => removeOpenNote(dir, machineId));
  };
}
