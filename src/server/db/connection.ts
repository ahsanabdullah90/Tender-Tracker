import crypto from 'crypto';
import fs from 'fs';
import Database from 'better-sqlite3';
import {
  DATA_DIR,
  BACKUPS_DIR,
  DOSSIERS_DIR,
  FIRM_VAULT_DIR,
  PROPOSALS_DIR,
  SESSIONS_DIR,
  LOGS_DIR,
  TESSDATA_DIR,
  DB_PATH,
  ensureDataDirectories
} from '../domain/paths.js';
import { reportIgnoredError } from '../../shared/errors.js';
import { registerProfileFunctions } from './profileContext.js';

export {
  DATA_DIR,
  BACKUPS_DIR,
  DOSSIERS_DIR,
  FIRM_VAULT_DIR,
  PROPOSALS_DIR,
  SESSIONS_DIR,
  LOGS_DIR,
  TESSDATA_DIR,
  DB_PATH,
  ensureDataDirectories
};

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

export const db = new Database(DB_PATH);

// Configure SQLite pragmas for solo laptop performance and concurrency safety
db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 5000');
db.pragma('synchronous = NORMAL');
db.pragma('foreign_keys = ON');
registerProfileFunctions(db);

export function closeDatabase(): void {
  try {
    db.pragma('wal_checkpoint(TRUNCATE)');
  } catch (err) {
    reportIgnoredError('Database', err);
  }
  db.close();
}

export function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    if (parsed === null || parsed === undefined) return fallback;
    if (Array.isArray(fallback) && !Array.isArray(parsed)) return fallback;
    if (
      !Array.isArray(fallback) &&
      typeof fallback === 'object' &&
      fallback !== null &&
      (typeof parsed !== 'object' || Array.isArray(parsed))
    ) {
      return fallback;
    }
    return parsed as T;
  } catch {
    return fallback;
  }
}

/** Generates a compact time-sortable unique record ID with the given prefix. */
export function generateRecordId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}
