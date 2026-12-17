import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../server.js';
import { db, initDatabase } from '../../src/server/db/index.js';
import {
  captureLocalMachineState,
  restoreLocalMachineState
} from '../../src/server/db/repositories/machineSecretsRepo.js';
import { createRuntimeContext } from '../../src/server/runtime/context.js';
import {
  AUTO_START_TASK_NAME,
  AutoShutdownController,
  DEFAULT_AUTO_CLOSE_TIME,
  DEFAULT_AUTO_START_TIME,
  MAX_BUSY_WAIT_MS,
  getSchedulePowerSettings,
  saveSchedulePowerSettings,
  syncAutoStartWindowsTask
} from '../../src/server/runtime/autoShutdown.js';

/** Helper: converts a PKT wall-clock string (`YYYY-MM-DD HH:MM`) into UTC epoch ms. */
function pktMs(pktDateTime: string): number {
  const [datePart, timePart] = pktDateTime.split(' ');
  return Date.parse(`${datePart}T${timePart}:00+05:00`);
}

describe('R-3b: AutoShutdownController & schedule-power settings', () => {
  beforeEach(() => {
    initDatabase();
    db.prepare(
      "DELETE FROM app_settings WHERE key IN ('app_auto_start_enabled', 'app_auto_start_time', 'app_auto_close_enabled', 'app_auto_close_time')"
    ).run();
  });

  it('triggers clean shutdown once per PKT day at exact scheduled PKT time', () => {
    const onShutdown = vi.fn();
    const ctrl = new AutoShutdownController({
      getSettings: () => ({
        autoStartEnabled: false,
        autoStartTime: '08:30',
        autoCloseEnabled: true,
        autoCloseTime: '20:00'
      }),
      isBusy: () => false,
      onShutdown
    });

    expect(ctrl.evaluate(pktMs('2025-06-15 19:59'))).toBe('not_due');
    expect(onShutdown).not.toHaveBeenCalled();

    expect(ctrl.evaluate(pktMs('2025-06-15 20:00'))).toBe('triggered');
    expect(onShutdown).toHaveBeenCalledTimes(1);

    // Subsequent ticks on the same PKT day never trigger again
    expect(ctrl.evaluate(pktMs('2025-06-15 20:00'))).toBe('already_triggered');
    expect(ctrl.evaluate(pktMs('2025-06-15 20:05'))).toBe('already_triggered');
    expect(onShutdown).toHaveBeenCalledTimes(1);

    // Next PKT day triggers again at 20:00 PKT
    expect(ctrl.evaluate(pktMs('2025-06-16 19:59'))).toBe('not_due');
    expect(ctrl.evaluate(pktMs('2025-06-16 20:00'))).toBe('triggered');
    expect(onShutdown).toHaveBeenCalledTimes(2);
  });

  it('does not immediately shut down if started after the scheduled time today', () => {
    const onShutdown = vi.fn();
    const ctrl = new AutoShutdownController({
      getSettings: () => ({
        autoStartEnabled: false,
        autoStartTime: '08:30',
        autoCloseEnabled: true,
        autoCloseTime: '20:00'
      }),
      isBusy: () => false,
      onShutdown
    });

    expect(ctrl.evaluate(pktMs('2025-06-15 21:15'))).toBe('not_due');
    expect(onShutdown).not.toHaveBeenCalled();
  });

  it('defers shutdown while busy and triggers as soon as work finishes within 15 minutes', () => {
    let busy = true;
    const onShutdown = vi.fn();
    const ctrl = new AutoShutdownController({
      getSettings: () => ({
        autoStartEnabled: false,
        autoStartTime: '08:30',
        autoCloseEnabled: true,
        autoCloseTime: '20:00'
      }),
      isBusy: () => busy,
      onShutdown
    });

    expect(ctrl.evaluate(pktMs('2025-06-15 20:00'))).toBe('deferred');
    expect(ctrl.evaluate(pktMs('2025-06-15 20:07'))).toBe('deferred');
    expect(onShutdown).not.toHaveBeenCalled();

    busy = false;
    expect(ctrl.evaluate(pktMs('2025-06-15 20:08'))).toBe('triggered');
    expect(onShutdown).toHaveBeenCalledTimes(1);
  });

  it('triggers clean shutdown after waiting 15 minutes even if still busy', () => {
    const onShutdown = vi.fn();
    const ctrl = new AutoShutdownController({
      getSettings: () => ({
        autoStartEnabled: false,
        autoStartTime: '08:30',
        autoCloseEnabled: true,
        autoCloseTime: '20:00'
      }),
      isBusy: () => true,
      onShutdown,
      maxBusyWaitMs: MAX_BUSY_WAIT_MS
    });

    const start = pktMs('2025-06-15 20:00');
    expect(ctrl.evaluate(start)).toBe('deferred');
    expect(ctrl.evaluate(start + 14 * 60 * 1000)).toBe('deferred');
    expect(onShutdown).not.toHaveBeenCalled();

    expect(ctrl.evaluate(start + 15 * 60 * 1000)).toBe('triggered_after_timeout');
    expect(onShutdown).toHaveBeenCalledTimes(1);
  });

  it('returns disabled and clears pending deferral when autoCloseEnabled is false', () => {
    let enabled = true;
    const onShutdown = vi.fn();
    const ctrl = new AutoShutdownController({
      getSettings: () => ({
        autoStartEnabled: false,
        autoStartTime: '08:30',
        autoCloseEnabled: enabled,
        autoCloseTime: '20:00'
      }),
      isBusy: () => true,
      onShutdown
    });

    expect(ctrl.evaluate(pktMs('2025-06-15 20:00'))).toBe('deferred');
    enabled = false;
    expect(ctrl.evaluate(pktMs('2025-06-15 20:02'))).toBe('disabled');
    expect(onShutdown).not.toHaveBeenCalled();
  });

  it('registers and removes Windows Task Scheduler task via mocked schtasks runner', () => {
    const calls: string[][] = [];
    const runner = (args: string[]) => {
      calls.push(args);
    };

    const createRes = syncAutoStartWindowsTask(true, '08:30', {
      platform: 'win32',
      launchCmdPath: 'C:\\Tender_Tracker\\scripts\\launch.cmd',
      runSchtasks: runner
    });
    expect(createRes).toEqual({ attempted: true, registered: true, ok: true });
    expect(calls[0]).toEqual([
      '/Create',
      '/F',
      '/SC',
      'DAILY',
      '/TN',
      AUTO_START_TASK_NAME,
      '/TR',
      '"C:\\Tender_Tracker\\scripts\\launch.cmd" --minimized',
      '/ST',
      '08:30'
    ]);

    const deleteRes = syncAutoStartWindowsTask(false, '08:30', {
      platform: 'win32',
      runSchtasks: runner
    });
    expect(deleteRes).toEqual({ attempted: true, registered: false, ok: true });
    expect(calls[1]).toEqual(['/Delete', '/F', '/TN', AUTO_START_TASK_NAME]);

    // Missing task on delete is treated as clean removal
    const missingRes = syncAutoStartWindowsTask(false, '08:30', {
      platform: 'win32',
      runSchtasks: () => {
        throw new Error('ERROR: The system cannot find the file specified.');
      }
    });
    expect(missingRes).toEqual({ attempted: true, registered: false, ok: true });

    // Access denied returns clean warning without throwing
    const deniedRes = syncAutoStartWindowsTask(true, '08:30', {
      platform: 'win32',
      runSchtasks: () => {
        throw new Error('ERROR: Access is denied.');
      }
    });
    expect(deniedRes.ok).toBe(false);
    expect(deniedRes.warning).toMatch(/Task Scheduler/i);

    // Non-Windows platform returns clean warning
    const linuxRes = syncAutoStartWindowsTask(true, '08:30', {
      platform: 'linux',
      runSchtasks: runner
    });
    expect(linuxRes.ok).toBe(false);
    expect(linuxRes.warning).toMatch(/only available on Windows/i);
  });

  it('keeps app_auto_* settings machine-local across capture/restore (OneDrive Pull)', () => {
    saveSchedulePowerSettings({
      autoStartEnabled: true,
      autoStartTime: '07:45',
      autoCloseEnabled: true,
      autoCloseTime: '21:30'
    });

    const local = captureLocalMachineState(db);

    // Simulate another PC's values arriving in a pulled database
    saveSchedulePowerSettings({
      autoStartEnabled: false,
      autoStartTime: '09:00',
      autoCloseEnabled: false,
      autoCloseTime: '18:00'
    });

    restoreLocalMachineState(local, db);

    expect(getSchedulePowerSettings()).toEqual({
      autoStartEnabled: true,
      autoStartTime: '07:45',
      autoCloseEnabled: true,
      autoCloseTime: '21:30'
    });
  });

  it('exposes GET and PUT /api/system/schedule-power with HH:MM validation', async () => {
    const app = createApp(createRuntimeContext());

    const initial = await request(app).get('/api/system/schedule-power');
    expect(initial.status).toBe(200);
    expect(initial.body).toEqual({
      autoStartEnabled: false,
      autoStartTime: DEFAULT_AUTO_START_TIME,
      autoCloseEnabled: false,
      autoCloseTime: DEFAULT_AUTO_CLOSE_TIME
    });

    const invalid = await request(app).put('/api/system/schedule-power').send({ autoCloseTime: '25:99' });
    expect(invalid.status).toBe(400);

    const saved = await request(app).put('/api/system/schedule-power').send({
      autoStartEnabled: true,
      autoStartTime: '08:15',
      autoCloseEnabled: true,
      autoCloseTime: '20:30'
    });
    expect(saved.status).toBe(200);
    expect(saved.body.success).toBe(true);
    expect(saved.body.autoStartEnabled).toBe(true);
    expect(saved.body.autoStartTime).toBe('08:15');
    expect(saved.body.autoCloseEnabled).toBe(true);
    expect(saved.body.autoCloseTime).toBe('20:30');
    expect(saved.body.taskSync).toMatchObject({ attempted: false, ok: true });
  });
});
