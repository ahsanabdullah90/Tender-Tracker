import { AlertDecisionError, acceptAlert } from './alertDecisionsRepo.js';
import { db, generateRecordId } from '../connection.js';
import { currentProfileId } from '../profileContext.js';
import { getDefaultProfileId } from './profilesRepo.js';
import { DomainTrack, CorrigendumLog } from '../../../shared/types.js';
import { normalizeKeywordWhitespace } from '../../../shared/keywordUtils.js';
import {
  buildTrackEmbeddingText,
  computeFastSemanticEmbedding,
  serializeEmbedding,
  EMBEDDING_BLOB_BYTES,
  MINILM_BLOB_HEADER_HEX
} from '../../domain/embeddingService.js';
import type { CountRow, DomainTrackRow } from '../rowTypes.js';
import { reScoreTendersAgainstTracks } from './trackRescoreRepo.js';
import { normalizeKeywordList, parseTrackRow } from './trackRulesRepo.js';
export { reScoreTendersAgainstTracks } from './trackRescoreRepo.js';

export interface TrackEmbeddingBackfillRow {
  id: string;
  name: string;
  positive_keywords: string;
  embedding: Buffer | null;
}

/** Tracks whose stored embedding is missing, legacy-untagged, or not in the MiniLM space. */
export function getTracksNeedingModelEmbedding(): TrackEmbeddingBackfillRow[] {
  return db
    .prepare(
      `
    SELECT id, name, positive_keywords, embedding FROM domain_tracks
    WHERE embedding IS NULL
       OR length(embedding) <> ?
       OR hex(substr(embedding, 1, 4)) <> ?
  `
    )
    .all(EMBEDDING_BLOB_BYTES, MINILM_BLOB_HEADER_HEX) as TrackEmbeddingBackfillRow[];
}

/** Counts tracks whose stored embedding is missing, legacy-untagged, or not in the MiniLM space. */
export function countTracksNeedingModelEmbedding(): number {
  const row = db
    .prepare(
      `
    SELECT COUNT(*) AS cnt FROM domain_tracks
    WHERE embedding IS NULL
       OR length(embedding) <> ?
       OR hex(substr(embedding, 1, 4)) <> ?
  `
    )
    .get(EMBEDDING_BLOB_BYTES, MINILM_BLOB_HEADER_HEX) as { cnt: number } | undefined;
  return row?.cnt ?? 0;
}

/** Stores a re-computed track embedding only if the track is unchanged since it was read. */
export function setTrackEmbeddingIfUnchanged(row: TrackEmbeddingBackfillRow, blob: Buffer): boolean {
  const res = db
    .prepare(
      `
    UPDATE domain_tracks SET embedding = ?
    WHERE id = ? AND name IS ? AND positive_keywords IS ? AND embedding IS ?
  `
    )
    .run(blob, row.id, row.name, row.positive_keywords, row.embedding);
  return res.changes > 0;
}

/** Listing text and review state of a tender, for counting how many tenders a word would match. */
export interface KeywordStatsTenderRow {
  title: string;
  description: string | null;
  organization: string | null;
  reference_no: string | null;
  domain_tracks: string | null;
  matched_keywords: string | null;
  pipeline_status: string | null;
}

/** Every visible tender's listing text, newest first, for local keyword hit counts (excludes staging/failed rows). */
export function getTendersForKeywordStats(): KeywordStatsTenderRow[] {
  return db
    .prepare(
      `SELECT title, description, organization, reference_no, domain_tracks, matched_keywords, pipeline_status
       FROM tenders_ps AS tenders
       WHERE COALESCE(ingestion_status, 'ready') NOT IN ('staging', 'failed_verification')
       ORDER BY created_at DESC`
    )
    .all() as KeywordStatsTenderRow[];
}

/**
 * The active profile's own keyword groups (R-0: groups are per profile; a group with no profile belongs to the
 * default one). The Keywords screen, the history snapshots and the assistant all read this.
 */
