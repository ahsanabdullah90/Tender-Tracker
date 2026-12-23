import type Database from 'better-sqlite3';
import { PROFILE_STATE_COLUMN_MAP, TENDERS_VIEW } from '../../shared/profiles.js';

/** Value a state column takes when the old `tenders` value is NULL (mirrors the column defaults of `tender_profile_state`). */
const STATE_DEFAULTS: Record<string, string> = {
  stage: "'New Opportunity'",
  notes: "''",
  is_starred: '0',
  viewed: '0',
  domain_tracks: "'[]'",
  matched_keywords: "'[]'",
  match_score: '0',
  fit_review: '0',
  fit_rescued: '0',
  needs_review: '0'
};
const withDefault = (expr: string, stateCol: string): string =>
  STATE_DEFAULTS[stateCol] ? `COALESCE(${expr}, ${STATE_DEFAULTS[stateCol]})` : expr;

/** Bump when the SQL below changes, so an existing database rebuilds the view and triggers at the next start. */
const VIEW_REVISION = 2;

/**
 * `tenders_ps` (P-1b): every `tenders` column, with the per-profile ones (R-0 section 2) taken from the active
 * profile's `tender_profile_state` row. A tender without a state row shows its old `tenders` values. Repositories
 * read this view wherever they need a per-profile fact (`FROM tenders_ps AS tenders`) and `UPDATE tenders_ps` to
 * change one: INSTEAD OF triggers send each changed per-profile column to the state row (created on first write) and
 * each changed shared column to `tenders`. Nothing writes the old per-profile `tenders` columns again (PR-7); they
 * keep the pre-migration values. A trigger on `tenders` gives every new tender a state row for the active profile only (P-2b): a profile has a tender once
 * it has a state row, and the scan adds or removes rows by what each profile's keyword groups match.
 *
 * Rebuilt at start when the live `tenders` column list or `VIEW_REVISION` changed.
 */
export function ensureTenderProfileView(database: Database.Database): void {
  const columns = (database.pragma('table_info(tenders)') as { name: string }[]).map(c => c.name);
  const stateCol = new Map(PROFILE_STATE_COLUMN_MAP.map(([tenderCol, state]) => [tenderCol, state]));
  const select = columns.map(col => {
    const state = stateCol.get(col);
    return state ? `CASE WHEN ps.tender_id IS NULL THEN t.${col} ELSE ps.${state} END AS ${col}` : `t.${col} AS ${col}`;
  });
  const createSql = `CREATE VIEW ${TENDERS_VIEW} AS /* rev ${VIEW_REVISION} */
      SELECT ${select.join(', ')}
      FROM tenders t
      LEFT JOIN tender_profile_state ps ON ps.tender_id = t.id AND ps.profile_id = active_profile()`;
  const existing = database
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'view' AND name = ?")
    .get(TENDERS_VIEW) as { sql: string } | undefined;
  if (existing?.sql === createSql) return; // steady state: nothing to rebuild

  const stateCols = PROFILE_STATE_COLUMN_MAP.map(([, state]) => state);
  const insertCols = ['tender_id', 'profile_id', ...stateCols].join(', ');
  const newValues = PROFILE_STATE_COLUMN_MAP.map(([tenderCol, state]) => withDefault(`NEW.${tenderCol}`, state));
  const stmts: string[] = [`DROP VIEW IF EXISTS ${TENDERS_VIEW}`, createSql];
  for (const [tenderCol, state] of PROFILE_STATE_COLUMN_MAP) {
    stmts.push(`CREATE TRIGGER tenders_ps_u_${tenderCol} INSTEAD OF UPDATE OF ${tenderCol} ON ${TENDERS_VIEW} BEGIN
      INSERT INTO tender_profile_state (${insertCols}) VALUES (OLD.id, active_profile(), ${newValues.join(', ')})
      ON CONFLICT (tender_id, profile_id) DO UPDATE SET ${state} = excluded.${state}, updated_at = CURRENT_TIMESTAMP;
    END`);
  }
  for (const col of columns.filter(c => !stateCol.has(c))) {
    stmts.push(`CREATE TRIGGER tenders_ps_u_${col} INSTEAD OF UPDATE OF ${col} ON ${TENDERS_VIEW} BEGIN
      UPDATE tenders SET ${col} = NEW.${col} WHERE id = OLD.id;
    END`);
  }
  stmts.push(`CREATE TRIGGER tenders_seed_profile_state AFTER INSERT ON tenders BEGIN
      INSERT OR IGNORE INTO tender_profile_state (${insertCols}) SELECT NEW.id, active_profile(), ${newValues.join(', ')};
    END`);

  const old = database
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'trigger' AND (name LIKE 'tenders_ps_u_%' OR name = 'tenders_seed_profile_state')"
    )
    .all() as { name: string }[];
  const drops = old.map(t => `DROP TRIGGER IF EXISTS ${t.name}`);
  database.transaction(() => {
    for (const sql of [...drops, ...stmts]) database.exec(sql);
  })();
}

/**
 * SQL that creates the state row of `profileSql` (a literal or `active_profile()`) for tenders that have none, from
 * their old `tenders` values. `whereSql` picks the tenders (for example `t.id = ?`). The v31 migration uses it for
 * every tender.
 */
export function seedProfileStateSql(profileSql: string, whereSql = '1 = 1'): string {
  const cols = PROFILE_STATE_COLUMN_MAP.map(([, state]) => state).join(', ');
  const values = PROFILE_STATE_COLUMN_MAP.map(([tenderCol, state]) => withDefault(`t.${tenderCol}`, state)).join(', ');
  return `INSERT OR IGNORE INTO tender_profile_state (tender_id, profile_id, ${cols})
    SELECT t.id, ${profileSql}, ${values} FROM tenders t WHERE ${whereSql}`;
}
