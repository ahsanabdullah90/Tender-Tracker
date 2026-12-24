import fs from 'fs';
import path from 'path';
import { DATA_DIR } from '../domain/paths.js';
import { redactSecrets } from './logger.js';
import { reportIgnoredError } from '../../shared/errors.js';
import type { CrashRecord } from '../../shared/healthReport.js';

/**
 * UP-10: an unexpected error that nothing caught (`uncaughtException`, `unhandledRejection`) leaves Node in an unknown
 * state, so the app writes the cause to the session log and to `data/last-crash.json` (the Health page reads it), closes
 * the database cleanly and exits with code 1. The tray treats any non-zero exit as a crash and restarts the server.
 */

export const CRASH_FILE = path.resolve(DATA_DIR, 'last-crash.json');

/** Exit code of a crash. The tray restarts the server after any code except 0 (clean) and 78 (safety copy failed). */
export const CRASH_EXIT_CODE = 1;

const MESSAGE_MAX = 400;
const STACK_MAX = 4000;

export function describeCrash(kind: CrashRecord['kind'], reason: unknown, now: Date = new Date()): CrashRecord {
  const err = reason instanceof Error ? reason : null;
  const message = redactSecrets(err ? `${err.name}: ${err.message}` : String(reason)).slice(0, MESSAGE_MAX);
  const stack = err?.stack ? redactSecrets(err.stack).slice(0, STACK_MAX) : null;
  return { at: now.toISOString(), kind, message, stack };
}

export function writeCrashRecord(record: CrashRecord, file: string = CRASH_FILE): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(record, null, 2), 'utf8');
}

/** The newest recorded crash, or null when there is none or the file cannot be read. */
export function readLastCrash(file: string = CRASH_FILE): CrashRecord | null {
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return null; // No crash has been recorded.
  }
  try {
    const parsed = JSON.parse(raw) as Partial<CrashRecord>;
    if (typeof parsed.at !== 'string' || typeof parsed.message !== 'string') return null;
    const kind = parsed.kind === 'unhandledRejection' ? 'unhandledRejection' : 'uncaughtException';
    return {
      at: parsed.at,
      kind,
      message: parsed.message,
      stack: typeof parsed.stack === 'string' ? parsed.stack : null
    };
  } catch (err) {
    reportIgnoredError('CrashGuard.read', err);
    return null;
  }
}

export interface CrashGuardHooks {
  closeDatabase: () => void;
  closeLogger: (reason: string) => void;
  exit: (code: number) => void;
  file?: string;
  now?: () => Date;
}

/** Installs the two process handlers. Returns a function that removes them again (used by tests). */
export function installCrashGuard(hooks: CrashGuardHooks): () => void {
  let handling = false;
  const handle = (kind: CrashRecord['kind'], reason: unknown): void => {
    if (handling) {
      hooks.exit(CRASH_EXIT_CODE); // A second failure while closing: stop at once.
      return;
    }
    handling = true;
    const record = describeCrash(kind, reason, hooks.now?.());
    try {
      console.error(
        `[Tender Tracker] Unexpected error (${kind}); closing and restarting.`,
        record.stack ?? record.message
      );
    } catch {
      /* the log itself failed: nothing else can be done about it */
    }
    try {
      writeCrashRecord(record, hooks.file);
    } catch (err) {
      reportIgnoredError('CrashGuard.write', err);
    }
    try {
      hooks.closeDatabase();
    } catch (err) {
      reportIgnoredError('CrashGuard.closeDatabase', err);
    }
    try {
      hooks.closeLogger('Crash');
    } catch {
      /* the log is already closed or unwritable */
    }
    hooks.exit(CRASH_EXIT_CODE);
  };
  const onException = (err: unknown) => handle('uncaughtException', err);
  const onRejection = (reason: unknown) => handle('unhandledRejection', reason);
  process.on('uncaughtException', onException);
  process.on('unhandledRejection', onRejection);
  return () => {
    process.off('uncaughtException', onException);
    process.off('unhandledRejection', onRejection);
  };
}
