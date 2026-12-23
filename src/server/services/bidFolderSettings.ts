/**
 * OneDrive bid folder settings and the small bits of state the sync keeps in `app_settings`: the on/off switch,
 * the Opportunities folder, bids whose folder is still to be made, explicit removals still to retry, removal log
 * lines still to write, and the stage folder each bid's folder was last seen in. Used by `bidFolderSync.ts`.
 */
import path from 'path';
import type { BidFolderSettings } from '../../shared/bidFolderTypes.js';
import { getAppSetting, setAppSetting } from '../db/repositories/appSettingsRepo.js';
import { currentProfileId } from '../db/profileContext.js';
import { getDefaultProfileId, listProfiles } from '../db/repositories/profilesRepo.js';
import { STAGE_FOLDERS } from '../domain/bidFolderStages.js';
import { isDirectory, stageDir } from './bidFolderFs.js';

export const BID_FOLDER_SETTING_KEYS = {
  enabled: 'bid_folders_enabled',
  root: 'bid_folders_root',
  pending: 'bid_folders_pending',
  removals: 'bid_folders_removals',
  logQueue: 'bid_folders_log_queue',
  stages: 'bid_folders_stages',
  markersCleaned: 'bid_folders_markers_cleaned'
} as const;

/**
 * Each profile keeps its own bid folder settings and bookkeeping (P-4b). The default profile keeps the bare keys it
 * always had; any other profile uses `<key>:<profile id>`. Both are machine-local (`machineSecretsRepo.ts`).
 */
export function isDefaultProfileActive(): boolean {
  return currentProfileId() === getDefaultProfileId();
}

export function bidFolderSettingKey(key: string): string {
  return isDefaultProfileActive() ? key : `${key}:${currentProfileId()}`;
}

export function getBidFolderSetting(key: string): string | null {
  return getAppSetting(bidFolderSettingKey(key));
}

export function setBidFolderSetting(key: string, value: string | null): void {
  setAppSetting(bidFolderSettingKey(key), value);
}

/** The operator's OneDrive folder from the environment, or empty when OneDrive is not installed. */
export function oneDriveRoot(): string {
  return process.env.OneDrive || process.env.OneDriveConsumer || process.env.OneDriveCommercial || '';
}

/** `%OneDrive%\DNK Work\Opportunities` when OneDrive is installed, else empty (operator sets it). */
function defaultBidFolderRoot(): string {
  const oneDrive = oneDriveRoot();
  return oneDrive ? path.join(oneDrive, 'DNK Work', 'Opportunities') : '';
}
const comparable = (p: string) =>
  path
    .resolve(p)
    .replace(/[\\/]+$/, '')
    .toLowerCase();

/**
 * Two profiles must not share bid folders (P4B-2): their sweeps would move each other's folders. A new location is
 * refused when it equals, sits inside, or contains the location another profile uses.
 */
function assertRootNotShared(root: string): void {
  const mine = comparable(root);
  const active = currentProfileId();
  const defaultId = getDefaultProfileId();
  for (const profile of listProfiles()) {
    if (profile.id === active) continue;
    const other =
      getAppSetting(
        profile.id === defaultId ? BID_FOLDER_SETTING_KEYS.root : `${BID_FOLDER_SETTING_KEYS.root}:${profile.id}`
      ) || (profile.id === defaultId ? defaultBidFolderRoot() : '');
    if (!other) continue;
    const theirs = comparable(other);
    const inside = (a: string, b: string) => a === b || a.startsWith(`${b}${path.sep}`);
    if (inside(mine, theirs) || inside(theirs, mine)) {
      throw Object.assign(
        new Error(
          `That folder overlaps the bid folder location of the profile "${profile.name}". Pick a separate folder.`
        ),
        { statusCode: 400 }
      );
    }
  }
}

export function getBidFolderSettings(): BidFolderSettings {
  // Another profile never inherits the default location: its folders stay off until its own folder is set.
  const root =
    getBidFolderSetting(BID_FOLDER_SETTING_KEYS.root) || (isDefaultProfileActive() ? defaultBidFolderRoot() : '');
  const rootExists = Boolean(root) && isDirectory(root);
  const missingStageFolders = rootExists ? STAGE_FOLDERS.filter(stage => !stageDir(root, stage)) : [];
  return {
    enabled: getBidFolderSetting(BID_FOLDER_SETTING_KEYS.enabled) === 'true',
    root,
    rootExists,
    missingStageFolders
  };
}

export function saveBidFolderSettings(update: { enabled?: boolean; root?: string }): void {
  if (update.enabled !== undefined)
    setBidFolderSetting(BID_FOLDER_SETTING_KEYS.enabled, update.enabled ? 'true' : 'false');
  if (update.root !== undefined) {
    const root = update.root.trim();
    if (root) assertRootNotShared(root);
    setBidFolderSetting(BID_FOLDER_SETTING_KEYS.root, root || null);
  }
}

/** Reads a JSON app setting, falling back when it is missing or was edited into something unreadable. */
export function readJsonSetting<T>(key: string, fallback: T, valid: (value: unknown) => boolean): T {
  try {
    const parsed = JSON.parse(getBidFolderSetting(key) || 'null') as unknown;
    return parsed !== null && valid(parsed) ? (parsed as T) : fallback;
  } catch {
    /* corrupt setting; start over */
    return fallback;
  }
}

export function writeJsonSetting(key: string, value: unknown, empty: boolean): void {
  setBidFolderSetting(key, empty ? null : JSON.stringify(value));
}

const isStringList = (v: unknown) => Array.isArray(v) && v.every(x => typeof x === 'string');

export function getPending(): string[] {
  return readJsonSetting<string[]>(BID_FOLDER_SETTING_KEYS.pending, [], isStringList);
}

export function setPending(ids: string[]): void {
  const unique = Array.from(new Set(ids));
  writeJsonSetting(BID_FOLDER_SETTING_KEYS.pending, unique, unique.length === 0);
}

/**
 * Where the app last saw (or put) a bid's folder: `seen` is the stage folder it sat in, `want` the stage the app
 * is still trying to move it to after a move failed on an open file. A folder whose stage differs from `seen` was
 * moved on OneDrive, so the app adopts that stage instead of moving it back.
 */
export interface StageMemory {
  seen: string | null;
  want?: string;
}

export function getStageMemory(): Record<string, StageMemory> {
  return readJsonSetting<Record<string, StageMemory>>(
    BID_FOLDER_SETTING_KEYS.stages,
    {},
    v => typeof v === 'object' && !Array.isArray(v)
  );
}

export function rememberStage(tenderId: string, entry: StageMemory | null): void {
  const all = getStageMemory();
  if (entry) all[tenderId] = entry;
  else delete all[tenderId];
  writeJsonSetting(BID_FOLDER_SETTING_KEYS.stages, all, Object.keys(all).length === 0);
}

/** An explicit Pass or Delete whose folder could not go to the Recycle Bin yet (a file was open). */
export interface PendingRemoval {
  tenderId: string;
  reason: string;
  title: string;
  reference: string | null;
}

export function getPendingRemovals(): PendingRemoval[] {
  return readJsonSetting<PendingRemoval[]>(BID_FOLDER_SETTING_KEYS.removals, [], Array.isArray).filter(
    r => r && typeof r.tenderId === 'string' && typeof r.reason === 'string'
  );
}

export function setPendingRemovals(list: PendingRemoval[]): void {
  const byId = new Map(list.map(r => [r.tenderId, r]));
  writeJsonSetting(BID_FOLDER_SETTING_KEYS.removals, [...byId.values()], byId.size === 0);
}
