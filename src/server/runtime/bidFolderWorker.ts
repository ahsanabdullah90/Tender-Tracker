/** Background sweep for OneDrive bid folders: a start-up check, then every few minutes (copies new documents, retries failures). */
import { reportIgnoredError } from '../../shared/errors.js';
import { type BidFolderSync, defaultBidFolderSync } from '../services/bidFolderSync.js';

export const BID_FOLDER_SWEEP_INTERVAL_MS = 2 * 60 * 1000;
const STARTUP_DELAY_MS = 20 * 1000;

let startupTimer: NodeJS.Timeout | null = null;
let interval: NodeJS.Timeout | null = null;

export function startBidFolderWorker(sync: BidFolderSync = defaultBidFolderSync): void {
  stopBidFolderWorker();
  const run = () => {
    sync.sweep().catch(err => reportIgnoredError('BidFolders', err));
  };
  startupTimer = setTimeout(run, STARTUP_DELAY_MS);
  startupTimer.unref?.();
  interval = setInterval(run, BID_FOLDER_SWEEP_INTERVAL_MS);
  interval.unref?.();
}

export function stopBidFolderWorker(): void {
  if (startupTimer) clearTimeout(startupTimer);
  if (interval) clearInterval(interval);
  startupTimer = null;
  interval = null;
}
