import { isRestoreInProgress } from '../db/index.js';
import {
  SyncPushConflictError,
  isAutoPushOnScanEnabled,
  pushOneDriveSnapshot,
  resolveSyncDir
} from '../services/onedriveSync.js';
import { reportIgnoredError } from '../../shared/errors.js';

/** Pushes the OneDrive snapshot if the operator turned on "Auto-push after scans" and nothing blocks it. */
function runAutoPush(): void {
  if (!isAutoPushOnScanEnabled() || 'reason' in resolveSyncDir() || isRestoreInProgress()) return;
  try {
    pushOneDriveSnapshot();
  } catch (err) {
    // F-4: another PC's newer snapshot is never replaced automatically; the Sync card shows why
    if (err instanceof SyncPushConflictError) console.warn(`[Tender Tracker Sync] Auto-push skipped: ${err.message}`);
    else reportIgnoredError('OneDriveSync', err);
  }
}

export interface AutoPushQueueOptions {
  /** True while a scan, a document tick or another heavy job runs; the push waits for a quiet moment. */
  isBusy: () => boolean;
  push?: () => void;
  /** Wait after a scan finishes, so back-to-back scans make one push (default 20 s). */
  delayMs?: number;
  /** How long to wait again when busy (default 30 s). */
  retryMs?: number;
  /** After this many busy checks the push runs anyway so the snapshot never goes stale (default 20, about 10 min). */
  maxDeferrals?: number;
}

/**
 * F-7: the push (about 1.6 s of blocked event loop) no longer runs inside the scan-finished callback, when the screen
 * is busy refreshing. A finished scan only asks for a push; this queue runs it once, later, when nothing else is busy.
 */
export class AutoPushQueue {
  private timer: NodeJS.Timeout | null = null;
  private pending = false;
  private running = false;
  private deferrals = 0;
  private readonly push: () => void;
  private readonly delayMs: number;
  private readonly retryMs: number;
  private readonly maxDeferrals: number;

  constructor(private readonly options: AutoPushQueueOptions) {
    this.push = options.push ?? runAutoPush;
    this.delayMs = options.delayMs ?? 20_000;
    this.retryMs = options.retryMs ?? 30_000;
    this.maxDeferrals = options.maxDeferrals ?? 20;
  }

  /** True while an automatic OneDrive push is queued or actively running. */
  isActive(): boolean {
    return this.running || this.pending;
  }

  /** Asks for one push soon. Calls made while one is already waiting are merged into it. */
  request(): void {
    this.pending = true;
    this.arm(this.delayMs);
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending = false;
    this.deferrals = 0;
  }

  private arm(ms: number): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.tick();
    }, ms);
    this.timer.unref?.();
  }

  private tick(): void {
    if (!this.pending || this.running) return;
    if (this.options.isBusy() && this.deferrals < this.maxDeferrals) {
      this.deferrals++;
      this.arm(this.retryMs);
      return;
    }
    this.pending = false;
    this.deferrals = 0;
    this.running = true;
    try {
      this.push();
    } finally {
      this.running = false;
    }
  }
}
