import { db, generateRecordId } from '../connection.js';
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
export { reScoreTendersAgainstTracks, type RescoreResult } from './trackRescoreRepo.js';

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
       FROM tenders
       WHERE COALESCE(ingestion_status, 'ready') NOT IN ('staging', 'failed_verification')
       ORDER BY created_at DESC`
    )
    .all() as KeywordStatsTenderRow[];
}

export function getAllDomainTracks(): DomainTrack[] {
  const rows = db.prepare('SELECT * FROM domain_tracks ORDER BY name ASC').all() as DomainTrackRow[];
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
  const existingById = track.id
    ? (db.prepare(`SELECT ${EXISTING_TRACK_COLUMNS} FROM domain_tracks WHERE id = ?`).get(track.id) as
        ExistingTrackRow | undefined)
    : undefined;
  const existingByName = db
    .prepare(`SELECT ${EXISTING_TRACK_COLUMNS} FROM domain_tracks WHERE LOWER(name) = LOWER(?)`)
    .get(cleanName) as ExistingTrackRow | undefined;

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
       WHERE id = ?`
    ).run(...values);
  } else {
    db.prepare(
      `INSERT INTO domain_tracks (name, positive_keywords, negative_keywords, buyer_keywords, required_keywords,
         always_keep_keywords, use_common_ignore, is_active, embedding, id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(...values);
  }

  db.prepare("DELETE FROM app_settings WHERE key = 'domain_tracks_user_cleared'").run();
  // Re-evaluate tenders against tracks when track rules change
  if (options.rescore !== false) reScoreTendersAgainstTracks();
  return persistedId;
}
export function deleteDomainTrack(id: string, options: { rescore?: boolean } = {}) {
  const res = db.prepare('DELETE FROM domain_tracks WHERE id = ?').run(id);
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
    JOIN tenders t ON c.tender_id = t.id
    WHERE c.is_acknowledged = 0
    ORDER BY c.detected_at DESC
  `
    )
    .all() as ReturnType<typeof getUnacknowledgedCorrigenda>;
}

export function acknowledgeCorrigendum(id: string) {
  const log = db.prepare('SELECT tender_id FROM corrigendum_logs WHERE id = ?').get(id) as
    { tender_id: string } | undefined;
  if (!log) return false;

  const updateTx = db.transaction(() => {
    db.prepare('UPDATE corrigendum_logs SET is_acknowledged = 1 WHERE id = ?').run(id);

    // If no other unacknowledged corrigenda remain for this tender, clear tender flag
    const remaining = (
      db
        .prepare('SELECT COUNT(*) as c FROM corrigendum_logs WHERE tender_id = ? AND is_acknowledged = 0')
        .get(log.tender_id) as CountRow
    ).c;
    if (remaining === 0) {
      db.prepare('UPDATE tenders SET has_corrigendum = 0 WHERE id = ?').run(log.tender_id);
    }
  });

  updateTx();
  return true;
}
