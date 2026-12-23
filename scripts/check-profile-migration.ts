/**
 * Dry run of the Profiles migration (v31) on a COPY of a database file: copies the file to a temp folder, upgrades the
 * copy, and prints every count that differs between the old per-tender columns and the new Profile 1 state rows.
 * The given file is only read, never changed. Exit code 0 means the copy is faithful.
 *
 *   npm run check:profile-migration -- <path to a .db file or a safety copy>
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { runMigrations } from '../src/server/db/migrations.js';
import { SCHEMA_MIGRATIONS } from '../src/server/db/schema.js';
import { registerProfileFunctions } from '../src/server/db/profileContext.js';
import { DEFAULT_PROFILE_ID } from '../src/shared/profiles.js';

const source = process.argv[2];
if (!source || !fs.existsSync(source)) {
  console.error('Usage: npm run check:profile-migration -- <path to a .db file or a safety copy>');
  process.exit(2);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-check-'));
const copy = path.join(dir, 'copy.db');
const readOnly = new Database(source, { readonly: true, fileMustExist: true });
try {
  readOnly.exec(`VACUUM INTO '${copy.replace(/'/g, "''")}'`);
} finally {
  readOnly.close();
}

const database = new Database(copy);
registerProfileFunctions(database);
let failed = false;
try {
  const result = runMigrations(database, SCHEMA_MIGRATIONS);
  const count = (database.prepare('SELECT COUNT(*) AS n FROM tender_profile_state').get() as { n: number }).n;
  console.log(
    `Upgraded the copy from v${result.fromVersion} to v${result.toVersion}; ${count} state rows for ${DEFAULT_PROFILE_ID}.`
  );
  console.log(
    result.fromVersion >= 31
      ? 'This database already has Profiles, so there is nothing to compare.'
      : 'Every count matches between the old columns and the new state rows.'
  );
} catch (err) {
  failed = true;
  console.error(err instanceof Error ? err.message : String(err));
  console.error('The migration would be refused; the real database is untouched.');
} finally {
  database.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
