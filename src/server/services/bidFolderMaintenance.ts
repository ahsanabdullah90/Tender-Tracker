/**
 * Repairs the bid folder sync runs on its own (`bidFolderSync.ts`): a one-time clean of marker `copied` lists that
 * recorded files outside `01 Tender Documents`, and renaming back folders left as `<name>.removing` by an
 * interrupted removal. Both only rename folders or rewrite markers; nothing is deleted.
 */
import fs from 'fs';
import path from 'path';
import { reportIgnoredError } from '../../shared/errors.js';
import { getAppSetting, setAppSetting } from '../db/repositories/appSettingsRepo.js';
import { uniqueName } from '../domain/bidFolderNaming.js';
import { scanMarkedFolders, writeMarker } from './bidFolderFs.js';
import { BID_DOCS_SUBFOLDER, BID_PORTAL_SHORTCUT } from './bidFolderCopy.js';
import { BID_FOLDER_SETTING_KEYS } from './bidFolderSettings.js';

export const REMOVING_SUFFIX = '.removing';
const MARKER_CLEAN_VERSION = '1';

/** True for a `copied` entry that names a file inside `01 Tender Documents` (or a plain name the app copied there). */
export function isDocsEntry(name: string): boolean {
  const normalised = name.replace(/\\/g, '/');
  if (normalised.includes('/')) return normalised.startsWith(`${BID_DOCS_SUBFOLDER}/`);
  return !(/^tender\.md$/i.test(name) || /executive summary\.pdf$/i.test(name) || name === BID_PORTAL_SHORTCUT);
}

/**
 * Once per install: drops `copied` entries for files outside 01 (linking used to hash the whole folder, including
 * the operator's tender.md and Executive Summary). Marker writes only. Returns the number of markers rewritten.
 */
export function cleanCopiedEntriesOnce(root: string): number {
  if (getAppSetting(BID_FOLDER_SETTING_KEYS.markersCleaned) === MARKER_CLEAN_VERSION) return 0;
  let rewritten = 0;
  for (const { dir, marker } of scanMarkedFolders(root)) {
    const kept = marker.copied.filter(c => typeof c?.name === 'string' && isDocsEntry(c.name));
    if (kept.length === marker.copied.length) continue;
    writeMarker(dir, { ...marker, copied: kept });
    rewritten++;
  }
  setAppSetting(BID_FOLDER_SETTING_KEYS.markersCleaned, MARKER_CLEAN_VERSION);
  return rewritten;
}

/**
 * Renames app folders still called `<name>.removing` (a removal stopped half-way) back to `<name>`, or
 * `<name> (2)` when that name is taken. Returns tender id -> restored folder for each one fixed.
 */
export function restoreRemovingFolders(root: string): Map<string, string> {
  const restored = new Map<string, string>();
  for (const { dir, marker } of scanMarkedFolders(root)) {
    const base = path.basename(dir);
    if (!base.endsWith(REMOVING_SUFFIX)) continue;
    const parent = path.dirname(dir);
    const wanted = base.slice(0, -REMOVING_SUFFIX.length).trim() || 'Tender';
    const name = uniqueName(wanted, candidate => fs.existsSync(path.join(parent, candidate)));
    try {
      fs.renameSync(dir, path.join(parent, name));
      restored.set(marker.tenderId, path.join(parent, name));
    } catch (err) {
      reportIgnoredError('BidFolders', err); // a file is open; retried on the next sweep
    }
  }
  return restored;
}