const OWN_GROUP_SQL = 'COALESCE(profile_id, ?) = ?';
export function getAllDomainTracks(): DomainTrack[] {
  const rows = db
    .prepare(`SELECT * FROM domain_tracks WHERE ${OWN_GROUP_SQL} ORDER BY name ASC`)
    .all(getDefaultProfileId(), currentProfileId()) as DomainTrackRow[];
  return rows.map(parseTrackRow);
}

/** A keyword group to save. Rule lists and the on/off switch left out keep their stored values. */
export interface DomainTrackInput {
  id?: string;
  name: string;
  positive_keywords: string[];
  negative_keywords: string[];
  buyer_keywords?: string[];
  required_keywords?: string[];
  always_keep_keywords?: string[];
  use_common_ignore?: number;
  is_active?: number;
}

type ExistingTrackRow = TrackEmbeddingBackfillRow &
  Pick<
    DomainTrackRow,
    'is_active' | 'buyer_keywords' | 'required_keywords' | 'always_keep_keywords' | 'use_common_ignore'
  >;

const EXISTING_TRACK_COLUMNS =
  'id, name, positive_keywords, embedding, is_active, buyer_keywords, required_keywords, always_keep_keywords, use_common_ignore';

/**
 * Creates or updates a keyword group and re-scores the stored tenders. Pass `rescore: false` when
 * several groups change together and the caller re-scores once at the end.
 */
