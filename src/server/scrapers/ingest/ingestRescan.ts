import { getPktDateKey } from '../../../shared/pktDate.js';
import { Tender } from '../../../shared/types.js';
import { RawScrapedItem } from '../portalParsers.js';
import { PortalDefinition, isStatutoryPortalId } from '../../domain/portalList.js';
import { formatClosingDate, normalizeExtractedDate } from '../../domain/dateParser.js';
import { isGenericListing } from '../../domain/trackMatcher.js';
import {
  setTenderDeadline,
  proposeLaterDeadline,
  recordScopeCorrigendum,
  setTenderProvenance,
  appendSecondarySource,
  mergeTenderAttachmentUrls,
  setTenderTracksAndRelease,
  touchFilteredTender,
  updateTenderFields
} from '../../db/index.js';
import {
  enqueueDocumentJobs,
  requeueDetailDiscovery,
  wasDetailJobCheckedRecently,
  refreshTenderDocFetchStatus,
  DETAIL_DISCOVER_LABEL,
  isDetailPageDiscoveryUrl,
  JOB_PRIORITY
} from '../../db/repositories/ingestJobsRepo.js';
import { deriveDossierLabel } from '../../services/dossierManager.js';
import { UPFRONT_MAX_DOCS } from '../../services/ingestBudget.js';
import { asErrorLike } from '../../../shared/errors.js';
import { ProcessTenderResult } from './ingestShared.js';

/** Applying a re-scan of an already-known tender: deadline moves, corrigenda and secondary sources. */

/**
 * Applies a deadline seen on a re-scan of a tender already stored (docs/16 A4, A5, docs/15 F4).
 * One rule for every re-scan path:
 *  - no stored deadline → the listing date is stored;
 *  - same PKT calendar day → no change (listing times are defaults);
 *  - later day → the stored deadline is kept and the new one waits in Alerts until accepted
 *    (once: the same date seen again, or a date already rejected, adds nothing);
 *  - earlier day → the stored deadline is kept and the tender is flagged for review.
 * Returns true when a new later-deadline alert was written.
 */
export function applyRescannedDeadline(existing: Tender, scannedRaw: string | null | undefined): boolean {
  const scanned = normalizeExtractedDate(scannedRaw ?? null);
  if (!scanned) return false;
  const scannedFormatted = formatClosingDate(scanned);
  if (!existing.closing_date || isNaN(new Date(existing.closing_date).getTime())) {
    setTenderDeadline(existing.id, scanned, scannedFormatted, 'html_row', null);
    return false;
  }
  const scannedMs = new Date(scanned).getTime();
  const existingMs = new Date(existing.closing_date).getTime();
  if (getPktDateKey(scannedMs) === getPktDateKey(existingMs)) return false;

  const previousFormatted = existing.closing_date_formatted || formatClosingDate(existing.closing_date);
  if (scannedMs > existingMs) {
    return proposeLaterDeadline(existing.id, scanned, scannedFormatted, previousFormatted);
  }
  if (!existing.needs_review) {
    setTenderProvenance(existing.id, {
      needs_review: 1,
      review_reason: `deadline_moved_earlier: ${previousFormatted} → ${scannedFormatted}`
    });
  }
  return false;
}

/**
 * A statutory board (PPRA etc.) re-listing a tender first stored from an agency or aggregator site
 * fills the fields that row lacks (never overwriting a value it already has).
 */
function upgradeFromStatutoryListing(existing: Tender, item: RawScrapedItem): void {
  const patch: Parameters<typeof updateTenderFields>[1] = {};
  if (!existing.reference_no && item.referenceNo) patch.reference_no = item.referenceNo;
  if (!existing.estimated_value && item.estimatedValue) patch.estimated_value = item.estimatedValue;
  if (item.location && (!existing.location || existing.location === 'Pakistan')) patch.location = item.location;
  if (
    item.description &&
    item.description !== item.title &&
    (!existing.description ||
      existing.description === existing.title ||
      item.description.length > existing.description.length + 40)
  ) {
    patch.description = item.description;
  }
  if (Object.keys(patch).length > 0) updateTenderFields(existing.id, patch);
}

/**
 * A re-scan of a tender that is already stored: whatever its pipeline stage, the row is never
 * re-staged, re-downloaded upfront or deleted here (docs/16 A1). Only these change:
 *  - another portal is recorded under "Also listed on" (never the tender's own portal, B1);
 *  - new document links are queued for the background worker (already-queued links are ignored);
 *  - the deadline, through applyRescannedDeadline, when the listing is known to describe this
 *    tender (same source, or a reference-number match). A similarity match from another portal
 *    only records its date on the secondary source (A4).
 */
