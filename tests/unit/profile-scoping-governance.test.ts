import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

/**
 * CI-B: profile scoping governance. Any SQL in a repository that reads or writes a profile-owned table must say which
 * profile it means (`profile_id`, `active_profile()`, or the shared helpers `ownRowSql` / `OWN` from `profileOwnedSql.ts`),
 * so a new query cannot quietly read or change another profile's rows. The few statements that are tender-wide or
 * profile-neutral on purpose are listed below with the reason; keep that list short.
 * Also: no `.prepare(` outside `src/server/db/` (SQL lives in repositories only).
 */
const root = path.resolve(__dirname, '../..');
const repoDir = path.join(root, 'src/server/db/repositories');

/** Tables whose rows belong to one profile (R-0 section 3 plus the later per-profile tables). */
const PROFILE_OWNED_TABLES = [
  'domain_tracks',
  'keyword_changes',
  'triage_decisions',
  'companies',
  'tender_bid_teams',
  'tender_checklist_items',
  'tender_milestones',
  'proposal_drafts',
  'proposal_snapshots',
  'rfp_forms',
  'tender_chat_messages',
  'tender_profile_state',
  'company_profiles',
  'filtered_listing_fit',
  'proposal_marking_reviews'
];

/** What counts as "this statement says which profile it means". */
const SCOPE_MARKERS = [/profile_id/, /active_profile\(\)/, /\$\{\w*(?:OWN|VISIBLE|ownRowSql|[Pp]rofile)\w*/];

/** Statements that are tender-wide or profile-neutral on purpose: `file` plus a snippet of the SQL, and why. */
const R = 'src/server/db/repositories/';
const ALLOWLIST: { file: string; includes: string; why: string }[] = [
  {
    file: R + 'alertsRepo.ts',
    includes: 'UPDATE tender_profile_state SET viewed = 0',
    why: 'A corrigendum marks the tender unread for every profile that holds it.'
  },
  {
    file: R + 'exclusionSweepRepo.ts',
    includes: 'FROM tenders',
    why: 'Sweep of the shared listing columns; it only counts holders in tender_profile_state.'
  },
  {
    file: R + 'filteredTendersRepo.ts',
    includes: 'DELETE FROM filtered_listing_fit',
    why: 'Clean-up of the shared Filtered out list: a listing that is gone has no fit rows for any profile.'
  },
  {
    file: R + 'listingFitRepo.ts',
    includes: 'DELETE FROM filtered_listing_fit WHERE listing_id = ?',
    why: 'A listing that left the shared Filtered out list loses its fit rows for every profile.'
  },
  {
    file: R + 'firmVaultRepo.ts',
    includes: 'FROM companies WHERE id = ?',
    why: 'By primary key, after isCompanyVisible() or getCompanyById() (both profile-scoped) has accepted the id.'
  },
  {
    file: R + 'firmVaultRepo.ts',
    includes: 'INSERT INTO companies',
    why: 'The row is linked to the active profile right after (company_profiles / profile_id), after the visibility check.'
  },
  {
    file: R + 'machineSecretsRepo.ts',
    includes: 'SELECT MAX(',
    why: 'Whole-database change detection for the OneDrive machine sync, not a per-profile read.'
  },
  {
    file: R + 'profileCompaniesRepo.ts',
    includes: 'company_id',
    why: 'The company-to-profile link table is managed by company id; it is the scoping mechanism itself.'
  },
  {
    file: R + 'profileCompaniesRepo.ts',
    includes: 'FROM companies WHERE id = ?',
    why: 'Reads a company by primary key to decide how it may be linked.'
  },
  {
    file: R + 'proposalsRepo.ts',
    includes: 'UPDATE proposal_drafts SET is_stale = 1',
    why: "A corrigendum makes every profile's drafts for the tender stale (tender-wide on purpose)."
  },
  {
    file: R + 'restoreDrillRepo.ts',
    includes: 'UNION SELECT docx_path FROM proposal_drafts',
    why: 'The restore drill checks the whole backup: the saved files of every profile, read from the restored copy.'
  },
  {
    file: R + 'systemRepo.ts',
    includes: 'SELECT id FROM tenders WHERE NOT EXISTS',
    why: 'Expiry sweep: a listing nobody in any profile works on.'
  },
  {
    file: R + 'tenderChatRepo.ts',
    includes: 'FROM tender_chat_messages WHERE id = ?',
    why: 'Reads back the message this call has just inserted for the active profile.'
  },
  {
    file: R + 'tenderLifecycleRepo.ts',
    includes: 'SELECT id FROM tenders WHERE id IN',
    why: 'Protected-stage lookup built from profile-aware SQL fragments (PROTECTED_STAGE_SQL, WANTED_BY_OTHER_PROFILE_SQL).'
  },
  {
    file: R + 'trackChangesRepo.ts',
    includes: 'UPDATE keyword_changes SET hidden_count',
    why: 'Updates the history row this call has just created, by its id.'
  },
  {
    file: R + 'tracksRepo.ts',
    includes: 'embedding',
    why: 'Embedding back-fill works on every group whatever its profile; it changes no profile data.'
  },
  {
    file: R + 'tracksRepo.ts',
    includes: 'SELECT 1 FROM domain_tracks WHERE id = ?',
    why: 'Existence check by id, followed by the profile-scoped read of the same row.'
  },
  {
    file: R + 'tracksRepo.ts',
    includes: 'SELECT COUNT(*) as c FROM domain_tracks',
    why: 'The "user cleared all groups" flag is app-wide: set only when no group is left in any profile.'
  },
  {
    file: R + 'tracksRepo.ts',
    includes: 'SELECT * FROM domain_tracks ORDER BY name',
    why: "Copy of one profile's groups to a new profile; the rows are filtered by profile in code."
  },
  {
    file: R + 'triageDecisionsRepo.ts',
    includes: 'FROM triage_decisions WHERE id = ?',
    why: 'By primary key of a decision this call has just written for the active profile.'
  },
  {
    file: R + 'triageDecisionsRepo.ts',
    includes: 'UPDATE triage_decisions SET undone_at = ? WHERE id = ?',
    why: 'By primary key of a decision found through the profile-scoped listing.'
  },
  {
    file: R + 'triageDecisionsRepo.ts',
    includes: 'FROM triage_decisions ${where}',
    why: '`where` is built from OWN_DECISION_SQL (the active profile).'
  },
  {
    file: R + 'triageDecisionsRepo.ts',
    includes: 'FROM triage_decisions td',
    why: '`where` is built with the active-profile condition (own).'
  }
];

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return entry.name.endsWith('.ts') ? [full] : [];
  });
}

