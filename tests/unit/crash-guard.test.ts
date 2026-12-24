import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CRASH_EXIT_CODE,
  describeCrash,
  installCrashGuard,
  readLastCrash,
  writeCrashRecord
} from '../../src/server/services/crashGuard.js';

/** Raises a process event the way Node does for an uncaught error (the typed emit overloads do not allow it). */
function fire(event: string, reason: unknown): void {
  (process as unknown as { emit: (e: string, ...a: unknown[]) => boolean }).emit(event, reason);
}

/** UP-10: an error nothing caught is logged, recorded, the database closed, and the app exits so the tray restarts it. */
describe('crash guard (UP-10)', () => {
  let dir: string;
  let file: string;
  const uninstall: (() => void)[] = [];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-up10-'));
    file = path.join(dir, 'last-crash.json');
  });

  afterEach(() => {
    while (uninstall.length) uninstall.pop()!();
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function install(over: Partial<Parameters<typeof installCrashGuard>[0]> = {}) {
    const calls: string[] = [];
    const exit = vi.fn((code: number) => {
      calls.push(`exit:${code}`);
    });
    uninstall.push(
      installCrashGuard({
        closeDatabase: () => calls.push('db'),
        closeLogger: reason => calls.push(`log:${reason}`),
        exit,
        file,
        now: () => new Date('2026-12-24T10:00:00.000Z'),
        ...over
      })
    );
    return { calls, exit };
  }

  it('records the cause, closes the database and the log, then exits with code 1', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { calls, exit } = install();
    fire('uncaughtException', new Error('boom in a timer'));
    expect(calls).toEqual(['db', 'log:Crash', `exit:${CRASH_EXIT_CODE}`]);
    expect(exit).toHaveBeenCalledWith(1);
    const saved = readLastCrash(file);
    expect(saved?.kind).toBe('uncaughtException');
    expect(saved?.message).toBe('Error: boom in a timer');
    expect(saved?.at).toBe('2026-12-24T10:00:00.000Z');
    expect(saved?.stack).toContain('boom in a timer');
  });

  it('treats an unhandled promise rejection the same way, also when the reason is not an Error', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { exit } = install();
    fire('unhandledRejection', 'plain text reason');
    expect(exit).toHaveBeenCalledWith(1);
    expect(readLastCrash(file)).toMatchObject({
      kind: 'unhandledRejection',
      message: 'plain text reason',
      stack: null
    });
  });

  it('still exits when the database will not close or the record cannot be written', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const blocker = path.join(dir, 'a-file');
    fs.writeFileSync(blocker, 'x');
    const { exit } = install({
      file: path.join(blocker, 'last-crash.json'),
      closeDatabase: () => {
        throw new Error('database is locked');
      }
    });
    fire('uncaughtException', new Error('second problem'));
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('exits at once when a second failure arrives while the first is still being handled', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let reentered = false;
    const { exit } = install({
      closeDatabase: () => {
        if (!reentered) {
          reentered = true;
          fire('uncaughtException', new Error('while closing'));
        }
      }
    });
    fire('uncaughtException', new Error('first'));
    expect(exit.mock.calls.length).toBe(2);
    expect(readLastCrash(file)?.message).toBe('Error: first');
  });

  it('removes its handlers again when uninstalled', () => {
    const before = process.listenerCount('uncaughtException');
    const off = installCrashGuard({ closeDatabase: () => {}, closeLogger: () => {}, exit: () => {}, file });
    expect(process.listenerCount('uncaughtException')).toBe(before + 1);
    off();
    expect(process.listenerCount('uncaughtException')).toBe(before);
  });

  it('keeps secrets out of the saved cause and returns null for a missing or damaged file', () => {
    const record = describeCrash(
      'uncaughtException',
      new Error('request failed with api_key=sk-ant-abcdefghijklmnop1234567890')
    );
    expect(record.message).not.toContain('sk-ant-abcdefghijklmnop1234567890');
    expect(readLastCrash(file)).toBeNull();
    fs.writeFileSync(file, '{ not json');
    expect(readLastCrash(file)).toBeNull();
    writeCrashRecord(record, file);
    expect(readLastCrash(file)?.at).toBe(record.at);
  });
});
