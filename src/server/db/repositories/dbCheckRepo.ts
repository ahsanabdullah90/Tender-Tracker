import type Database from 'better-sqlite3';
import { db } from '../connection.js';
import { asErrorLike } from '../../../shared/errors.js';

const MAX_DETAIL = 200;

/**
 * `PRAGMA quick_check`: reads the whole database file and reports the first damage found. Blocks other database work
 * while it runs, so callers run it once a day when nothing else is busy. A file too damaged to read counts as failed.
 */
export function runQuickCheck(database: Database.Database = db): { ok: boolean; detail: string | null } {
  try {
    const result = String(database.pragma('quick_check(1)', { simple: true }));
    return result === 'ok' ? { ok: true, detail: null } : { ok: false, detail: result.slice(0, MAX_DETAIL) };
  } catch (err) {
    return { ok: false, detail: asErrorLike(err).message.slice(0, MAX_DETAIL) };
  }
}
