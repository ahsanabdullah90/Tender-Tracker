import { db, safeJsonParse } from '../connection.js';
import {
  matchTracks,
  applyDocumentScopeToTracks,
  prepareActiveTracks,
  explainTrackMiss,
  describeTrackMiss
} from '../../domain/trackMatcher.js';
import {
  buildTenderEmbeddingText,
  computeFastSemanticEmbedding,
  prepareSemanticVector,
  serializeEmbedding
} from '../../domain/embeddingService.js';
import type { TenderRow } from '../rowTypes.js';
import { getMatchTracks } from './trackRulesRepo.js';
import type { KeywordChangeTender } from '../../../shared/keywordChangeTypes.js';
import { isOperatorEngaged } from '../../domain/tenderRemoval.js';
import { recordFilteredTender, removeFilteredTender } from './filteredTendersRepo.js';
import { returnMatchingFilteredTenders } from './filteredRestoreRepo.js';

/** What one re-score did: the tenders that left the Inbox, the ones that came back, and the ones kept. */
export interface RescoreResult {
  hidden: number;
  returned: number;
  /** Tenders moved from the Inbox to the Filtered out list. */
  leaving: KeywordChangeTender[];
  /** Tenders that came back to the Inbox (held tenders released, filtered listings restored). */
  returning: KeywordChangeTender[];
  /** Tenders that just lost their last group but stay because the operator engaged with them (MATCH-6). */
  keptEngaged: number;
}

type RescoreTenderRow = Pick<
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
  | 'fit_rescued'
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
>;

const toMove = (t: RescoreTenderRow): KeywordChangeTender => ({
  id: t.id,
  title: t.title,
  organization: t.organization ?? null,
  portal_name: t.portal_name ?? null,
  closing_date: t.closing_date ?? null
});

/**
 * Re-evaluates every stored tender against the active tracks. A visible tender that no longer
 * matches is hidden and put on the Filtered out list (engaged tenders stay, MATCH-6); a hidden
 * one that matches is released; and open listings on the Filtered out list that now match by
 * keyword return to the Inbox (MATCH-7). Returns which tenders moved each way.
 */
export function reScoreTendersAgainstTracks(): RescoreResult {
  const tracks = prepareActiveTracks(getMatchTracks());

  const tenders = db
    .prepare(
      `SELECT id, title, description, organization, reference_no, extracted_text, embedding,
              portal_id, pipeline_status, is_bookmarked, viewed, status_notes, restored_at, fit_rescued, ingestion_status,
              domain_tracks, matched_keywords, match_score, semantic_score, canonical_id, portal_name,
              direct_url, publish_date, closing_date, estimated_value, location, attachment_urls
       FROM tenders
       WHERE COALESCE(ingestion_status, 'ready') != 'staging'`
    )
    .all() as RescoreTenderRow[];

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

  const leaving: KeywordChangeTender[] = [];
  const returning: KeywordChangeTender[] = [];
  let keptEngaged = 0;
  const updateTx = db.transaction(() => {
    for (const tender of tenders) {
      const tenderSemanticText = buildTenderEmbeddingText(tender);
      const tenderEmbedBuf = tender.embedding || serializeEmbedding(computeFastSemanticEmbedding(tenderSemanticText));
      const preparedTenderVector = prepareSemanticVector(tenderSemanticText, tenderEmbedBuf);
      const listing = {
        title: tender.title,
        organization: tender.organization,
        description: tender.description || '',
        referenceNo: tender.reference_no || ''
      };

      const baseMatch = matchTracks(listing, tracks, { tenderEmbedding: tenderEmbedBuf, preparedTenderVector });
      const matchedTracks = [...baseMatch.matchedTracks];
      let allMatchedKeywords = Array.from(new Set(baseMatch.matchedKeywords));
      let matchScore = baseMatch.matchScore;

      if (tender.extracted_text && tender.extracted_text.trim()) {
        const rescored = applyDocumentScopeToTracks(
          { matchedTracks, matchedKeywords: allMatchedKeywords },
          listing,
          tender.extracted_text,
          tracks
        );
        if (rescored.changed || rescored.tracks.length > 0) {
          matchedTracks.splice(0, matchedTracks.length, ...rescored.tracks);
          allMatchedKeywords = rescored.keywords;
          if (matchedTracks.length === 0) {
            matchScore = 0;
          } else {
            const exactCount = allMatchedKeywords.filter(k => !k.startsWith('✨ Semantic')).length;
            const scopeScore = exactCount > 0 ? Math.min(100, Math.max(30, exactCount * 20)) : 30;
            if (matchScore < scopeScore) matchScore = scopeScore;
          }
        }
      }

      const visible = (tender.ingestion_status ?? 'ready') === 'ready';
      let nextIngestionStatus = tender.ingestion_status;
      if (tender.ingestion_status === 'awaiting_scope' && matchedTracks.length > 0) {
        nextIngestionStatus = 'ready';
      } else if (visible && matchedTracks.length === 0) {
        // A tender the operator opened, bookmarked, noted or tracked stays visible (MATCH-6), as does
        // one the AI fit check brought back (MATCH-10).
        if (!isOperatorEngaged(tender) && !tender.fit_rescued) nextIngestionStatus = 'awaiting_scope';
        else if (safeJsonParse<string[]>(tender.domain_tracks, []).length > 0) keptEngaged++;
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
        leaving.push(toMove(tender));
        const miss = describeTrackMiss(explainTrackMiss(listing, tracks));
        recordFilteredTender({
          ...tender,
          attachment_urls: safeJsonParse<string[]>(tender.attachment_urls, []),
          reason: 'keywords_changed',
          reason_detail: miss.detail,
          had_wanted_word: miss.hadWantedWord
        });
      } else if (wasHidden && nextIngestionStatus === 'ready') {
        returning.push(toMove(tender));
        removeFilteredTender(tender.id);
      }
    }
    returning.push(...returnMatchingFilteredTenders(tracks));
  });

  updateTx();
  return { hidden: leaving.length, returned: returning.length, leaving, returning, keptEngaged };
}
