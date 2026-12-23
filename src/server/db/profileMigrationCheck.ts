import type Database from 'better-sqlite3';

/**
 * The check behind the one live Profiles migration (PR-3): after today's per-tender state is copied into Profile 1,
 * every count a screen shows must be the same read from the old `tenders` columns and from the new state rows.
 * Returns one line per mismatch; an empty list means the copy is faithful. The v31 migration throws on any line
 * (so the whole migration rolls back), and `scripts/check-profile-migration.ts` runs it on a copy of the live database.
 */
export function compareProfileCopy(database: Database.Database, profileId: string): string[] {
  const problems: string[] = [];
  const one = (sql: string, ...args: unknown[]) => (database.prepare(sql).get(...args) as { n: number }).n;
  const check = (label: string, oldSql: string, newSql: string) => {
    const before = one(oldSql);
    const after = one(newSql, profileId);
    if (before !== after) problems.push(`${label}: before ${before}, after ${after}`);
  };
  const S = 'tender_profile_state s WHERE s.profile_id = ?';
  check('tenders with a state row', 'SELECT COUNT(*) AS n FROM tenders', `SELECT COUNT(*) AS n FROM ${S}`);

  const stages = database
    .prepare("SELECT COALESCE(pipeline_status, 'New Opportunity') AS stage FROM tenders GROUP BY 1")
    .all() as { stage: string }[];
  for (const { stage } of stages) {
    const q = stage.replace(/'/g, "''");
    check(
      `stage ${stage}`,
      `SELECT COUNT(*) AS n FROM tenders WHERE COALESCE(pipeline_status, 'New Opportunity') = '${q}'`,
      `SELECT COUNT(*) AS n FROM ${S} AND s.stage = '${q}'`
    );
  }
  const flags: [string, string, string][] = [
    ['starred', 'COALESCE(is_bookmarked, 0) = 1', 's.is_starred = 1'],
    ['viewed', 'COALESCE(viewed, 0) = 1', 's.viewed = 1'],
    ['with notes', "COALESCE(status_notes, '') != ''", "s.notes != ''"],
    ['passed time set', 'passed_at IS NOT NULL', 's.passed_at IS NOT NULL'],
    ['fit score set', 'fit_score IS NOT NULL', 's.fit_score IS NOT NULL'],
    ['fit Review', 'COALESCE(fit_review, 0) = 1', 's.fit_review = 1'],
    ['fit rescued', 'COALESCE(fit_rescued, 0) = 1', 's.fit_rescued = 1'],
    ['needs review', 'COALESCE(needs_review, 0) = 1', 's.needs_review = 1'],
    ['matched a group', "COALESCE(domain_tracks, '[]') != '[]'", "s.domain_tracks != '[]'"],
    ['eligibility checked', 'eligibility_status IS NOT NULL', 's.eligibility_status IS NOT NULL'],
    ['with a gap report', 'gap_report IS NOT NULL', 's.gap_report IS NOT NULL']
  ];
  for (const [label, oldCond, newCond] of flags) {
    check(label, `SELECT COUNT(*) AS n FROM tenders WHERE ${oldCond}`, `SELECT COUNT(*) AS n FROM ${S} AND ${newCond}`);
  }
  // Submitted or Won at any time (retention protection) and Inbox / Pipeline groupings follow from the stage counts.
  const fitSum = (sql: string, ...args: unknown[]) =>
    (database.prepare(sql).get(...args) as { n: number | null }).n ?? 0;
  const scoreBefore = fitSum('SELECT SUM(COALESCE(fit_score, 0) + COALESCE(match_score, 0)) AS n FROM tenders');
  const scoreAfter = fitSum(
    `SELECT SUM(COALESCE(s.fit_score, 0) + COALESCE(s.match_score, 0)) AS n FROM ${S}`,
    profileId
  );
  if (scoreBefore !== scoreAfter) problems.push(`fit and match score sum: before ${scoreBefore}, after ${scoreAfter}`);

  const owned = [
    'domain_tracks',
    'keyword_changes',
    'triage_decisions',
    'tender_bid_teams',
    'tender_checklist_items',
    'tender_milestones',
    'proposal_drafts',
    'proposal_snapshots',
    'rfp_forms',
    'tender_chat_messages'
  ];
  for (const table of owned) {
    const left = one(`SELECT COUNT(*) AS n FROM ${table} WHERE profile_id IS NULL`);
    if (left > 0) problems.push(`${table}: ${left} row(s) have no profile`);
  }
  const ownLeft = one(
    "SELECT COUNT(*) AS n FROM companies WHERE profile_id IS NULL AND COALESCE(firm_role, 'own_primary') != 'jv_partner'"
  );
  if (ownLeft > 0) problems.push(`companies: ${ownLeft} own firm(s) have no profile`);
  const jvUnlinked = one(
    "SELECT COUNT(*) AS n FROM companies c WHERE c.firm_role = 'jv_partner' AND NOT EXISTS (SELECT 1 FROM company_profiles p WHERE p.company_id = c.id)"
  );
  if (jvUnlinked > 0) problems.push(`companies: ${jvUnlinked} JV partner(s) not linked to a profile`);
  return problems;
}
