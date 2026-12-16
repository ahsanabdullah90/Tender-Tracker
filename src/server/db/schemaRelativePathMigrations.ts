import fs from 'fs';
import path from 'path';
import { DATA_DIR } from '../domain/paths.js';
import type { Migration } from './migrations.js';

/**
 * The relative form of an old absolute file path, or null to leave it alone (B2). A path inside the data folder
 * becomes relative to it. A path saved by another PC or another data folder is rewritten only when its own file is
 * not here and it names the `firm-vault` or `proposals` folder: it points nowhere, and this PC's copy of that
 * folder is where a Pull or restore puts the file.
 */
export function relativizeStoredPath(
  value: string | null,
  topFolder: 'firm-vault' | 'proposals',
  dataDir: string = DATA_DIR,
  exists: (p: string) => boolean = fs.existsSync
): string | null {
  if (!value || !(path.isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value))) return null;
  const rel = path.relative(dataDir, path.resolve(value));
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel.split(path.sep).join('/');
  if (exists(value)) return null;
  const parts = value.split(/[\\/]+/);
  const at = parts.lastIndexOf(topFolder);
  if (at < 0 || at === parts.length - 1) return null;
  return parts.slice(at).join('/');
}

const COLUMNS: Array<{ table: string; column: string; top: 'firm-vault' | 'proposals' }> = [
  { table: 'companies', column: 'logo_path', top: 'firm-vault' },
  { table: 'companies', column: 'letterhead_path', top: 'firm-vault' },
  { table: 'knowledge_base_items', column: 'local_path', top: 'firm-vault' },
  { table: 'proposal_drafts', column: 'docx_path', top: 'proposals' },
  { table: 'proposal_drafts', column: 'working_docx_path', top: 'proposals' },
  { table: 'proposal_drafts', column: 'xlsx_path', top: 'proposals' }
];

/** Schema migration v26: Firm Vault and proposal file paths are stored relative to the data folder. */
export const RELATIVE_PATH_MIGRATIONS: readonly Migration[] = [
  {
    version: 26,
    name: 'relative_file_paths',
    up: database => {
      for (const { table, column, top } of COLUMNS) {
        const rows = database
          .prepare(`SELECT rowid AS rid, ${column} AS value FROM ${table} WHERE ${column} IS NOT NULL`)
          .all() as Array<{
          rid: number;
          value: string;
        }>;
        const update = database.prepare(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`);
        for (const row of rows) {
          const relative = relativizeStoredPath(row.value, top);
          if (relative) update.run(relative, row.rid);
        }
      }
    }
  }
];
