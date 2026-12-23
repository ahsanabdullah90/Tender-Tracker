/** Health signals for the keyword groups, shown on the Keywords page (docs/13 MATCH-11). */
import { db, safeJsonParse } from '../connection.js';
import type { KeywordChangeItem, KeywordHealth } from '../../../shared/keywordChangeTypes.js';
import { countFilteredTenders } from './filteredTendersRepo.js';

/** A group that has not matched a new tender for this many days is flagged. */
const QUIET_GROUP_DAYS = 14;
/** A word is flagged when it matches more than this share of the unreviewed Inbox... */
const DOMINANT_WORD_SHARE = 0.5;
/** ...and the unreviewed Inbox has at least this many tenders. */
const DOMINANT_WORD_MIN_INBOX = 20;

const SEMANTIC_PREFIX = '✨';

export function getKeywordHealth(now = Date.now()): KeywordHealth {
  const cutoff = new Date(now - QUIET_GROUP_DAYS * 86_400_000).toISOString();

  // Groups added recently (per the change history) are too new to judge.
  const created = new Map<string, string>();
  const history = db
    .prepare(
      'SELECT changed_at, changes_json FROM keyword_changes WHERE COALESCE(profile_id, (SELECT id FROM profiles WHERE is_default = 1)) = active_profile()'
    )
    .all() as {
    changed_at: string;
    changes_json: string;
  }[];
  for (const row of history) {
    for (const item of safeJsonParse<KeywordChangeItem[]>(row.changes_json, [])) {
      if (item.action === 'create') created.set(item.trackId, row.changed_at);
    }
  }
  const groups = db
    .prepare(
      'SELECT id, name FROM domain_tracks WHERE is_active = 1 AND COALESCE(profile_id, (SELECT id FROM profiles WHERE is_default = 1)) = active_profile() ORDER BY name'
    )
    .all() as {
    id: string;
    name: string;
  }[];
  const recentMatch = db.prepare(
    `SELECT 1 FROM tenders_ps t, json_each(CASE WHEN json_valid(t.domain_tracks) THEN t.domain_tracks ELSE '[]' END) j
     WHERE j.value = ? AND datetime(t.created_at) >= datetime(?) LIMIT 1`
  );
  const quietGroups = groups
    .filter(g => {
      const createdAt = created.get(g.id);
      return !(createdAt && createdAt >= cutoff);
    })
    .filter(g => !recentMatch.get(g.name, cutoff))
    .map(g => g.name);

  const inbox = db
    .prepare(
      `SELECT matched_keywords FROM tenders_ps AS tenders
       WHERE COALESCE(ingestion_status, 'ready') = 'ready' AND pipeline_status = 'New Opportunity'`
    )
    .all() as { matched_keywords: string | null }[];
  const counts = new Map<string, number>();
  for (const row of inbox) {
    const words = new Set(
      safeJsonParse<string[]>(row.matched_keywords, [])
        .filter(w => !w.startsWith(SEMANTIC_PREFIX))
        .map(w => w.toLowerCase())
    );
    for (const w of words) counts.set(w, (counts.get(w) ?? 0) + 1);
  }
  const dominantWords =
    inbox.length < DOMINANT_WORD_MIN_INBOX
      ? []
      : [...counts.entries()]
          .filter(([, count]) => count > inbox.length * DOMINANT_WORD_SHARE)
          .sort((a, b) => b[1] - a[1])
          .map(([word, count]) => ({ word, count }));

  const filtered = countFilteredTenders();
  return {
    quietGroups,
    dominantWords,
    unreviewedInbox: inbox.length,
    filteredHadWantedWord: filtered.hadWantedWord
  };
}