export function applyRescanToExistingTender(
  existing: Tender,
  item: RawScrapedItem,
  portal: PortalDefinition,
  candidates: string[],
  opts: { trustListingDeadline: boolean; matchedTracks?: string[]; matchedKeywords?: string[]; matchScore?: number }
): ProcessTenderResult {
  // A tender held for its documents (F2) that now matches a track from its listing is released,
  // then continues through secondary-source, document-queue, and deadline checks.
  let releasedFromScope = false;
  if (existing.ingestion_status === 'awaiting_scope') {
    if (opts.matchedTracks && opts.matchedTracks.length) {
      setTenderTracksAndRelease(existing.id, opts.matchedTracks, opts.matchedKeywords || [], opts.matchScore || 0);
      releasedFromScope = true;
    } else {
      touchFilteredTender(existing.id);
      if (existing.portal_name !== portal.name) {
        appendSecondarySource(existing.id, {
          portalName: portal.name,
          directUrl: item.directUrl,
          discoveredAt: new Date().toISOString(),
          closingDate: item.closingDate || null
        });
      }
      let queuedNewScopeDocs = false;
      // Only a generic listing can gain a track from its documents, so only it gets more downloads (SCR-1).
      if (candidates.length > 0 && isGenericListing(existing)) {
        const cachedUrls = new Set(
          (Array.isArray(existing.cached_dossiers) ? existing.cached_dossiers : [])
            .map(d => d.originalUrl)
            .filter(Boolean)
        );
        mergeTenderAttachmentUrls(existing.id, candidates);
        const uncachedCandidates = candidates.filter(url => !cachedUrls.has(url)).slice(0, UPFRONT_MAX_DOCS);
        if (uncachedCandidates.length > 0) {
          try {
            const added = enqueueDocumentJobs(
              existing.id,
              uncachedCandidates.map(url => ({ url, label: deriveDossierLabel(url) }))
            );
            if (added > 0) {
              queuedNewScopeDocs = true;
              refreshTenderDocFetchStatus(existing.id);
            }
          } catch (errCaught) {
            const err = asErrorLike(errCaught);
            console.warn(`[CrawlIngest] Could not queue scope documents for ${existing.id}:`, err.message);
          }
        }
      }
      return { isNew: false, hasCorrigendum: false, matched: false, awaitingScope: queuedNewScopeDocs };
    }
  }

  if (existing.portal_name !== portal.name) {
    appendSecondarySource(existing.id, {
      portalName: portal.name,
      directUrl: item.directUrl,
      discoveredAt: new Date().toISOString(),
      closingDate: item.closingDate || null
    });
  }

  if (isStatutoryPortalId(portal.id) && !isStatutoryPortalId(existing.portal_id)) {
    upgradeFromStatutoryListing(existing, item);
  }

  if (existing.pipeline_status !== 'Passed') {
    const cachedUrls = new Set(
      (Array.isArray(existing.cached_dossiers) ? existing.cached_dossiers : []).map(d => d.originalUrl).filter(Boolean)
    );
    if (candidates.length > 0) {
      mergeTenderAttachmentUrls(existing.id, candidates);
      const uncachedCandidates = candidates.filter(url => !cachedUrls.has(url));
      if (uncachedCandidates.length > 0) {
        try {
          const added = enqueueDocumentJobs(
            existing.id,
            uncachedCandidates.map(url => ({ url, label: deriveDossierLabel(url) }))
          );
          if (added > 0) refreshTenderDocFetchStatus(existing.id);
        } catch (errCaught) {
          const err = asErrorLike(errCaught);
          console.warn(`[CrawlIngest] Could not queue re-scan documents for ${existing.id}:`, err.message);
        }
      }
    } else if (cachedUrls.size === 0 && isDetailPageDiscoveryUrl(item.directUrl, portal.id)) {
      try {
        const added = enqueueDocumentJobs(existing.id, [
          { url: item.directUrl, label: DETAIL_DISCOVER_LABEL, priority: JOB_PRIORITY.primary }
        ]);
        if (added > 0) refreshTenderDocFetchStatus(existing.id);
      } catch (errCaught) {
        const err = asErrorLike(errCaught);
        console.warn(`[CrawlIngest] Could not queue detail discovery for ${existing.id}:`, err.message);
      }
    }
  }

  let corrigendumDetected = opts.trustListingDeadline ? applyRescannedDeadline(existing, item.closingDate) : false;
  if (item.isCorrigendum && !existing.has_corrigendum) {
    recordScopeCorrigendum(existing.id, item.title || 'Corrigendum / Addendum detected');
    corrigendumDetected = true;
  }

  if (existing.pipeline_status !== 'Passed' && isDetailPageDiscoveryUrl(item.directUrl, portal.id)) {
    const isTrackedOrWatched = existing.pipeline_status !== 'New Opportunity' || Boolean(existing.is_bookmarked);
    const shouldRefreshDetail =
      corrigendumDetected ||
      ((isTrackedOrWatched || Boolean(item.isCorrigendum)) &&
        !wasDetailJobCheckedRecently(existing.id, item.directUrl, 24));
    if (shouldRefreshDetail) {
      try {
        const queued = requeueDetailDiscovery(
          existing.id,
          item.directUrl,
          corrigendumDetected || item.isCorrigendum ? JOB_PRIORITY.corrigendum : JOB_PRIORITY.primary
        );
        if (queued > 0) refreshTenderDocFetchStatus(existing.id);
      } catch (errCaught) {
        const err = asErrorLike(errCaught);
        console.warn(`[CrawlIngest] Could not queue detail refresh for ${existing.id}:`, err.message);
      }
    }
  }
  return { isNew: releasedFromScope, hasCorrigendum: corrigendumDetected, matched: true };
}
