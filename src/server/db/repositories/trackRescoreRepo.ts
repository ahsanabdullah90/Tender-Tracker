import { db, safeJsonParse } from '../connection.js';
import {
  matchTracks,
  applyDocumentScopeToTracks,
  prepareActiveTracks,
  explainTrackMiss,
  describeTrackMiss,
  type ActiveTrackInput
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

const RESCORE_SELECT_COLUMNS = `
  id, title, description, organization, reference_no, extracted_text, embedding,
  portal_id, pipeline_status, is_bookmarked, viewed, status_notes, restored_at, fit_rescued, ingestion_status,
  domain_tracks, matched_keywords, match_score, semantic_score, canonical_id, portal_name,
  direct_url, publish_date, closing_date, estimated_value, location, attachment_urls
`;

interface RescoreAccumulator {
  leaving: KeywordChangeTender[];
  returning: KeywordChangeTender[];
  keptEngaged: number;
}

function prepareRescoreUpdateStmt() {
  return db.prepare(`
    UPDATE tenders_ps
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
}

function rescoreSingleTender(
  tender: RescoreTenderRow,
  tracks: ActiveTrackInput[],
  /** Null for a dry run (keyword preview): nothing is written. */
  updateStmt: ReturnType<typeof prepareRescoreUpdateStmt> | null,
  acc: RescoreAccumulator
): void {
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
    else if (safeJsonParse<string[]>(tender.domain_tracks, []).length > 0) acc.keptEngaged++;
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
  if (unchanged) return;

  const wasHidden = tender.ingestion_status === 'awaiting_scope';
  if (!updateStmt) {
    if (!wasHidden && nextIngestionStatus === 'awaiting_scope') acc.leaving.push(toMove(tender));
    else if (wasHidden && nextIngestionStatus === 'ready') acc.returning.push(toMove(tender));
    return;
  }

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

  if (!wasHidden && nextIngestionStatus === 'awaiting_scope') {
    acc.leaving.push(toMove(tender));
    const miss = describeTrackMiss(explainTrackMiss(listing, tracks));
    recordFilteredTender({
      ...tender,
      attachment_urls: safeJsonParse<string[]>(tender.attachment_urls, []),
      reason: 'keywords_changed',
      reason_detail: miss.detail,
      had_wanted_word: miss.hadWantedWord
    });
  } else if (wasHidden && nextIngestionStatus === 'ready') {
    acc.returning.push(toMove(tender));
    removeFilteredTender(tender.id);
  }
}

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
      `SELECT ${RESCORE_SELECT_COLUMNS}
       FROM tenders_ps AS tenders
       WHERE COALESCE(ingestion_status, 'ready') != 'staging'
       ORDER BY (SELECT r.rowid FROM tenders r WHERE r.id = tenders.id) ASC`
    )
    .all() as RescoreTenderRow[];

  const updateStmt = prepareRescoreUpdateStmt();
  const acc: RescoreAccumulator = { leaving: [], returning: [], keptEngaged: 0 };
  const updateTx = db.transaction(() => {
    for (const tender of tenders) {
      rescoreSingleTender(tender, tracks, updateStmt, acc);
    }
    acc.returning.push(...returnMatchingFilteredTenders(tracks));
  });

  updateTx();
  return {
    hidden: acc.leaving.length,
    returned: acc.returning.length,
    leaving: acc.leaving,
    returning: acc.returning,
    keptEngaged: acc.keptEngaged
  };
}

/**
 * Chunked async variant of {@link reScoreTendersAgainstTracks} for startup/background rescoring.
 * Processes non-staging tenders in batches inside transactions and yields to the event loop
 * between chunks so incoming HTTP requests remain responsive.
 */
export async function reScoreTendersAgainstTracksAsync(batchSize: number = 100): Promise<RescoreResult> {
  return runChunkedRescore(prepareActiveTracks(getMatchTracks()), batchSize, false);
}

/**
 * Read-only re-score for the keyword-change preview (DA-2): what a save with these tracks would
 * move, computed in chunks that yield to the event loop, writing nothing.
 */
export function previewRescoreAsync(tracks: ActiveTrackInput[], batchSize: number = 100): Promise<RescoreResult> {
  return runChunkedRescore(tracks, batchSize, true);
}

async function runChunkedRescore(
  tracks: ActiveTrackInput[],
  batchSize: number,
  dryRun: boolean
): Promise<RescoreResult> {
  const safeBatchSize = Math.max(1, Math.floor(batchSize));
  const ids = (
    db
      .prepare("SELECT id FROM tenders WHERE COALESCE(ingestion_status, 'ready') != 'staging' ORDER BY rowid ASC")
      .all() as { id: string }[]
  ).map(r => r.id);

  const updateStmt = dryRun ? null : prepareRescoreUpdateStmt();
  const acc: RescoreAccumulator = { leaving: [], returning: [], keptEngaged: 0 };

  for (let i = 0; i < ids.length; i += safeBatchSize) {
    const chunkIds = ids.slice(i, i + safeBatchSize);
    const placeholders = chunkIds.map(() => '?').join(', ');
    const selectChunkStmt = db.prepare(
      `SELECT ${RESCORE_SELECT_COLUMNS}
       FROM tenders_ps AS tenders
       WHERE id IN (${placeholders}) AND COALESCE(ingestion_status, 'ready') != 'staging'
       ORDER BY (SELECT r.rowid FROM tenders r WHERE r.id = tenders.id) ASC`
    );
    const chunkTx = db.transaction((batchIds: string[]) => {
      const tenders = selectChunkStmt.all(...batchIds) as RescoreTenderRow[];
      for (const tender of tenders) {
        rescoreSingleTender(tender, tracks, updateStmt, acc);
      }
    });
    chunkTx(chunkIds);
    if (i + safeBatchSize < ids.length) {
      await new Promise<void>(resolve => setImmediate(resolve));
    }
  }

  const restoreTx = db.transaction(() => {
    acc.returning.push(...returnMatchingFilteredTenders(tracks, { dryRun }));
  });
  restoreTx();

  return {
    hidden: acc.leaving.length,
    returned: acc.returning.length,
    leaving: acc.leaving,
    returning: acc.returning,
    keptEngaged: acc.keptEngaged
  };
}
