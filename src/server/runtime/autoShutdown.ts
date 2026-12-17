import { execFileSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import { getAppSetting, setAppSetting } from '../db/index.js';
import { PKT_OFFSET_MS } from '../../shared/pktDate.js';
import { asErrorLike } from '../../shared/errors.js';

export const APP_AUTO_START_ENABLED_KEY = 'app_auto_start_enabled';
export const APP_AUTO_START_TIME_KEY = 'app_auto_start_time';
export const APP_AUTO_CLOSE_ENABLED_KEY = 'app_auto_close_enabled';
export const APP_AUTO_CLOSE_TIME_KEY = 'app_auto_close_time';

export const DEFAULT_AUTO_START_TIME = '08:30';
export const DEFAULT_AUTO_CLOSE_TIME = '20:00';
export const MAX_BUSY_WAIT_MS = 15 * 60 * 1000;
export const AUTO_START_TASK_NAME = 'TenderTrackerAutoStart';

export interface SchedulePowerSettings {
  autoStartEnabled: boolean;
  autoStartTime: string;
  autoCloseEnabled: boolean;
  autoCloseTime: string;
}

export interface SchedulePowerTaskResult {
  attempted: boolean;
  registered?: boolean;
  ok: boolean;
  warning?: string;
}

export type AutoShutdownOutcome =
  'disabled' | 'not_due' | 'already_triggered' | 'deferred' | 'triggered' | 'triggered_after_timeout';

const TIME_HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Strict 24-hour `HH:MM` check (`00:00`–`23:59`). */
export function isValidTimeHHMM(value: string): boolean {
  return typeof value === 'string' && TIME_HHMM_RE.test(value.trim());
}

/** Parses `HH:MM` (`00:00`–`23:59`) into minutes since midnight (`0..1439`), or `null` if invalid. */
export function parseHHMMToMinutes(value: string): number | null {
  if (typeof value !== 'string') return null;
  const match = TIME_HHMM_RE.exec(value.trim());
  if (!match) return null;
  return parseInt(match[1], 10) * 60 + parseInt(match[2], 10);
}

/** Returns PKT (`UTC+05:00`) calendar date (`YYYY-MM-DD`) and minutes since midnight (`0..1439`). */
export function getPktClockParts(nowMs: number): { dateKey: string; minutes: number } {
  const pkt = new Date(nowMs + PKT_OFFSET_MS);
  return {
    dateKey: pkt.toISOString().slice(0, 10),
    minutes: pkt.getUTCHours() * 60 + pkt.getUTCMinutes()
  };
}

/** Reads machine-local auto-start and auto-close settings from `app_settings`. */
export function getSchedulePowerSettings(): SchedulePowerSettings {
  const rawStartEnabled = getAppSetting(APP_AUTO_START_ENABLED_KEY);
  const rawStartTime = getAppSetting(APP_AUTO_START_TIME_KEY);
  const rawCloseEnabled = getAppSetting(APP_AUTO_CLOSE_ENABLED_KEY);
  const rawCloseTime = getAppSetting(APP_AUTO_CLOSE_TIME_KEY);

  return {
    autoStartEnabled: rawStartEnabled === 'true',
    autoStartTime: rawStartTime && isValidTimeHHMM(rawStartTime) ? rawStartTime.trim() : DEFAULT_AUTO_START_TIME,
    autoCloseEnabled: rawCloseEnabled === 'true',
    autoCloseTime: rawCloseTime && isValidTimeHHMM(rawCloseTime) ? rawCloseTime.trim() : DEFAULT_AUTO_CLOSE_TIME
  };
}

/** Persists machine-local auto-start and auto-close settings and returns the normalized state. */
export function saveSchedulePowerSettings(update: Partial<SchedulePowerSettings>): SchedulePowerSettings {
  if (update.autoStartEnabled !== undefined) {
    setAppSetting(APP_AUTO_START_ENABLED_KEY, update.autoStartEnabled ? 'true' : 'false');
  }
  if (update.autoStartTime !== undefined && isValidTimeHHMM(update.autoStartTime)) {
    setAppSetting(APP_AUTO_START_TIME_KEY, update.autoStartTime.trim());
  }
  if (update.autoCloseEnabled !== undefined) {
    setAppSetting(APP_AUTO_CLOSE_ENABLED_KEY, update.autoCloseEnabled ? 'true' : 'false');
  }
  if (update.autoCloseTime !== undefined && isValidTimeHHMM(update.autoCloseTime)) {
    setAppSetting(APP_AUTO_CLOSE_TIME_KEY, update.autoCloseTime.trim());
  }
  return getSchedulePowerSettings();
}

export type SchtasksRunner = (args: string[]) => void;

function resolveLaunchCmdPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const root = path.basename(here) === 'dist-server' ? path.resolve(here, '..') : path.resolve(here, '..', '..', '..');
  return path.resolve(root, 'scripts', 'launch.cmd');
}

