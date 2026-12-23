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
import { currentProfileId } from '../profileContext.js';
import { countProfiles } from './profilesRepo.js';
import { isProfileBackfillPending } from './appSettingsRepo.js';
import {
  upsertProfileState,
  dropUntouchedProfileRow,
  hasTouchedOtherHolder,
  dropUntouchedOtherRows
} from './profileStateRepo.js';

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

/**
 * What a re-score needs to know about profiles (P-3). With one profile it is multi: false and the re-score acts exactly
 * as it always did. With two or more, a tender belongs to a profile only through its state row, so a re-score for one
 * profile must not back-fill old tenders before the operator has said yes (PR-8), and must never hide, through the shared
 * ingestion_status, a tender another profile still holds.
 */
interface RescoreContext {
  multi: boolean;
  profileId: string;
  /** The profile has not yet answered the back-fill question: old tenders it does not hold stay out. */
  pending: boolean;
  /** Tenders the profile holds (has a state row for). */
  mine: Set<string>;
  /** Tenders some other profile holds. */
  others: Set<string>;
}

function buildRescoreContext(): RescoreContext {
  const profileId = currentProfileId();
  if (countProfiles() <= 1) {
    return { multi: false, profileId, pending: false, mine: new Set(), others: new Set() };
  }
  const ids = (sql: string) =>
    new Set((db.prepare(sql).all(profileId) as { tender_id: string }[]).map(r => r.tender_id));
  return {
    multi: true,
    profileId,
    pending: isProfileBackfillPending(profileId),
    mine: ids('SELECT tender_id FROM tender_profile_state WHERE profile_id = ?'),
    others: ids('SELECT DISTINCT tender_id FROM tender_profile_state WHERE profile_id != ?')
  };
}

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
  acc: RescoreAccumulator,
  ctx: RescoreContext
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

  // P-2e: a tender this profile holds untouched and no longer matches leaves the profile (its untouched row goes)
  // instead of hiding for everyone; the shared hidden flag is set only when no profile holds the tender.
  let letGoOfRow = false;
  if (ctx.multi) {
    if (!ctx.mine.has(tender.id)) {
      // Not this profile's tender: nothing to update unless it now matches and the profile may take old tenders up.
      if (matchedTracks.length === 0 || ctx.pending) return;
      // It matches and the profile may take it up: the profile gets its own state row first, so the result below lands
      // in that row and the tender is the profile's from now on (P3R-1).
      if (updateStmt) upsertProfileState(tender.id, ctx.profileId, { stage: 'New Opportunity' });
    } else if (matchedTracks.length === 0 && !isOperatorEngaged(tender) && !tender.fit_rescued) {
      if (ctx.others.has(tender.id)) {
        // Another profile still holds it: only this profile lets go of it, the shared row (and the other profile's
        // view) stays as it is. A tender that was already hidden has nothing left to report as leaving.
        if (updateStmt) dropUntouchedProfileRow(tender.id, ctx.profileId);
        if ((tender.ingestion_status ?? 'ready') === 'ready') acc.leaving.push(toMove(tender));
        return;
      }
      letGoOfRow = true;
    }
  }
  const letGo = () => {
    if (letGoOfRow && updateStmt) dropUntouchedProfileRow(tender.id, ctx.profileId);
  };

  // A hidden tender one profile now takes up is released for it: the untouched rows other profiles hold for the hidden
  // tender (migrated rows) do not hold it, so they go; a row another profile has worked on keeps the shared flag as it is.
  let othersHold = ctx.multi && ctx.others.has(tender.id);
  const releasesOthers = othersHold && matchedTracks.length > 0 && tender.ingestion_status === 'awaiting_scope';
  if (releasesOthers) othersHold = hasTouchedOtherHolder(tender.id, ctx.profileId);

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

  // The shared ingestion_status is every profile's: it changes only when no other profile holds the tender, so one
  // profile's re-score never hides a tender from another or brings back one the other's groups still do not match.
  if (othersHold) nextIngestionStatus = tender.ingestion_status;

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
  if (unchanged) {
    letGo();
    return;
  }

  const wasHidden = tender.ingestion_status === 'awaiting_scope';
  if (!updateStmt) {
    if (!wasHidden && nextIngestionStatus === 'awaiting_scope') acc.leaving.push(toMove(tender));
    else if (wasHidden && nextIngestionStatus === 'ready') acc.returning.push(toMove(tender));
    return;
  }

  if (releasesOthers && !othersHold) dropUntouchedOtherRows(tender.id, ctx.profileId);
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
  letGo();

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
  const ctx = buildRescoreContext();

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
      rescoreSingleTender(tender, tracks, updateStmt, acc, ctx);
    }
    if (!ctx.pending) acc.returning.push(...returnMatchingFilteredTenders(tracks));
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
  const ctx = buildRescoreContext();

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
        rescoreSingleTender(tender, tracks, updateStmt, acc, ctx);
      }
    });
    chunkTx(chunkIds);
    if (i + safeBatchSize < ids.length) {
      await new Promise<void>(resolve => setImmediate(resolve));
    }
  }

  const restoreTx = db.transaction(() => {
    if (!ctx.pending) acc.returning.push(...returnMatchingFilteredTenders(tracks, { dryRun }));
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