/** The text of every string literal passed straight to `.prepare(` / `.exec(` in a source file. */
function sqlLiterals(source: string): { sql: string; line: number }[] {
  const found: { sql: string; line: number }[] = [];
  const start = /\.(?:prepare|exec)\(\s*/g;
  let m: RegExpExecArray | null;
  while ((m = start.exec(source)) !== null) {
    const i = m.index + m[0].length;
    const quote = source[i];
    if (quote !== '`' && quote !== "'" && quote !== '"') continue;
    let j = i + 1;
    let depth = 0;
    while (j < source.length) {
      const c = source[j];
      if (c === '\\') {
        j += 2;
        continue;
      }
      if (quote === '`' && c === '$' && source[j + 1] === '{') {
        depth++;
        j += 2;
        continue;
      }
      if (quote === '`' && depth > 0 && c === '}') {
        depth--;
        j++;
        continue;
      }
      if (c === quote && depth === 0) break;
      j++;
    }
    found.push({ sql: source.slice(i + 1, j), line: source.slice(0, m.index).split('\n').length });
  }
  return found;
}

function touchesOwnedTable(sql: string): boolean {
  return PROFILE_OWNED_TABLES.some(table => new RegExp(`\\b(?:FROM|JOIN|INTO|UPDATE)\\s+${table}\\b`, 'i').test(sql));
}

describe('profile scoping governance (CI-B)', () => {
  it('every repository statement on a profile-owned table names the profile it means', () => {
    const offenders: string[] = [];
    const used = new Set<number>();
    for (const file of walk(repoDir)) {
      const rel = path.relative(root, file).replace(/\\/g, '/');
      for (const { sql, line } of sqlLiterals(fs.readFileSync(file, 'utf8'))) {
        if (!touchesOwnedTable(sql)) continue;
        if (SCOPE_MARKERS.some(marker => marker.test(sql))) continue;
        const allowed = ALLOWLIST.findIndex(a => a.file === rel && sql.includes(a.includes));
        if (allowed >= 0) {
          used.add(allowed);
          continue;
        }
        offenders.push(`${rel}:${line}  ${sql.replace(/\s+/g, ' ').slice(0, 110)}`);
      }
    }
    expect(offenders).toEqual([]);
    const unused = ALLOWLIST.filter((_, index) => !used.has(index)).map(a => a.file + ' :: ' + a.includes);
    expect(unused).toEqual([]);
  });

  it('keeps the allowlist short and explained', () => {
    expect(ALLOWLIST.length).toBeLessThanOrEqual(25);
    for (const entry of ALLOWLIST) expect(entry.why.length).toBeGreaterThan(10);
  });

  it('has no .prepare( outside src/server/db/ (SQL lives in repositories only)', () => {
    const offenders: string[] = [];
    for (const file of walk(path.join(root, 'src'))) {
      const rel = path.relative(root, file).replace(/\\/g, '/');
      if (rel.startsWith('src/server/db/')) continue;
      const lines = fs.readFileSync(file, 'utf8').split('\n');
      lines.forEach((text, index) => {
        if (/\.prepare\(/.test(text)) offenders.push(`${rel}:${index + 1}`);
      });
    }
    expect(offenders).toEqual([]);
  });
});
