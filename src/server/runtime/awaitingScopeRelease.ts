import {
  completeJob,
  refreshTenderDocFetchStatus,
  getJobSummaryForTender,
  enqueueDocumentJobs,
  getJobsForTender,
  getFailedSppraTendersNeedingPublishedDocDiscovery
} from '../db/repositories/ingestJobsRepo.js';
import { getTenderById, setTenderTracksAndRelease, mergeTenderAttachmentUrls } from '../db/repositories/tendersRepo.js';
import { deleteTenders } from '../db/repositories/tenderLifecycleRepo.js';
import { getMatchTracksForAllProfiles } from '../db/repositories/trackRulesRepo.js';
import { deriveDossierLabel } from '../services/dossierManager.js';
import { extractSppraPublishedDocId, fetchSppraPublishedDocuments } from '../services/sppraClient.js';
import { DocumentExtractionResult } from '../services/documentExtractor.js';
import { isDownloadableCandidateUrl } from '../../shared/documentUtils.js';
import { UPFRONT_MAX_DOCS } from '../services/ingestBudget.js';
import { prepareActiveTracks } from '../domain/trackMatcher.js';
import { matchScopeForProfiles } from '../scrapers/ingest/profileIngest.js';
import { Tender } from '../../shared/types.js';
/**
 * Queries SPPRA's `getallpublisheddocumentdetailbypdid` API when the initial listing
 * `documentId` fails, queueing any newly discovered `dmS_FileID` attachments.
 */
export async function discoverSppraPublishedDocsForTender(tenderId: string): Promise<number> {
  const current = getTenderById(tenderId);
  if (!current || current.portal_id !== 'sppra' || current.pipeline_status === 'Passed') return 0;

  const pdid = extractSppraPublishedDocId(current.direct_url);
  if (!pdid) return 0;

  let publishedUrls: string[];
  try {
    publishedUrls = await fetchSppraPublishedDocuments(pdid, 15000, undefined, undefined, current.publish_date);
  } catch {
    return 0;
  }

  const existingUrls = new Set(getJobsForTender(tenderId).map(j => j.url));
  const newUrls = publishedUrls.filter(u => u && isDownloadableCandidateUrl(u) && !existingUrls.has(u));
  if (newUrls.length === 0) return 0;

  mergeTenderAttachmentUrls(tenderId, newUrls);
  const added = enqueueDocumentJobs(
    tenderId,
    newUrls.slice(0, UPFRONT_MAX_DOCS).map(url => ({
      url,
      label: deriveDossierLabel(url)
    }))
  );
  if (added > 0) {
    refreshTenderDocFetchStatus(tenderId);
  }
  return added;
}

/**
 * Backfills published-document jobs for SPPRA tenders whose initial listing attachment job
 * permanently failed before the `pdid` fallback was added.
 */
export async function recoverFailedSppraDocumentJobs(limit: number = 50): Promise<number> {
  const candidates = getFailedSppraTendersNeedingPublishedDocDiscovery(limit);
  let recovered = 0;
  for (const row of candidates) {
    const added = await discoverSppraPublishedDocsForTender(row.id);
    if (added > 0) recovered++;
  }
  return recovered;
}

/**
 * When a document job for an 'awaiting_scope' tender permanently fails and no active jobs
 * remain, either enqueue any unqueued downloadable attachments (including SPPRA `pdid` published
 * documents) or (if at least one document was already read with no track match) delete and
 * suppress the tender as 'no-track-match'. If no document has ever succeeded (summary.done === 0),
 * keep the tender per DOC-9.
 */
export async function finalizeAwaitingScopeAfterJobFailure(tenderId: string): Promise<void> {
  const current = getTenderById(tenderId);
  if (!current || current.ingestion_status !== 'awaiting_scope') return;

  const summary = getJobSummaryForTender(tenderId);
  if (summary.pending + summary.processing > 0) return;

  const existingUrls = new Set(getJobsForTender(tenderId).map(j => j.url));
  const remainingUrls = (current.attachment_urls || []).filter(
    u => u && isDownloadableCandidateUrl(u) && !existingUrls.has(u)
  );
  if (remainingUrls.length > 0) {
    const added = enqueueDocumentJobs(
      tenderId,
      remainingUrls.slice(0, UPFRONT_MAX_DOCS).map(url => ({
        url,
        label: deriveDossierLabel(url)
      }))
    );
    if (added > 0) {
      refreshTenderDocFetchStatus(tenderId);
      return;
    }
  }

  if (current.portal_id === 'sppra') {
    const spAdded = await discoverSppraPublishedDocsForTender(tenderId);
    if (spAdded > 0) return;
  }

  if (summary.done > 0) {
    deleteTenders([tenderId], 'no-track-match');
  }
}

/**
 * Decides a tender held as 'awaiting_scope' (its listing matched no track) from one document:
 *  - 'released': the document text matches a track; the tender becomes visible ('ready') and the
 *    rest of the result is applied as for any tender;
 *  - 'waiting': no match in this document, but other documents of the tender are still queued;
 *  - 'removed': no match and no documents left; the row is deleted and suppressed so the next
 *    scan does not download it again. A tender the operator engaged with is kept ('released').
 */
export function decideAwaitingScope(
  tender: Tender,
  result: DocumentExtractionResult,
  jobId: string
): 'released' | 'waiting' | 'removed' {
  const activeTracks = prepareActiveTracks(getMatchTracksForAllProfiles());
  const scope = [result.scopeText, result.summaryScope].filter(Boolean).join(' ');
  const listing = {
    title: tender.title,
    organization: tender.organization,
    description: tender.description,
    referenceNo: tender.reference_no || undefined,
    directUrl: tender.direct_url,
    estimatedValue: tender.estimated_value
  };
  if (scope.trim()) {
    // Every profile whose groups match the document's scope gets the tender (P-2b).
    const matches = matchScopeForProfiles(listing, scope, activeTracks);
    if (matches.length > 0) {
      const lead = matches[0];
      setTenderTracksAndRelease(tender.id, lead.matchedTracks, lead.matchedKeywords, lead.matchScore, matches);
      return 'released';
    }
  }
  completeJob(jobId);
  const summary = getJobSummaryForTender(tender.id);
  if (summary.pending + summary.processing > 0) return 'waiting';
  // An engaged tender (opened, bookmarked, noted) is kept and made visible instead (MATCH-6).
  const { keptIds } = deleteTenders([tender.id], 'no-track-match');
  return keptIds.length > 0 ? 'released' : 'removed';
}
