import { db, generateRecordId, safeJsonParse } from '../connection.js';
import { DomainTrack, CorrigendumLog } from '../../../shared/types.js';
import { normalizeKeywordWhitespace } from '../../../shared/keywordUtils.js';
import {
  matchTracks,
  applyDocumentScopeToTracks,
  prepareActiveTracks,
  explainTrackMiss,
  describeTrackMiss
} from '../../domain/trackMatcher.js';
import {
  buildTrackEmbeddingText,
  buildTenderEmbeddingText,
  computeFastSemanticEmbedding,
  prepareSemanticVector,
  serializeEmbedding,
  EMBEDDING_BLOB_BYTES,
  MINILM_BLOB_HEADER_HEX
} from '../../domain/embeddingService.js';
import type { CountRow, DomainTrackRow, TenderRow } from '../rowTypes.js';
import { isOperatorEngaged } from '../../domain/tenderRemoval.js';
import { recordFilteredTender, removeFilteredTender } from './filteredTendersRepo.js';
import { returnMatchingFilteredTenders } from './filteredRestoreRepo.js';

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
  return rows.map(r => {
    const { embedding: _embedding, ...rest } = r;
    return {
      ...rest,
      positive_keywords: safeJsonParse(r.positive_keywords, []),
      negative_keywords: safeJsonParse(r.negative_keywords, [])
    };
  });
}