function defaultSchtasksRunner(args: string[]): void {
  execFileSync('schtasks.exe', args, {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 10_000,
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

/**
 * Registers or removes the per-user Windows Task Scheduler daily task (`TenderTrackerAutoStart`)
 * launching `scripts/launch.cmd --minimized` at the chosen HH:MM time.
 * Skipped automatically under Vitest unless a mock `runSchtasks` runner is injected.
 */
export function syncAutoStartWindowsTask(
  enabled: boolean,
  timeHHMM: string,
  options: {
    platform?: NodeJS.Platform;
    launchCmdPath?: string;
    runSchtasks?: SchtasksRunner;
    skipInTest?: boolean;
  } = {}
): SchedulePowerTaskResult {
  const skipInTest = options.skipInTest ?? (!options.runSchtasks && Boolean(process.env.VITEST));
  if (skipInTest) {
    return { attempted: false, registered: enabled, ok: true };
  }

  const platform = options.platform ?? process.platform;
  if (platform !== 'win32') {
    return {
      attempted: false,
      registered: false,
      ok: false,
      warning: 'Auto start uses Windows Task Scheduler and is only available on Windows.'
    };
  }

  const runner = options.runSchtasks ?? defaultSchtasksRunner;
  const launchCmd = options.launchCmdPath ?? resolveLaunchCmdPath();

  try {
    if (enabled) {
      if (!isValidTimeHHMM(timeHHMM)) {
        return { attempted: false, registered: false, ok: false, warning: 'Invalid auto-start time format.' };
      }
      runner([
        '/Create',
        '/F',
        '/SC',
        'DAILY',
        '/TN',
        AUTO_START_TASK_NAME,
        '/TR',
        `"${launchCmd}" --minimized`,
        '/ST',
        timeHHMM.trim()
      ]);
      return { attempted: true, registered: true, ok: true };
    }

    runner(['/Delete', '/F', '/TN', AUTO_START_TASK_NAME]);
    return { attempted: true, registered: false, ok: true };
  } catch (errCaught) {
    const err = asErrorLike(errCaught);
    const detail = `${err.message || ''} ${String((errCaught as { stderr?: unknown })?.stderr ?? '')}`.trim();
    if (!enabled && /cannot find|does not exist|not found/i.test(detail)) {
      return { attempted: true, registered: false, ok: true };
    }
    return {
      attempted: true,
      registered: false,
      ok: false,
      warning:
        'Settings saved, but Windows Task Scheduler could not be updated automatically. Check permissions or run scripts/install-startup-task.ps1.'
    };
  }
}

export interface AutoShutdownOptions {
  /** Reads the current schedule-power settings (injectable for pure unit tests). */
  getSettings?: () => SchedulePowerSettings;
  /** Returns true while a scan, OneDrive sync, or backup/restore is running. */
  isBusy: () => boolean;
  /** Invoked to shut down Tender Tracker cleanly (never shuts down Windows). */
  onShutdown: () => void;
  /** Injectable wall-clock function returning epoch ms (defaults to `Date.now`). */
  now?: () => number;
  /** Maximum time to wait for busy tasks before shutting down anyway (default 15 minutes). */
  maxBusyWaitMs?: number;
  /** Poll interval in ms when started as a background timer (default 30 seconds). */
  pollIntervalMs?: number;
}

/**
 * Pure, clock-injectable auto-close controller (R-3b / G-22).
 * Checks PKT wall-clock time; when `autoCloseEnabled` is true and the scheduled `HH:MM` PKT
 * time is reached (once per PKT day), waits up to 15 minutes for any running scan, OneDrive
 * sync, or backup to finish, then triggers clean app shutdown.
 */
export class AutoShutdownController {
  private timer: NodeJS.Timeout | null = null;
  private pendingSinceMs: number | null = null;
  private pendingDateKey: string | null = null;
  private triggeredDateKey: string | null = null;
  private lastObservedDateKey: string | null = null;
  private lastObservedMinutes: number | null = null;
  private lastScheduledTime: string | null = null;

  private readonly getSettings: () => SchedulePowerSettings;
  private readonly isBusy: () => boolean;
  private readonly onShutdown: () => void;
  private readonly now: () => number;
  private readonly maxBusyWaitMs: number;
  private readonly pollIntervalMs: number;

  constructor(options: AutoShutdownOptions) {
    this.getSettings = options.getSettings ?? getSchedulePowerSettings;
    this.isBusy = options.isBusy;
    this.onShutdown = options.onShutdown;
    this.now = options.now ?? (() => Date.now());
    this.maxBusyWaitMs = options.maxBusyWaitMs ?? MAX_BUSY_WAIT_MS;
    this.pollIntervalMs = options.pollIntervalMs ?? 30_000;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.evaluate();
    }, this.pollIntervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.pendingSinceMs = null;
    this.pendingDateKey = null;
  }

  /** Evaluates the current (or injected) timestamp against the PKT auto-close schedule. */
  evaluate(nowMs: number = this.now()): AutoShutdownOutcome {
    const settings = this.getSettings();
    const { dateKey, minutes } = getPktClockParts(nowMs);

    if (!settings.autoCloseEnabled) {
      this.pendingSinceMs = null;
      this.pendingDateKey = null;
      this.lastScheduledTime = null;
      this.lastObservedDateKey = dateKey;
      this.lastObservedMinutes = minutes;
      return 'disabled';
    }

    const targetMinutes = parseHHMMToMinutes(settings.autoCloseTime);
    if (targetMinutes === null) {
      return 'disabled';
    }

    // If the operator changed the scheduled time, cancel any deferral tied to the old time.
    if (this.lastScheduledTime !== null && this.lastScheduledTime !== settings.autoCloseTime) {
      this.pendingSinceMs = null;
      this.pendingDateKey = null;
    }
    this.lastScheduledTime = settings.autoCloseTime;

    if (this.triggeredDateKey === dateKey) {
      this.lastObservedDateKey = dateKey;
      this.lastObservedMinutes = minutes;
      return 'already_triggered';
    }

    // Drop stale deferral from a previous PKT day.
    if (this.pendingDateKey && this.pendingDateKey !== dateKey) {
      this.pendingSinceMs = null;
      this.pendingDateKey = null;
    }

    const crossedTarget =
      this.lastObservedDateKey === dateKey &&
      this.lastObservedMinutes !== null &&
      this.lastObservedMinutes < targetMinutes &&
      minutes >= targetMinutes;

    const reachedNow = minutes === targetMinutes || crossedTarget;

    this.lastObservedDateKey = dateKey;
    this.lastObservedMinutes = minutes;

    if (this.pendingSinceMs === null) {
      if (!reachedNow) {
        return 'not_due';
      }
      if (this.isBusy()) {
        this.pendingSinceMs = nowMs;
        this.pendingDateKey = dateKey;
        return 'deferred';
      }
      this.triggeredDateKey = dateKey;
      this.onShutdown();
      return 'triggered';
    }

    // Already waiting for busy tasks to finish since `pendingSinceMs`.
    if (!this.isBusy()) {
      this.pendingSinceMs = null;
      this.pendingDateKey = null;
      this.triggeredDateKey = dateKey;
      this.onShutdown();
      return 'triggered';
    }

    if (nowMs - this.pendingSinceMs >= this.maxBusyWaitMs) {
      this.pendingSinceMs = null;
      this.pendingDateKey = null;
      this.triggeredDateKey = dateKey;
      this.onShutdown();
      return 'triggered_after_timeout';
    }

    return 'deferred';
  }
}

let activeController: AutoShutdownController | null = null;

export function startAutoShutdown(options: AutoShutdownOptions): AutoShutdownController {
  stopAutoShutdown();
  activeController = new AutoShutdownController(options);
  activeController.start();
  return activeController;
}

export function stopAutoShutdown(): void {
  if (activeController) {
    activeController.stop();
    activeController = null;
  }
}
