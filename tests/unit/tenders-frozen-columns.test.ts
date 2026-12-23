import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { PROFILE_STATE_COLUMN_MAP } from '../../src/shared/profiles.js';

/**
 * PR-7 guard: since P-1b the per-profile facts live in `tender_profile_state`, and the old `tenders` columns keep
 * their pre-migration values. A new tender may still INSERT them (the seed source), but nothing outside the schema
 * migrations may UPDATE them on `tenders`: updates go through `tenders_ps`, which writes the state row.
 */
const FROZEN = PROFILE_STATE_COLUMN_MAP.map(([tenderCol]) => tenderCol);
const SRC = path.resolve(__dirname, '../../src');

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

/** Files that may update the old columns: the migrations (history and the v31 copy) and the view's own triggers. */
const ALLOWED = /[\\/]db[\\/](schema[A-Za-z]*|profileView|profileMigrationCheck)\.ts$/;

function frozenUpdates(text: string): string[] {
  const hits: string[] = [];
  for (const m of text.matchAll(/UPDATE\s+tenders\b(?!_)([\s\S]{0,700}?)(?:WHERE|`|$)/g)) {
    const hit = FROZEN.find(col => new RegExp(`\\b${col}\\s*=`).test(m[1] ?? ''));
    if (hit) hits.push(hit);
  }
  return hits;
}

describe('old per-profile tenders columns are never updated (PR-7)', () => {
  it('finds no UPDATE of a per-profile column on the tenders table outside the migrations', () => {
    const offenders: string[] = [];
    for (const file of walk(SRC)) {
      if (ALLOWED.test(file)) continue;
      const text = fs.readFileSync(file, 'utf8');
      for (const hit of frozenUpdates(text)) offenders.push(`${path.relative(SRC, file)}: UPDATE tenders SET ${hit}`);
    }
    expect(offenders).toEqual([]);
  });

  it('does flag an UPDATE of a frozen column on tenders, and lets tenders_ps and shared columns through', () => {
    expect(frozenUpdates("UPDATE tenders SET pipeline_status = 'Passed' WHERE id = ?")).toEqual(['pipeline_status']);
    expect(frozenUpdates('UPDATE tenders SET title = ?, is_bookmarked = 1 WHERE id = ?')).toEqual(['is_bookmarked']);
    expect(frozenUpdates("UPDATE tenders_ps SET pipeline_status = 'Passed' WHERE id = ?")).toEqual([]);
    expect(frozenUpdates('UPDATE tenders SET title = ?, closing_date = ? WHERE id = ?')).toEqual([]);
  });

  it('allows an INSERT of those columns (the seed for a new tender)', () => {
    const insertFile = fs.readFileSync(path.join(SRC, 'server/db/repositories/tenderIngestRepo.ts'), 'utf8');
    expect(insertFile).toMatch(/INSERT INTO tenders \([\s\S]*pipeline_status/);
  });
});