function normalizeKeywordList(words: string[] | undefined): string[] {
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

export function saveDomainTrack(track: {
  id?: string;
  name: string;
  positive_keywords: string[];
  negative_keywords: string[];
  is_active?: number;
}) {
  const cleanName = normalizeKeywordWhitespace(track.name);
  const posList = normalizeKeywordList(track.positive_keywords);
  const negList = normalizeKeywordList(track.negative_keywords);
  const id = track.id || generateRecordId('track');
  const existingById = track.id
    ? (db.prepare('SELECT id, name, positive_keywords, embedding FROM domain_tracks WHERE id = ?').get(track.id) as
        TrackEmbeddingBackfillRow | undefined)
    : undefined;
  const existingByName = db
    .prepare('SELECT id, name, positive_keywords, embedding FROM domain_tracks WHERE LOWER(name) = LOWER(?)')
    .get(cleanName) as TrackEmbeddingBackfillRow | undefined;

  if (existingById && existingByName && existingByName.id !== existingById.id) {
    throw Object.assign(new Error(`A domain named "${existingByName.name}" already exists.`), { statusCode: 409 });
  }

  const existingForEmbedding = existingById || existingByName;
  const posJson = JSON.stringify(posList);
  const negJson = JSON.stringify(negList);
  const preserveEmbedding =
    existingForEmbedding &&
    existingForEmbedding.embedding &&
    existingForEmbedding.name === cleanName &&
    existingForEmbedding.positive_keywords === posJson;

  const trackText = buildTrackEmbeddingText({
    name: cleanName,
    positive_keywords: posList
  });
  const embeddingBuf = preserveEmbedding
    ? existingForEmbedding.embedding!
    : serializeEmbedding(computeFastSemanticEmbedding(trackText));

  let persistedId = id;
  if (existingById) {
    db.prepare(
      `
      UPDATE domain_tracks
      SET name = ?, positive_keywords = ?, negative_keywords = ?, is_active = ?, embedding = ?
      WHERE id = ?
    `
    ).run(cleanName, posJson, negJson, track.is_active ?? 1, embeddingBuf, id);
  } else if (existingByName) {
    persistedId = existingByName.id;
    db.prepare(
      `
      UPDATE domain_tracks
      SET name = ?, positive_keywords = ?, negative_keywords = ?, is_active = ?, embedding = ?
      WHERE id = ?
    `
    ).run(cleanName, posJson, negJson, track.is_active ?? 1, embeddingBuf, persistedId);
  } else {
    db.prepare(
      `
      INSERT INTO domain_tracks (id, name, positive_keywords, negative_keywords, is_active, embedding)
      VALUES (?, ?, ?, ?, ?, ?)
    `
    ).run(id, cleanName, posJson, negJson, track.is_active ?? 1, embeddingBuf);
  }

  db.prepare("DELETE FROM app_settings WHERE key = 'domain_tracks_user_cleared'").run();
  // Re-evaluate tenders against tracks when track rules change
  reScoreTendersAgainstTracks();
  return persistedId;
}

export function deleteDomainTrack(id: string) {
  const res = db.prepare('DELETE FROM domain_tracks WHERE id = ?').run(id);
  if (res.changes > 0) {
    const remaining = (db.prepare('SELECT COUNT(*) as c FROM domain_tracks').get() as CountRow).c;
    if (remaining === 0) {
      db.prepare("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('domain_tracks_user_cleared', '1')").run();
    }
  }
  reScoreTendersAgainstTracks();
  return true;
}

/**
 * Re-evaluates every stored tender against the active tracks. A visible tender that no longer
 * matches is hidden and put on the Filtered out list (engaged tenders stay, MATCH-6); a hidden
 * one that matches is released; and open listings on the Filtered out list that now match by
 * keyword return to the Inbox (MATCH-7). Returns how many tenders moved each way.
 */
export function reScoreTendersAgainstTracks(): { hidden: number; returned: number } {
  const rawTracks = db
    .prepare('SELECT * FROM domain_tracks WHERE is_active = 1 ORDER BY name ASC')
    .all() as DomainTrackRow[];
  const tracks = prepareActiveTracks(
    rawTracks.map(r => ({
      ...r,
      positive_keywords: safeJsonParse<string[]>(r.positive_keywords, []),
      negative_keywords: safeJsonParse<string[]>(r.negative_keywords, [])
    }))
  );

  const tenders = db
    .prepare(
      `SELECT id, title, description, organization, reference_no, extracted_text, embedding,
              portal_id, pipeline_status, is_bookmarked, viewed, status_notes, restored_at, ingestion_status,
              domain_tracks, matched_keywords, match_score, semantic_score, canonical_id, portal_name,
              direct_url, publish_date, closing_date, estimated_value, location, attachment_urls
       FROM tenders
       WHERE COALESCE(ingestion_status, 'ready') != 'staging'`
    )
    .all() as Array<
    Pick<
      TenderRow,
      | 'id'
      | 'title'
      | 'description'
      | 'organization'
      | 'reference_no'
      | 'extracted_text'
      | 'embedding'
      | 'portal_id'
      | 'pipeline_status'
      | 'is_bookmarked'
      | 'viewed'
      | 'status_notes'
      | 'restored_at'
      | 'ingestion_status'
      | 'domain_tracks'
      | 'matched_keywords'
      | 'match_score'
      | 'semantic_score'
      | 'canonical_id'
      | 'portal_name'
      | 'direct_url'
      | 'publish_date'
      | 'closing_date'
      | 'estimated_value'
      | 'location'
      | 'attachment_urls'
    >
  >;

  const updateStmt = db.prepare(`
    UPDATE tenders
    SET domain_tracks = ?,
        matched_keywords = ?,
        match_score = ?,
        semantic_score = ?,
        embedding = COALESCE(embedding, ?),
        ingestion_status = ?,
        updated_at = CASE
          WHEN COALESCE(ingestion_status, 'ready') != 'awaiting_scope' AND ? = 'awaiting_scope'
            THEN CURRENT_TIMESTAMP
          ELSE updated_at
        END
    WHERE id = ?
  `);

  let hidden = 0;
  let returned = 0;
  const updateTx = db.transaction(() => {
    for (const tender of tenders) {
      const tenderSemanticText = buildTenderEmbeddingText(tender);
      const tenderEmbedBuf = tender.embedding || serializeEmbedding(computeFastSemanticEmbedding(tenderSemanticText));
      const preparedTenderVector = prepareSemanticVector(tenderSemanticText, tenderEmbedBuf);

      const baseMatch = matchTracks(
        {
          title: tender.title,
          organization: tender.organization,
          description: tender.description || '',
          referenceNo: tender.reference_no || ''
        },
        tracks,
        { tenderEmbedding: tenderEmbedBuf, preparedTenderVector }
      );
      const matchedTracks = [...baseMatch.matchedTracks];
      let allMatchedKeywords = Array.from(new Set(baseMatch.matchedKeywords));
      let matchScore = baseMatch.matchScore;

      if (tender.extracted_text && tender.extracted_text.trim()) {
        const rescored = applyDocumentScopeToTracks(
          { matchedTracks, matchedKeywords: allMatchedKeywords },
          {
            title: tender.title,
            organization: tender.organization,
            description: tender.description,
            referenceNo: tender.reference_no ?? undefined
          },
          tender.extracted_text,
          tracks
        );
        if (rescored.changed || rescored.tracks.length > 0) {
          matchedTracks.splice(0, matchedTracks.length, ...rescored.tracks);
          allMatchedKeywords = rescored.keywords;
          if (matchedTracks.length === 0) {
            matchScore = 0;
          } else {
            const exactCount = allMatchedKeywords.filter(k => !k.startsWith('âœ¨ Semantic')).length;
            const scopeScore = exactCount > 0 ? Math.min(100, Math.max(30, exactCount * 20)) : 30;
            if (matchScore < scopeScore) matchScore = scopeScore;
          }
        }
      }

      let nextIngestionStatus = tender.ingestion_status;
      if (tender.ingestion_status === 'awaiting_scope' && matchedTracks.length > 0) {
        nextIngestionStatus = 'ready';
      } else if (
        (tender.ingestion_status ?? 'ready') === 'ready' &&
        matchedTracks.length === 0 &&
        // A tender the operator opened, bookmarked, noted or tracked stays visible (MATCH-6).
        !isOperatorEngaged(tender)
      ) {
        nextIngestionStatus = 'awaiting_scope';
      }

      const nextTracksJson = JSON.stringify(matchedTracks);
      const nextKeywordsJson = JSON.stringify(allMatchedKeywords);
      const nextSemanticScore = baseMatch.semanticScore ?? 0;

      const unchanged =
        tender.embedding !== null &&
        tender.domain_tracks === nextTracksJson &&
        tender.matched_keywords === nextKeywordsJson &&
        (tender.match_score ?? 0) === matchScore &&
        (tender.semantic_score ?? 0) === nextSemanticScore &&
        tender.ingestion_status === nextIngestionStatus;
      if (unchanged) continue;

      updateStmt.run(
        nextTracksJson,
        nextKeywordsJson,
        matchScore,
        nextSemanticScore,
        tenderEmbedBuf,
        nextIngestionStatus,
        nextIngestionStatus,
        tender.id
      );

      const wasHidden = tender.ingestion_status === 'awaiting_scope';
      if (!wasHidden && nextIngestionStatus === 'awaiting_scope') {
        hidden++;
        const miss = describeTrackMiss(
          explainTrackMiss(
            {
              title: tender.title,
              organization: tender.organization,
              description: tender.description || '',
              referenceNo: tender.reference_no || ''
            },
            tracks
          )
        );
        recordFilteredTender({
          ...tender,
          attachment_urls: safeJsonParse<string[]>(tender.attachment_urls, []),
          reason: 'keywords_changed',
          reason_detail: miss.detail,
          had_wanted_word: miss.hadWantedWord
        });
      } else if (wasHidden && nextIngestionStatus === 'ready') {
        returned++;
        removeFilteredTender(tender.id);
      }
    }
    returned += returnMatchingFilteredTenders(tracks).length;
  });

  updateTx();
  return { hidden, returned };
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
