import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { initDatabase, setAppSetting, type FitEngine } from '../../src/server/db/index.js';
import { SchedulerController } from '../../src/server/runtime/scheduler.js';
import {
  evaluateMissedDailyBackup,
  evaluateMissedFitCheck,
  evaluateMissedScan,
  runMissedJobsAtLaunch
} from '../../src/server/runtime/schedulerTasks.js';
import { NetworkMonitor } from '../../src/server/services/networkMonitor.js';
import { ScanStateStore } from '../../src/server/scrapers/scanState.js';
import type { AiProcessingWindowConfig } from '../../src/shared/aiSchedule.js';

const DEEPSEEK_ENGINE: FitEngine = {
  state: 'ok',
  model: 'deepseek-chat',
  connection: 'deepseek',
  mainReady: true,
  backup: null
};

const CLAUDE_ENGINE: FitEngine = {
  state: 'ok',
  model: 'claude-haiku-4-5',
  connection: 'claude',
  mainReady: true,
  backup: null
};

const OFFPEAK_WINDOW: AiProcessingWindowConfig = { mode: 'deepseek_offpeak', windows: [] };

// Monday 2026-12-14 02:00 UTC (= 07:00 PKT): DeepSeek morning peak (01:00-04:00 UTC)
const DEEPSEEK_PEAK_MS = Date.parse('2026-12-14T02:00:00.000Z'); // explicit-now
// Monday 2026-12-14 12:00 UTC (= 17:00 PKT): DeepSeek off-peak
const DEEPSEEK_OFFPEAK_MS = Date.parse('2026-12-14T12:00:00.000Z'); // explicit-now

