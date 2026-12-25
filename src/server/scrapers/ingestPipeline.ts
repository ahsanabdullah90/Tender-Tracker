import type { CachedDossier, Tender } from '../../shared/types.js';
import { RawScrapedItem } from './portalParsers.js';
import { PortalDefinition, isStatutoryPortalId } from '../domain/portalList.js';
import { findCanonicalMatch, type DuplicateMatchResult } from '../services/deduplicator.js';
import {
  formatClosingDate,
  normalizeExtractedDate,
  resolveCanonicalDeadline,
  type DeadlineSignal
} from '../domain/dateParser.js';
import {
  getTenderById,
  updateTenderFields,
  appendTenderExtractedText,
  isTenderSuppressed,
  upsertScrapedTender,
  UNDATED_MAX_AGE_DAYS
} from '../db/index.js';
import { hasAnyVisionEngineConfigured } from '../services/visionAiClient.js';
import { DETAIL_DISCOVER_LABEL, isDetailPageDiscoveryUrl, JOB_PRIORITY } from '../db/repositories/ingestJobsRepo.js';
import { explainTrackMiss, describeTrackMiss, type ActiveTrackInput } from '../domain/trackMatcher.js';
import { embedTextToBlobAsync, buildTenderEmbeddingText } from '../domain/embeddingService.js';
import { canRunHeavyNetworkTask, type NetworkMonitor } from '../services/networkMonitor.js';
import { countRealDossiers } from '../../shared/documentUtils.js';
import { deriveDossierLabel } from '../services/dossierManager.js';
import { UPFRONT_MAX_DOCS, hasUpfrontTime, noteDeferredDocuments } from '../services/ingestBudget.js';
import type { CrawlerPorts } from './crawlerDeps.js';
import { reportIgnoredError } from '../../shared/errors.js';
import {
  ProcessTenderResult,
  UpfrontExtraction,
  computeTenderId,
  queueTenderDocuments,
  recordNewTenderDates,
  referencesOnlyPriorYears,
  rejectNewTender,
  resolvePublishDate
} from './ingest/ingestShared.js';
import { fetchAndReadDocumentsUpfront, orderDocumentCandidates } from './ingest/ingestDocuments.js';
import { applyRescanToExistingTender } from './ingest/ingestRescan.js';
import { matchListingForProfiles, rescoreProfileMatches } from './ingest/profileIngest.js';
import { buildScrapedTenderPayload, filterOutExcludedListing, holdForDocumentScope } from './ingest/ingestScope.js';
import { checkExclusionForAllProfiles } from '../domain/tenderExclusions.js';
import { getRulesForEveryProfile } from '../db/repositories/profileRulesRepo.js';
import { canBriefFromSource, isNonTenderSource } from '../domain/tenderSourceFilter.js';

/**
 * Whether a listing matched to a stored tender may move its deadline (docs/16 A4): a reference
 * match may, except when the same portal still lists an older publication of the tender with an
 * earlier date, which must not flag the re-published tender for review on every scan; a statutory
 * listing may fill a deadline an agency row lacks.
 */
function trustsMatchedListingDeadline(
  tier: DuplicateMatchResult['tier'],
  existing: Tender,
  item: RawScrapedItem,
  portal: PortalDefinition
): boolean {
  if (tier === 'reference') {
    const olderPublication =
      existing.portal_id === portal.id &&
      Boolean(existing.closing_date && item.closingDate) &&
      new Date(item.closingDate!).getTime() < new Date(existing.closing_date!).getTime();
    return !olderPublication;
  }
  return isStatutoryPortalId(portal.id) && !isStatutoryPortalId(existing.portal_id) && !existing.closing_date;
}

