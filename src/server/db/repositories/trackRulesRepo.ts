/** Keyword group rules as the matcher needs them: stored groups parsed, plus the shared common ignore list (MATCH-9). */
import { db, safeJsonParse } from '../connection.js';
import type { DomainTrack } from '../../../shared/types.js';
import { normalizeKeywordWhitespace } from '../../../shared/keywordUtils.js';
import type { DomainTrackRow } from '../rowTypes.js';
import { getAppSetting, setAppSetting } from './appSettingsRepo.js';

/** App setting holding the common ignore list (a JSON array of words), shared by groups that switch it on. */
export const COMMON_IGNORE_SETTING = 'common_ignore_keywords';

/** Trims, collapses spaces and drops blank and repeated words (case-insensitive). */
export function normalizeKeywordList(words: string[] | null | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of words || []) {
    const clean = normalizeKeywordWhitespace(raw);
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(clean);
  }
  return out;
}

export function getCommonIgnoreWords(): string[] {
  return normalizeKeywordList(safeJsonParse<string[]>(getAppSetting(COMMON_IGNORE_SETTING), []));
}

export function setCommonIgnoreWords(words: string[]): string[] {
  const clean = normalizeKeywordList(words);
  setAppSetting(COMMON_IGNORE_SETTING, JSON.stringify(clean));
  return clean;
}

/** A stored group row as the app uses it (embedding left out). */
export function parseTrackRow(row: DomainTrackRow): DomainTrack {
  const { embedding: _embedding, ...rest } = row;
  return {
    ...rest,
    positive_keywords: safeJsonParse<string[]>(row.positive_keywords, []),
    negative_keywords: safeJsonParse<string[]>(row.negative_keywords, []),
    buyer_keywords: safeJsonParse<string[]>(row.buyer_keywords, []),
    required_keywords: safeJsonParse<string[]>(row.required_keywords, []),
    always_keep_keywords: safeJsonParse<string[]>(row.always_keep_keywords, []),
    use_common_ignore: row.use_common_ignore ? 1 : 0
  };
}

/** Active groups ready for matching: rules parsed, embedding kept, common ignore list attached where switched on. */
export function getMatchTracks(): (DomainTrack & {
  embedding: Buffer | null;
  common_ignore_keywords: string[];
})[] {
  const rows = db
    .prepare('SELECT * FROM domain_tracks WHERE is_active = 1 ORDER BY name ASC')
    .all() as DomainTrackRow[];
  const common = rows.some(r => r.use_common_ignore) ? getCommonIgnoreWords() : [];
  return rows.map(r => ({
    ...parseTrackRow(r),
    embedding: r.embedding ?? null,
    common_ignore_keywords: r.use_common_ignore ? common : []
  }));
}
