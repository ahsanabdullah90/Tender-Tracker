/** Background sweep for OneDrive bid folders: a start-up check, then every few minutes (copies new documents, retries failures). */
import { reportIgnoredError } from '../../shared/errors.js';
import { type BidFolderSync, defaultBidFolderSync } from '../services/bidFolderSync.js';

export const BID_FOLDER_SWEEP_INTERVAL_MS = 2 * 60 * 1000;
const STARTUP_DELAY_MS = 20 * 1000;

let startupTimer: NodeJS.Timeout | null = null;
let interval: NodeJS.Timeout | null = null;
let running = false;
let lastSweepAt: string | null = null;
let lastError: string | null = null;

/** Returns current in-process bid folder sweep worker state. */
export function getBidFolderWorkerRuntimeState(): {
  running: boolean;
  lastSweepAt: string | null;
  lastError: string | null;
} {
  return { running, lastSweepAt, lastError };
}

export function startBidFolderWorker(sync: BidFolderSync = defaultBidFolderSync): void {
  stopBidFolderWorker();
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await sync.sweep();
      lastError = null;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      reportIgnoredError('BidFolders', err);
    } finally {
      running = false;
      lastSweepAt = new Date().toISOString();
    }
  };
  startupTimer = setTimeout(() => {
    void run();
  }, STARTUP_DELAY_MS);
  startupTimer.unref?.();
  interval = setInterval(() => {
    void run();
  }, BID_FOLDER_SWEEP_INTERVAL_MS);
  interval.unref?.();
}

export function stopBidFolderWorker(): void {
  if (startupTimer) clearTimeout(startupTimer);
  if (interval) clearInterval(interval);
  startupTimer = null;
  interval = null;
}