describe('R-3a / G-21: Missed jobs at launch', () => {
  beforeEach(() => {
    initDatabase();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('evaluateMissedScan', () => {
    it('marks scan overdue when >= 12h elapsed and picks deep vs quick from last_deep_scan_at', () => {
      const nowMs = DEEPSEEK_OFFPEAK_MS;
      const thirteenHoursAgo = new Date(nowMs - 13 * 3_600_000).toISOString();
      const sixHoursAgo = new Date(nowMs - 6 * 3_600_000).toISOString();
      const twentyFiveHoursAgo = new Date(nowMs - 25 * 3_600_000).toISOString();

      expect(
        evaluateMissedScan({
          lastFullScanAt: thirteenHoursAgo,
          lastSuccessfulScanAt: null,
          lastDeepScanAt: sixHoursAgo,
          nowMs
        })
      ).toMatchObject({ due: true, depth: 'quick', reason: 'overdue' });

      expect(
        evaluateMissedScan({
          lastFullScanAt: thirteenHoursAgo,
          lastSuccessfulScanAt: null,
          lastDeepScanAt: twentyFiveHoursAgo,
          nowMs
        })
      ).toMatchObject({ due: true, depth: 'deep', reason: 'overdue' });
    });

    it('marks scan up_to_date when < 12h elapsed', () => {
      const nowMs = DEEPSEEK_OFFPEAK_MS;
      const twoHoursAgo = new Date(nowMs - 2 * 3_600_000).toISOString();

      expect(
        evaluateMissedScan({
          lastFullScanAt: twoHoursAgo,
          lastSuccessfulScanAt: null,
          lastDeepScanAt: twoHoursAgo,
          nowMs
        })
      ).toMatchObject({ due: false, reason: 'up_to_date' });
    });
  });

  describe('evaluateMissedDailyBackup', () => {
    it('marks backup due when missing, older than 24h, or from a prior PKT calendar day', () => {
      expect(evaluateMissedDailyBackup({ latestDailyBackupAt: null, nowMs: DEEPSEEK_OFFPEAK_MS })).toEqual({
        due: true,
        reason: 'no_backup'
      });

      // 18:00 UTC (23:00 PKT) vs 20:00 UTC (01:00 next PKT day): only 2h apart, prior PKT day!
      const pktYesterdayLate = '2026-12-17T18:00:00.000Z'; // explicit-now
      const pktTodayEarly = Date.parse('2026-12-17T20:00:00.000Z'); // explicit-now
      expect(evaluateMissedDailyBackup({ latestDailyBackupAt: pktYesterdayLate, nowMs: pktTodayEarly })).toEqual({
        due: true,
        reason: 'prior_pkt_day'
      });

      const twentyFiveHoursAgo = new Date(DEEPSEEK_OFFPEAK_MS - 25 * 3_600_000).toISOString();
      expect(
        evaluateMissedDailyBackup({ latestDailyBackupAt: twentyFiveHoursAgo, nowMs: DEEPSEEK_OFFPEAK_MS })
      ).toEqual({
        due: true,
        reason: 'older_than_24h'
      });
    });

    it('marks backup up_to_date when taken earlier on the same PKT day (< 24h)', () => {
      const pktTodayMorning = '2026-12-17T19:30:00.000Z'; // explicit-now (2026-12-18 00:30 PKT)
      const pktTodayLater = Date.parse('2026-12-17T21:00:00.000Z'); // explicit-now (2026-12-18 02:00 PKT)
      expect(evaluateMissedDailyBackup({ latestDailyBackupAt: pktTodayMorning, nowMs: pktTodayLater })).toEqual({
        due: false,
        reason: 'up_to_date'
      });
    });
  });

  describe('evaluateMissedFitCheck', () => {
    const idleRuntime = { running: false, retryAfterMs: 0 };

    it('respects DeepSeek peak hours while allowing off-peak and Claude at any hour', () => {
      expect(
        evaluateMissedFitCheck({
          pendingCount: 5,
          engine: DEEPSEEK_ENGINE,
          windowConfig: OFFPEAK_WINDOW,
          runtimeState: idleRuntime,
          nowMs: DEEPSEEK_PEAK_MS
        })
      ).toMatchObject({ due: false, reason: 'waiting_for_offpeak' });

      expect(
        evaluateMissedFitCheck({
          pendingCount: 5,
          engine: DEEPSEEK_ENGINE,
          windowConfig: OFFPEAK_WINDOW,
          runtimeState: idleRuntime,
          nowMs: DEEPSEEK_OFFPEAK_MS
        })
      ).toMatchObject({ due: true, reason: 'pending_items' });

      expect(
        evaluateMissedFitCheck({
          pendingCount: 5,
          engine: CLAUDE_ENGINE,
          windowConfig: OFFPEAK_WINDOW,
          runtimeState: idleRuntime,
          nowMs: DEEPSEEK_PEAK_MS
        })
      ).toMatchObject({ due: true, reason: 'pending_items' });
    });

    it('skips when 0 pending, engine off/disconnected, busy, or backing off', () => {
      expect(
        evaluateMissedFitCheck({
          pendingCount: 0,
          engine: CLAUDE_ENGINE,
          windowConfig: OFFPEAK_WINDOW,
          runtimeState: idleRuntime,
          nowMs: DEEPSEEK_OFFPEAK_MS
        })
      ).toMatchObject({ due: false, reason: 'up_to_date' });

      expect(
        evaluateMissedFitCheck({
          pendingCount: 3,
          engine: { ...CLAUDE_ENGINE, state: 'off' },
          windowConfig: OFFPEAK_WINDOW,
          runtimeState: idleRuntime,
          nowMs: DEEPSEEK_OFFPEAK_MS
        })
      ).toMatchObject({ due: false, reason: 'off' });

      expect(
        evaluateMissedFitCheck({
          pendingCount: 3,
          engine: CLAUDE_ENGINE,
          windowConfig: OFFPEAK_WINDOW,
          runtimeState: { running: true, retryAfterMs: 0 },
          nowMs: DEEPSEEK_OFFPEAK_MS
        })
      ).toMatchObject({ due: false, reason: 'busy' });

      expect(
        evaluateMissedFitCheck({
          pendingCount: 3,
          engine: CLAUDE_ENGINE,
          windowConfig: OFFPEAK_WINDOW,
          runtimeState: { running: false, retryAfterMs: DEEPSEEK_OFFPEAK_MS + 60_000 },
          nowMs: DEEPSEEK_OFFPEAK_MS
        })
      ).toMatchObject({ due: false, reason: 'backing_off' });
    });
  });

  describe('runMissedJobsAtLaunch orchestrator', () => {
    it('fires overdue backup, scan, and fit check each once at launch (backup before scan)', async () => {
      const order: string[] = [];
      const backupDatabase = vi.fn().mockImplementation(async () => {
        order.push('backup');
        return { success: true };
      });
      const startCrawlerScan = vi.fn().mockImplementation(async () => {
        order.push('scan');
        return { isScanning: false };
      });
      const runTenderFitCheck = vi.fn().mockImplementation(async () => {
        order.push('fit');
        return { checked: 4 };
      });

      const report = await runMissedJobsAtLaunch({
        nowMs: DEEPSEEK_OFFPEAK_MS,
        networkMonitor: new NetworkMonitor(),
        isScanning: () => false,
        isBusy: () => false,
        isRestoreInProgress: () => false,
        getLastFullScanAt: () => new Date(DEEPSEEK_OFFPEAK_MS - 14 * 3_600_000).toISOString(),
        getLastDeepScanAt: () => new Date(DEEPSEEK_OFFPEAK_MS - 30 * 3_600_000).toISOString(),
        getLastSuccessfulScanAt: () => null,
        getLatestDailyBackupAt: () => new Date(DEEPSEEK_OFFPEAK_MS - 26 * 3_600_000).toISOString(),
        countAwaitingFit: () => 4,
        getFitEngine: () => DEEPSEEK_ENGINE,
        getAiProcessingWindowConfig: () => OFFPEAK_WINDOW,
        getTenderFitRuntimeState: () => ({ running: false, retryAfterMs: 0 }),
        backupDatabase,
        startCrawlerScan,
        runTenderFitCheck
      });

      expect(report.backup).toEqual({ triggered: true, reason: 'older_than_24h' });
      expect(report.scan).toEqual({ triggered: true, reason: 'overdue', depth: 'deep' });
      expect(report.fitCheck).toEqual({ triggered: true, reason: 'pending_items', pendingCount: 4 });
      expect(backupDatabase).toHaveBeenCalledTimes(1);
      expect(startCrawlerScan).toHaveBeenCalledTimes(1);
      expect(startCrawlerScan).toHaveBeenCalledWith(undefined, false, { depth: 'deep' });
      expect(runTenderFitCheck).toHaveBeenCalledTimes(1);
      expect(order[0]).toBe('backup');
    });

    it('does NOT re-run up-to-date backup, scan, or fit check at launch', async () => {
      const backupDatabase = vi.fn().mockResolvedValue({ success: true });
      const startCrawlerScan = vi.fn().mockResolvedValue({ isScanning: false });
      const runTenderFitCheck = vi.fn().mockResolvedValue({ checked: 0 });
      const recentIso = new Date(DEEPSEEK_OFFPEAK_MS - 2 * 3_600_000).toISOString();

      const report = await runMissedJobsAtLaunch({
        nowMs: DEEPSEEK_OFFPEAK_MS,
        networkMonitor: new NetworkMonitor(),
        isScanning: () => false,
        isBusy: () => false,
        isRestoreInProgress: () => false,
        getLastFullScanAt: () => recentIso,
        getLastDeepScanAt: () => recentIso,
        getLastSuccessfulScanAt: () => recentIso,
        getLatestDailyBackupAt: () => recentIso,
        countAwaitingFit: () => 0,
        getFitEngine: () => CLAUDE_ENGINE,
        getAiProcessingWindowConfig: () => OFFPEAK_WINDOW,
        getTenderFitRuntimeState: () => ({ running: false, retryAfterMs: 0 }),
        backupDatabase,
        startCrawlerScan,
        runTenderFitCheck
      });

      expect(report.backup).toEqual({ triggered: false, reason: 'up_to_date' });
      expect(report.scan).toMatchObject({ triggered: false, reason: 'up_to_date' });
      expect(report.fitCheck).toEqual({ triggered: false, reason: 'up_to_date', pendingCount: 0 });
      expect(backupDatabase).not.toHaveBeenCalled();
      expect(startCrawlerScan).not.toHaveBeenCalled();
      expect(runTenderFitCheck).not.toHaveBeenCalled();
    });

    it('respects offline network guard (runs local backup, skips scan and fit check)', async () => {
      const offlineMonitor = new NetworkMonitor({
        probeEndpoint: vi.fn().mockResolvedValue({ ok: false, latencyMs: 5000 })
      });
      await offlineMonitor.checkHealth({ force: true });

      const backupDatabase = vi.fn().mockResolvedValue({ success: true });
      const startCrawlerScan = vi.fn().mockResolvedValue({ isScanning: false });
      const runTenderFitCheck = vi.fn().mockResolvedValue({ checked: 0 });

      const report = await runMissedJobsAtLaunch({
        nowMs: DEEPSEEK_OFFPEAK_MS,
        networkMonitor: offlineMonitor,
        isScanning: () => false,
        isBusy: () => false,
        isRestoreInProgress: () => false,
        getLastFullScanAt: () => null,
        getLastDeepScanAt: () => null,
        getLastSuccessfulScanAt: () => null,
        getLatestDailyBackupAt: () => null,
        countAwaitingFit: () => 7,
        getFitEngine: () => CLAUDE_ENGINE,
        getAiProcessingWindowConfig: () => OFFPEAK_WINDOW,
        getTenderFitRuntimeState: () => ({ running: false, retryAfterMs: 0 }),
        backupDatabase,
        startCrawlerScan,
        runTenderFitCheck
      });

      expect(report.backup.triggered).toBe(true);
      expect(report.scan).toMatchObject({ triggered: false, reason: 'offline', depth: 'deep' });
      expect(report.fitCheck).toMatchObject({ triggered: false, reason: 'offline', pendingCount: 7 });
      expect(offlineMonitor.isDeepScanPending()).toBe(true);
      expect(backupDatabase).toHaveBeenCalledTimes(1);
      expect(startCrawlerScan).not.toHaveBeenCalled();
      expect(runTenderFitCheck).not.toHaveBeenCalled();
    });

    it('respects restore-in-progress, busy/scanning, and DeepSeek peak-hour guards', async () => {
      const backupDatabase = vi.fn().mockResolvedValue({ success: true });
      const startCrawlerScan = vi.fn().mockResolvedValue({ isScanning: false });
      const runTenderFitCheck = vi.fn().mockResolvedValue({ checked: 0 });

      const restoreReport = await runMissedJobsAtLaunch({
        nowMs: DEEPSEEK_OFFPEAK_MS,
        isRestoreInProgress: () => true,
        backupDatabase,
        startCrawlerScan,
        runTenderFitCheck
      });
      expect(restoreReport.skippedAll).toBe('restore_in_progress');
      expect(backupDatabase).not.toHaveBeenCalled();
      expect(startCrawlerScan).not.toHaveBeenCalled();
      expect(runTenderFitCheck).not.toHaveBeenCalled();

      const busyAndPeakReport = await runMissedJobsAtLaunch({
        nowMs: DEEPSEEK_PEAK_MS,
        networkMonitor: new NetworkMonitor(),
        isScanning: () => true,
        isBusy: () => true,
        isRestoreInProgress: () => false,
        getLastFullScanAt: () => null,
        getLastDeepScanAt: () => null,
        getLastSuccessfulScanAt: () => null,
        getLatestDailyBackupAt: () => null,
        countAwaitingFit: () => 5,
        getFitEngine: () => DEEPSEEK_ENGINE,
        getAiProcessingWindowConfig: () => OFFPEAK_WINDOW,
        getTenderFitRuntimeState: () => ({ running: false, retryAfterMs: 0 }),
        backupDatabase,
        startCrawlerScan,
        runTenderFitCheck
      });
      expect(busyAndPeakReport.backup).toEqual({ triggered: false, reason: 'busy' });
      expect(busyAndPeakReport.scan).toMatchObject({ triggered: false, reason: 'busy' });
      expect(busyAndPeakReport.fitCheck).toEqual({
        triggered: false,
        reason: 'waiting_for_offpeak',
        pendingCount: 5
      });
    });

    it('isolates backup errors so overdue scan and fit check still run', async () => {
      const backupDatabase = vi.fn().mockRejectedValue(new Error('Disk full'));
      const startCrawlerScan = vi.fn().mockResolvedValue({ isScanning: false });
      const runTenderFitCheck = vi.fn().mockResolvedValue({ checked: 2 });

      const report = await runMissedJobsAtLaunch({
        nowMs: DEEPSEEK_OFFPEAK_MS,
        networkMonitor: new NetworkMonitor(),
        isScanning: () => false,
        isBusy: () => false,
        isRestoreInProgress: () => false,
        getLastFullScanAt: () => null,
        getLastDeepScanAt: () => null,
        getLastSuccessfulScanAt: () => null,
        getLatestDailyBackupAt: () => null,
        countAwaitingFit: () => 2,
        getFitEngine: () => CLAUDE_ENGINE,
        getAiProcessingWindowConfig: () => OFFPEAK_WINDOW,
        getTenderFitRuntimeState: () => ({ running: false, retryAfterMs: 0 }),
        backupDatabase,
        startCrawlerScan,
        runTenderFitCheck
      });

      expect(report.backup).toMatchObject({ triggered: true, error: 'Disk full' });
      expect(report.scan.triggered).toBe(true);
      expect(report.fitCheck.triggered).toBe(true);
    });
  });

  describe('SchedulerController startup hook & concurrency guard', () => {
    it('prevents duplicate concurrent runMissedJobsAtLaunch invocations', async () => {
      let resolveBackup!: () => void;
      const backupMock = vi.fn().mockImplementation(
        () =>
          new Promise<void>(resolve => {
            resolveBackup = resolve;
          })
      );
      const scanMock = vi.fn().mockResolvedValue({ isScanning: false });
      const fitMock = vi.fn().mockResolvedValue({ checked: 0 });
      setAppSetting('last_full_scan_at', new Date(DEEPSEEK_OFFPEAK_MS - 15 * 3_600_000).toISOString());

      const controller = new SchedulerController({
        scanState: new ScanStateStore(),
        networkMonitor: new NetworkMonitor(),
        ports: {
          backupDatabase: backupMock,
          startCrawlerScan: scanMock,
          runTenderFitCheck: fitMock,
          runRetentionCycle: vi.fn()
        }
      });

      const first = controller.runMissedJobsAtLaunch({ nowMs: DEEPSEEK_OFFPEAK_MS });
      const second = await controller.runMissedJobsAtLaunch({ nowMs: DEEPSEEK_OFFPEAK_MS });

      expect(second.skippedAll).toBe('already_running');
      resolveBackup();
      const firstResult = await first;
      expect(firstResult.backup.triggered).toBe(true);
      expect(backupMock).toHaveBeenCalledTimes(1);
      expect(scanMock).toHaveBeenCalledTimes(1);
    });

    it('runs missed jobs asynchronously after startup delay when enabled, and cancels cleanly on stop()', async () => {
      vi.useFakeTimers();
      const backupMock = vi.fn().mockResolvedValue({ success: true });
      const scanMock = vi.fn().mockResolvedValue({ isScanning: false });
      const fitMock = vi.fn().mockResolvedValue({ checked: 0 });
      setAppSetting('last_full_scan_at', new Date(Date.now() - 15 * 3_600_000).toISOString());

      const controller = new SchedulerController({
        scanState: new ScanStateStore(),
        networkMonitor: new NetworkMonitor(),
        startupCatchUpDelayMs: 500,
        runMissedJobsInTest: true,
        ports: {
          backupDatabase: backupMock,
          startCrawlerScan: scanMock,
          runTenderFitCheck: fitMock,
          runRetentionCycle: vi.fn(),
          reclassifyExistingDossiersFromText: vi.fn().mockResolvedValue({ filesReclassified: 0 })
        }
      });

      try {
        controller.start();
        // Non-blocking: nothing fired synchronously during start()
        expect(backupMock).not.toHaveBeenCalled();
        expect(scanMock).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(550);
        expect(backupMock).toHaveBeenCalledTimes(1);
        expect(scanMock).toHaveBeenCalledTimes(1);
      } finally {
        controller.stop();
      }
    });

    it('does not auto-fire delayed background fit check in NODE_ENV=test by default', async () => {
      vi.useFakeTimers();
      const fitMock = vi.fn().mockResolvedValue({ checked: 0 });
      const recentIso = new Date().toISOString();
      setAppSetting('last_full_scan_at', recentIso);

      const controller = new SchedulerController({
        scanState: new ScanStateStore(),
        networkMonitor: new NetworkMonitor(),
        ports: {
          backupDatabase: vi.fn().mockResolvedValue({ success: true }),
          startCrawlerScan: vi.fn().mockResolvedValue({ isScanning: false }),
          runTenderFitCheck: fitMock,
          runRetentionCycle: vi.fn(),
          reclassifyExistingDossiersFromText: vi.fn().mockResolvedValue({ filesReclassified: 0 }),
          drainDocumentQueue: vi
            .fn()
            .mockResolvedValue({ claimed: 0, completed: 0, failed: 0, deferred: 0, expired: 0 })
        }
      });

      try {
        controller.start();
        await vi.advanceTimersByTimeAsync(5000);
        expect(fitMock).not.toHaveBeenCalled();
      } finally {
        controller.stop();
      }
    });
  });
});
