/**
 * The OneDrive removal log `<root>\.tender-tracker-log.txt`: one tab-separated line per folder the app sent to the
 * Recycle Bin, read by the operator's daily sync. A line that cannot be written yet (OneDrive busy) waits in the
 * `bid_folders_log_queue` app setting and is written on the next sweep.
 */
import fs from 'fs';
import path from 'path';
import { reportIgnoredError } from '../../shared/errors.js';
import { BID_FOLDER_SETTING_KEYS, readJsonSetting, writeJsonSetting } from './bidFolderSettings.js';

export const BID_FOLDER_LOG = '.tender-tracker-log.txt';

export interface RemovalLogEntry {
  at: Date;
  tenderId: string;
  reference: string | null;
  title: string;
  reason: string;
  folderName: string;
}

/** Tabs and line breaks would split a line into extra columns or rows, so every field loses them. */
const clean = (value: string | null | undefined) =>
  (value || '')
    .replace(/[\t\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export function formatRemovalLogLine(entry: RemovalLogEntry): string {
  return [
    entry.at.toISOString(),
    'removed',
    clean(entry.tenderId),
    clean(entry.reference),
    clean(entry.title),
    clean(entry.reason),
    clean(entry.folderName)
  ].join('\t');
}

const getQueue = () =>
  readJsonSetting<string[]>(BID_FOLDER_SETTING_KEYS.logQueue, [], v => Array.isArray(v)).filter(
    (line): line is string => typeof line === 'string'
  );

const setQueue = (lines: string[]) => writeJsonSetting(BID_FOLDER_SETTING_KEYS.logQueue, lines, lines.length === 0);

function appendLines(root: string, lines: string[]): boolean {
  if (lines.length === 0) return true;
  try {
    fs.appendFileSync(path.join(root, BID_FOLDER_LOG), lines.map(l => `${l}\r\n`).join(''), 'utf8');
    return true;
  } catch (err) {
    reportIgnoredError('BidFolders', err);
    return false;
  }
}

/** Writes queued lines first, then this one; whatever cannot be written stays queued. Never throws. */
export function appendRemovalLog(root: string, entry: RemovalLogEntry): void {
  const lines = [...getQueue(), formatRemovalLogLine(entry)];
  setQueue(appendLines(root, lines) ? [] : lines);
}

/** Retries queued lines (called by every sweep). */
export function flushRemovalLog(root: string): void {
  const lines = getQueue();
  if (lines.length && appendLines(root, lines)) setQueue([]);
}