export async function processAndSaveTender(
  rawItem: RawScrapedItem,
  portal: PortalDefinition,
  activeTracks: ActiveTrackInput[],
  options?: { ports?: CrawlerPorts; networkMonitor?: NetworkMonitor }
): Promise<ProcessTenderResult> {
  // Work on a copy: the dates and fields filled in below must not leak back into the caller's list (SCR-17).
  const item: RawScrapedItem = { ...rawItem };
  const candidates = orderDocumentCandidates(item);
  const tenderId = computeTenderId(portal.id, item);

  // 1. The same listing seen again (same portal, reference, title and link): update in place.
  // Checked before anything else so an existing row is never re-staged or deleted (docs/16 A1).
  // Most of a scan is known listings, so the match runs only for a row held for its documents,
  // the one case that uses it (SCR-8).
  const existingById = getTenderById(tenderId);
  if (existingById) {
    const heldMatches =
      existingById.ingestion_status === 'awaiting_scope' ? matchListingForProfiles(item, activeTracks) : [];
    return applyRescanToExistingTender(existingById, item, portal, candidates, {
      trustListingDeadline: true,
      matchedTracks: heldMatches[0]?.matchedTracks,
      matchedKeywords: heldMatches[0]?.matchedKeywords,
      matchScore: heldMatches[0]?.matchScore,
      profileMatches: heldMatches
    });
  }

  // 1b. The operator's exclusions (M&R work, PKR 25M or less) keep a new listing out (MATCH-12).
  // Each profile has its own rules: the shared listing is filtered out only when every profile excludes it (P-4a).
  const exclusion = checkExclusionForAllProfiles(item, [...getRulesForEveryProfile().values()]);
  if (exclusion) return filterOutExcludedListing(tenderId, item, portal, candidates, exclusion);

  // Hybrid Keyword + Semantic Matching across tracks, once per profile (P-2b): the listing is kept when any profile
  // matches, and only the profiles that matched get it. The first match leads the shared columns.
  const profileMatches = matchListingForProfiles(item, activeTracks);
  const lead = profileMatches[0];
  const matchedTracks = lead?.matchedTracks ?? [];
  const matchedKeywords = lead?.matchedKeywords ?? [];
  const matchScore = lead?.matchScore ?? 0;
  const semanticScore = lead?.semanticScore;

  // 2. No track matched from the listing text: check cross-portal canonical match first so
  //    agency listings matching a statutory (ready or awaiting_scope) tender merge instead of
  //    creating duplicate awaiting_scope rows, otherwise hold until its documents are read (F2).
  if (matchedTracks.length === 0) {
    const preHoldMatch = findCanonicalMatch({
      referenceNo: item.referenceNo,
      title: item.title,
      organization: item.organization,
      closingDate: item.closingDate,
      embedding: null,
      portalId: portal.id,
      includeAwaitingScope: true
    });
    if (preHoldMatch.isDuplicate && preHoldMatch.matchedTenderId) {
      const existing = getTenderById(preHoldMatch.matchedTenderId);
      if (existing) {
        return applyRescanToExistingTender(existing, item, portal, candidates, {
          trustListingDeadline: trustsMatchedListingDeadline(preHoldMatch.tier, existing, item, portal)
        });
      }
    }
    return holdForDocumentScope(
      tenderId,
      item,
      portal,
      candidates,
      describeTrackMiss(explainTrackMiss(item, activeTracks))
    );
  }

  // Tagged with its vector space (MiniLM, or fast if the model is not loaded yet) so it is
  // only ever compared against vectors of the same kind.
  const tenderEmbeddingBuf = await embedTextToBlobAsync(buildTenderEmbeddingText(item));

  // 3. The same tender from another source (or re-listed with a new title under the same reference).
  const dedupMatch = findCanonicalMatch({
    referenceNo: item.referenceNo,
    title: item.title,
    organization: item.organization,
    closingDate: item.closingDate,
    embedding: tenderEmbeddingBuf,
    portalId: portal.id
  });

  if (dedupMatch.isDuplicate && dedupMatch.matchedTenderId) {
    const existing = getTenderById(dedupMatch.matchedTenderId);
    if (existing) {
      return applyRescanToExistingTender(existing, item, portal, candidates, {
        trustListingDeadline: trustsMatchedListingDeadline(dedupMatch.tier, existing, item, portal)
      });
    }
  }

  // 4. A new tender.
  const canonicalId = dedupMatch.canonicalId || tenderId;
  let formattedDate = formatClosingDate(item.closingDate || null);

  // Check if tender was manually deleted or auto-expired (suppression list stops re-adding). An
  // auto-expired tender that reappears with a later, future deadline is let back in (F4), and
  // prior 'no-track-match' suppressions are lifted once updated track keywords match this tender.
  try {
    if (isTenderSuppressed(tenderId, canonicalId, item.closingDate, { liftNoTrackMatch: true })) {
      return { isNew: false, hasCorrigendum: false, matched: true };
    }
  } catch (err) {
    reportIgnoredError('Ingest', err);
  }

  // Never carry an unparseable closing date forward: B6 would skip it (NaN) and SQLite's
  // julianday() would return NULL, exempting the tender from every expiry/retention query.
  if (item.closingDate && isNaN(new Date(item.closingDate).getTime())) {
    item.closingDate = normalizeExtractedDate(item.closingDate);
    formattedDate = formatClosingDate(item.closingDate || null);
  }

  // ---- Document ingest (docs/13-ingestion-pipeline-plan.md, Phase 3) ----
  const { publishDate, publishDateSource, inferred: inferredPublishDate } = resolvePublishDate(item, candidates);

  // Upfront (blocking) fetch only when the documents are needed to decide Rule B6: the tender
  // has no deadline yet. Dated tenders insert straight away so scans stay fast and their
  // documents are fetched immediately afterward by the prioritized background worker.
  const needsUpfront = !item.closingDate && candidates.length > 0;
  const networkAllowsHeavy = options?.networkMonitor
    ? options.networkMonitor.canRunHeavyTask()
    : canRunHeavyNetworkTask();
  const runUpfront = needsUpfront && hasUpfrontTime() && networkAllowsHeavy;
  if (runUpfront) {
    // Stage the new tender so Inbox/Pipeline/analytics queries ignore it via NOT_STAGING_SQL
    // until verification passes (P2-4). Only ever done for a row that did not exist (step 1).
    upsertScrapedTender(
      buildScrapedTenderPayload(
        {
          tenderId,
          canonicalId,
          item,
          portal,
          candidates,
          publishDate,
          publishDateSource
        },
        {
          domain_tracks: matchedTracks,
          matched_keywords: matchedKeywords,
          match_score: matchScore,
          profile_matches: profileMatches,
          semantic_score: semanticScore ?? 0,
          embedding: tenderEmbeddingBuf,
          closing_date: item.closingDate || null,
          closing_date_formatted: formattedDate,
          has_corrigendum: item.isCorrigendum ? 1 : 0,
          ingestion_status: 'staging',
          deadline_source: item.closingDate ? 'html_row' : null,
          doc_fetch_status: 'pending'
        }
      )
    );
  }

  const upfront = runUpfront
    ? await fetchAndReadDocumentsUpfront(
        tenderId,
        item,
        candidates.slice(0, UPFRONT_MAX_DOCS),
        portal.id,
        options?.ports
      )
    : {
        dossiers: [] as CachedDossier[],
        extractions: [] as UpfrontExtraction[],
        failedUrls: [] as string[],
        extractFailedUrls: [] as string[],
        visionPendingUrls: [] as string[]
      };
  const fetchedUrls = new Set(upfront.dossiers.map(d => d.originalUrl));
  const toQueue = candidates.filter(
    u => !fetchedUrls.has(u) || upfront.visionPendingUrls.includes(u) || upfront.extractFailedUrls.includes(u)
  );
  if (needsUpfront && !runUpfront) noteDeferredDocuments(candidates.length);

  // Resolve the deadline from the listing and every document read (later wins; corrigenda may
  // move it earlier but are flagged; document time beats a listing's default time).
  const signals: DeadlineSignal[] = upfront.extractions.map(({ result }) => ({
    date: result.closingDateISO,
    source: result.docType === 'corrigendum' ? 'corrigendum_doc' : 'primary_doc',
    confidence: result.confidence,
    canAutoExpire: result.canAutoExpire,
    cancelled: result.isCancellation
  }));
  const listedDate = item.closingDate || null;
  const resolved = resolveCanonicalDeadline(
    item.closingDate ? { date: item.closingDate, source: 'html_row' } : null,
    signals,
    Date.now(),
    item.publishDate
  );
  let needsReview = resolved.needsReview;
  let reviewReason = resolved.reviewReason;
  if (resolved.closingDate && resolved.closingDate !== item.closingDate) {
    item.closingDate = resolved.closingDate;
    const winning = upfront.extractions.find(e => e.result.closingDateISO === resolved.closingDate);
    formattedDate =
      winning?.result.closingDateFormatted && winning.result.closingDateFormatted !== 'Not Available'
        ? winning.result.closingDateFormatted
        : formatClosingDate(resolved.closingDate);
  }

  // Fill missing fields from the documents (corrigenda first, then primary documents).
  const descriptionBeforeDocs = item.description;
  const sortedExtractions = [...upfront.extractions].sort(
    (a, b) => Number(b.result.isCorrigendum) - Number(a.result.isCorrigendum)
  );
  let upfrontBidBrief: import('../../shared/types.js').BidBrief | null = null;
  const extractedTextParts: string[] = [];
  const sourceTender = {
    title: item.title,
    organization: item.organization,
    reference_no: item.referenceNo
  };
  for (const { dossier, result } of sortedExtractions) {
    const sourceLabel = dossier.label || dossier.originalName;
    if (result.referenceNo && !item.referenceNo) item.referenceNo = result.referenceNo;
    if (result.estimatedValue && !item.estimatedValue) item.estimatedValue = result.estimatedValue;
    if (result.summaryScope && (!item.description || item.description === item.title))
      item.description = result.summaryScope;
    if (result.bidBrief && !upfrontBidBrief && canBriefFromSource(result.extractedText, sourceTender, sourceLabel))
      upfrontBidBrief = result.bidBrief;
    if (result.extractedText && !isNonTenderSource(result.extractedText, sourceTender, sourceLabel)) {
      extractedTextParts.push(result.extractedText);
    }
  }

  // Re-score tracks with the documents' scope of work (Phase 2.5).
  const scopeText = upfront.extractions
    .map(e => e.result.scopeText)
    .filter(Boolean)
    .join(' ')
    .slice(0, 3000);
  const finalMatches = rescoreProfileMatches(profileMatches, item, scopeText, activeTracks);
  const finalTracks = finalMatches[0]?.matchedTracks ?? matchedTracks;
  const finalKeywords = finalMatches[0]?.matchedKeywords ?? matchedKeywords;

  const rejectOpts = { staged: runUpfront, hadDossiers: upfront.dossiers.length > 0 };

  // B6: past deadline.
  if (item.closingDate) {
    const closingTime = new Date(item.closingDate).getTime();
    if (!isNaN(closingTime) && closingTime < Date.now()) {
      if (resolved.canAutoExpire) {
        return rejectNewTender(tenderId, canonicalId, item.closingDate, 'auto-expired', rejectOpts);
      }
      // Past its stated time but still on the deadline day: stored as closed, never deleted
      // yet, and not flagged (retention removes it after the grace period). Otherwise past but
      // flagged by a corrigendum or read with too little certainty to delete on: keep it visible
      // and flagged so the operator decides (I3, decision 1).
      if (!needsReview && !resolved.withinDeadlineDay) {
        needsReview = true;
        reviewReason = `uncertain_past_deadline: a document suggests ${formatClosingDate(item.closingDate)}, but it could not be confirmed`;
      }
    }
  }

  // B6b: old, undated notices. An explicit publish date older than the undated age limit
  // rejects. A date only inferred from an upload folder rejects only if a document WAS read and
  // had no text and no date (old uploads are often reused as templates for new notices). When no
  // document could be read at all (download failed, timed out, or no time left) nothing is known,
  // so the tender is kept and the worker decides (docs/16 B8).
  if (!item.closingDate) {
    const explicitAge = item.publishDate ? Date.now() - new Date(item.publishDate).getTime() : NaN;
    const inferredAge = inferredPublishDate
      ? Date.now() - new Date(`${inferredPublishDate}T23:59:59+05:00`).getTime()
      : NaN;
    // A scanned document waiting for the Vision budget is not "without content" (the worker will
    // read it); with no Vision AI configured (Gemini, Claude or OpenAI-compatible) it can never be
    // read, so it counts as unreadable.
    const visionPossible = hasAnyVisionEngineConfigured();
    const documentsReadWithoutContent =
      upfront.extractions.length > 0 &&
      upfront.extractions.every(
        e => e.result.textChars === 0 && !e.result.closingDateISO && !(e.result.needsVision && visionPossible)
      );
    const stale =
      (!isNaN(explicitAge) && explicitAge > UNDATED_MAX_AGE_DAYS * 86400000) ||
      (!isNaN(inferredAge) && inferredAge > UNDATED_MAX_AGE_DAYS * 86400000 && documentsReadWithoutContent);
    // Suppressed so the next scan does not re-download and re-read the same stale notice.
    if (stale) return rejectNewTender(tenderId, canonicalId, null, 'stale', rejectOpts);
  }

  // B6c: Skip undated tenders that only reference previous calendar years (e.g. "Tender 2025")
  if (!item.closingDate && referencesOnlyPriorYears(`${item.title} ${item.directUrl}`)) {
    return rejectNewTender(tenderId, canonicalId, null, 'stale', rejectOpts);
  }

  // Re-embed only when the documents added text (scope of work or a filled-in description).
  const embeddingBuf =
    scopeText || item.description !== descriptionBeforeDocs
      ? (await embedTextToBlobAsync(
          buildTenderEmbeddingText({ ...item, description: `${item.description || ''} ${scopeText}`.trim() })
        )) || tenderEmbeddingBuf
      : tenderEmbeddingBuf;
  const deadlineSource = item.closingDate ? resolved.source || 'html_row' : null;
  const deadlineConfidence = item.closingDate
    ? resolved.confidence || (deadlineSource === 'html_row' ? null : 'medium')
    : null;
  const shouldQueueDetailDiscover =
    isDetailPageDiscoveryUrl(item.directUrl, portal.id) && !toQueue.includes(item.directUrl);
  const docFetchStatus =
    toQueue.length > 0 || shouldQueueDetailDiscover
      ? 'pending'
      : countRealDossiers(upfront.dossiers) > 0
        ? 'complete'
        : upfront.failedUrls.length > 0
          ? 'failed'
          : 'none';

  const wrote = upsertScrapedTender(
    buildScrapedTenderPayload(
      {
        tenderId,
        canonicalId,
        item,
        portal,
        candidates,
        // Unknown publish dates are never defaulted to today (that made old archive items look
        // fresh). A CMS upload-folder month is used as an upper-bound fallback (marked as such, so it
        // is never used for ageing; docs/16 A2); otherwise NULL and ageing falls back to created_at.
        publishDate,
        publishDateSource
      },
      {
        domain_tracks: finalTracks,
        matched_keywords: finalKeywords,
        match_score: matchScore,
        profile_matches: finalMatches,
        semantic_score: semanticScore ?? 0,
        embedding: embeddingBuf,
        closing_date: item.closingDate || null,
        closing_date_formatted: formattedDate,
        cached_dossiers: upfront.dossiers,
        has_corrigendum: item.isCorrigendum || resolved.isExtension ? 1 : 0,
        ingestion_status: 'ready',
        deadline_source: deadlineSource,
        deadline_confidence: deadlineConfidence,
        doc_fetch_status: docFetchStatus,
        needs_review: needsReview ? 1 : 0,
        review_reason: reviewReason
      }
    )
  );

  if (wrote) {
    recordNewTenderDates(tenderId, portal.name, listedDate, upfront.extractions);
    if (upfrontBidBrief) {
      updateTenderFields(tenderId, { bid_brief: upfrontBidBrief });
    }
    const upfrontExtractedText = extractedTextParts.join('\n\n').slice(0, 60000);
    if (upfrontExtractedText) {
      appendTenderExtractedText(tenderId, upfrontExtractedText);
    }
  }

  // Everything not read upfront (dated tenders, remaining attachments, timeouts, scanned files
  // waiting for Vision budget) and dedicated detail pages go to the durable queue for the worker.
  queueTenderDocuments(
    tenderId,
    toQueue.map(url => ({ url, label: deriveDossierLabel(url) })),
    { context: 'documents', refresh: 'always' }
  );
  if (shouldQueueDetailDiscover) {
    queueTenderDocuments(
      tenderId,
      [{ url: item.directUrl, label: DETAIL_DISCOVER_LABEL, priority: JOB_PRIORITY.primary }],
      { context: 'detail discovery', refresh: 'always' }
    );
  }

  return { isNew: true, hasCorrigendum: Boolean(item.isCorrigendum || resolved.isExtension), matched: true };
}
