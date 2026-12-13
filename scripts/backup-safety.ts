/**
 * Takes a labelled safety copy of the live data before a data fix: `npm run backup:safety -- <label>`.
 * Writes `data/backups/safety/<label>-<timestamp>.zip` (database without the search index, Firm Vault, proposals).
 * Safe while the app is running: the database is opened read-only and copied with VACUUM INTO.
 * Set TENDER_DATA_DIR to use another data folder.
 */
import Database from 'better-sqlite3';
import { DB_PATH } from '../src/server/domain/paths.js';
import { createSafetyBackup } from '../src/server/db/repositories/backupCompactRepo.js';

const label = process.argv.slice(2).join(' ').trim() || 'manual';
const source = new Database(DB_PATH, { readonly: true, fileMustExist: true });
try {
  const result = createSafetyBackup(label, source);
  console.log(`Safety copy saved: ${result.path} (${(result.sizeBytes / 1024 / 1024).toFixed(1)} MB)`);
} finally {
  source.close();
}