export function saveDomainTrack(track: DomainTrackInput, options: { rescore?: boolean } = {}) {
  const cleanName = normalizeKeywordWhitespace(track.name);
  const posList = normalizeKeywordList(track.positive_keywords);
  const negList = normalizeKeywordList(track.negative_keywords);
  const id = track.id || generateRecordId('track');
  // Only the active profile's own groups count: two profiles may each have a group of the same name (P-4m), and a
  // save never edits another profile's group.
  const ownScope = [getDefaultProfileId(), currentProfileId()];
  const existingById = track.id
    ? (db
        .prepare(`SELECT ${EXISTING_TRACK_COLUMNS} FROM domain_tracks WHERE id = ? AND ${OWN_GROUP_SQL}`)
        .get(track.id, ...ownScope) as ExistingTrackRow | undefined)
    : undefined;
  if (track.id && !existingById && db.prepare('SELECT 1 FROM domain_tracks WHERE id = ?').get(track.id)) {
    throw Object.assign(new Error('That keyword group belongs to another profile.'), { statusCode: 404 });
  }
  const existingByName = db
    .prepare(`SELECT ${EXISTING_TRACK_COLUMNS} FROM domain_tracks WHERE LOWER(name) = LOWER(?) AND ${OWN_GROUP_SQL}`)
    .get(cleanName, ...ownScope) as ExistingTrackRow | undefined;

  if (existingById && existingByName && existingByName.id !== existingById.id) {
    throw Object.assign(new Error(`A domain named "${existingByName.name}" already exists.`), { statusCode: 409 });
  }

  const existing = existingById || existingByName;
  const posJson = JSON.stringify(posList);
  const negJson = JSON.stringify(negList);
  const ruleJson = (words: string[] | undefined, stored: string | null | undefined) =>
    words ? JSON.stringify(normalizeKeywordList(words)) : stored || '[]';
  const buyersJson = ruleJson(track.buyer_keywords, existing?.buyer_keywords);
  const requiredJson = ruleJson(track.required_keywords, existing?.required_keywords);
  const alwaysKeepJson = ruleJson(track.always_keep_keywords, existing?.always_keep_keywords);
  const useCommon = (track.use_common_ignore ?? existing?.use_common_ignore) ? 1 : 0;
  // Saving the words never switches a group on or off; only an explicit `is_active` does.
  const isActive = (track.is_active ?? existing?.is_active ?? 1) ? 1 : 0;
  const preserveEmbedding =
    existing && existing.embedding && existing.name === cleanName && existing.positive_keywords === posJson;

  const trackText = buildTrackEmbeddingText({
    name: cleanName,
    positive_keywords: posList
  });
  const embeddingBuf = preserveEmbedding
    ? existing.embedding!
    : serializeEmbedding(computeFastSemanticEmbedding(trackText));

  const persistedId = existing ? existing.id : id;
  const values = [
    cleanName,
    posJson,
    negJson,
    buyersJson,
    requiredJson,
    alwaysKeepJson,
    useCommon,
    isActive,
    embeddingBuf,
    persistedId
  ];
  if (existing) {
    db.prepare(
      `UPDATE domain_tracks
       SET name = ?, positive_keywords = ?, negative_keywords = ?, buyer_keywords = ?, required_keywords = ?,
           always_keep_keywords = ?, use_common_ignore = ?, is_active = ?, embedding = ?
       WHERE id = ? AND ${OWN_GROUP_SQL}`
    ).run(...values, ...ownScope);
  } else {
    db.prepare(
      `INSERT INTO domain_tracks (name, positive_keywords, negative_keywords, buyer_keywords, required_keywords,
         always_keep_keywords, use_common_ignore, is_active, embedding, id, profile_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(...values, currentProfileId()); // a new group belongs to the active profile (P-2b)
  }

  db.prepare("DELETE FROM app_settings WHERE key = 'domain_tracks_user_cleared'").run();
  // Re-evaluate tenders against tracks when track rules change
  if (options.rescore !== false) reScoreTendersAgainstTracks();
  return persistedId;
}
export function deleteDomainTrack(id: string, options: { rescore?: boolean } = {}) {
  const res = db
    .prepare(`DELETE FROM domain_tracks WHERE id = ? AND ${OWN_GROUP_SQL}`)
    .run(id, getDefaultProfileId(), currentProfileId());
  if (res.changes > 0) {
    const remaining = (db.prepare('SELECT COUNT(*) as c FROM domain_tracks').get() as CountRow).c;
    if (remaining === 0) {
      db.prepare("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('domain_tracks_user_cleared', '1')").run();
    }
  }
  if (options.rescore !== false) reScoreTendersAgainstTracks();
  return true;
}

export function getUnacknowledgedCorrigenda(): (CorrigendumLog & { tender_title: string; portal_name: string })[] {
  return db
    .prepare(
      `
    SELECT c.*, t.title as tender_title, t.portal_name
    FROM corrigendum_logs c
    JOIN tenders_ps t ON c.tender_id = t.id
    WHERE c.is_acknowledged = 0
    ORDER BY c.detected_at DESC
  `
    )
    .all() as ReturnType<typeof getUnacknowledgedCorrigenda>;
}

/** The old "Acknowledge" / "Got it": accepts the alert as proposed (docs/10 "Alerts"). False when it does not exist. */
export function acknowledgeCorrigendum(id: string): boolean {
  try {
    acceptAlert(id);
    return true;
  } catch (errCaught) {
    if (errCaught instanceof AlertDecisionError && errCaught.status === 409) return true;
    if (errCaught instanceof AlertDecisionError && errCaught.status === 404) return false;
    throw errCaught;
  }
}

/** Copies every keyword group of one profile to another, names kept (group names are unique per profile). P-3 "Add profile". */
export function copyDomainTracksToProfile(fromProfileId: string, toProfileId: string): number {
  const defaultId = getDefaultProfileId();
  const rows = (db.prepare('SELECT * FROM domain_tracks ORDER BY name').all() as Record<string, unknown>[]).filter(
    r => ((r.profile_id as string | null) || defaultId) === fromProfileId
  );
  const insert = db.prepare(
    `INSERT INTO domain_tracks (id, name, positive_keywords, negative_keywords, buyer_keywords, required_keywords,
       always_keep_keywords, use_common_ignore, is_active, embedding, profile_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const r of rows) {
    insert.run(
      generateRecordId('track'),
      r.name,
      r.positive_keywords,
      r.negative_keywords,
      r.buyer_keywords ?? '[]',
      r.required_keywords ?? '[]',
      r.always_keep_keywords ?? '[]',
      r.use_common_ignore ?? 0,
      r.is_active ?? 1,
      r.embedding ?? null,
      toProfileId
    );
  }
  return rows.length;
}
