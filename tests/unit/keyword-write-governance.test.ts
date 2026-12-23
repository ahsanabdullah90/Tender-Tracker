import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * P4-8 (MATCH-8): every change to a keyword group or the common ignore list goes through `applyKeywordChanges`, which
 * records it in the history. These three low-level writers skip the history, so only the repositories that own
 * them may call them; a script or service that needs to change keywords uses `applyKeywordChanges` instead.
 */
const LOW_LEVEL_WRITERS = ['saveDomainTrack', 'deleteDomainTrack', 'setCommonIgnoreWords'];
const ALLOWED = new Set([
  'src/server/db/repositories/trackChangesRepo.ts',
  'src/server/db/repositories/tracksRepo.ts',
  'src/server/db/repositories/trackRulesRepo.ts'
]);

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(ts|tsx|cjs|mjs|js)$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe('Keyword writes always reach the history (P4-8)', () => {
  it('no source file or script outside the keyword repositories calls a writer that skips the history', () => {
    const root = process.cwd();
    const offenders: string[] = [];
    for (const file of [...sourceFiles(path.join(root, 'src')), ...sourceFiles(path.join(root, 'scripts'))]) {
      const rel = path.relative(root, file).split(path.sep).join('/');
      if (ALLOWED.has(rel)) continue;
      const text = fs.readFileSync(file, 'utf8');
      for (const name of LOW_LEVEL_WRITERS) {
        if (new RegExp(`\\b${name}\\s*\\(`).test(text)) offenders.push(`${rel} calls ${name}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('only the keyword repositories write the group and ignore tables with SQL', () => {
    const root = process.cwd();
    const offenders: string[] = [];
    const sql = /(INSERT\s+(OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM)\s+domain_tracks\b/i;
    for (const file of [...sourceFiles(path.join(root, 'src')), ...sourceFiles(path.join(root, 'scripts'))]) {
      const rel = path.relative(root, file).split(path.sep).join('/');
      // The first-run seed fills an empty table, so it has no change to record.
      if (
        ALLOWED.has(rel) ||
        rel === 'src/server/db/seeders.ts' ||
        rel === 'src/server/db/schemaDomainTrackMigrations.ts'
      )
        continue;
      if (sql.test(fs.readFileSync(file, 'utf8'))) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
  });
});
