import { CachedDossier } from '../../../shared/types.js';
import type { FilteredReason } from '../../../shared/filteredTypes.js';
import { RawScrapedItem } from '../portalParsers.js';
import { PortalDefinition } from '../../domain/portalList.js';
import { isGenericListing } from '../../domain/trackMatcher.js';
import type { TenderExclusion } from '../../domain/tenderExclusions.js';
import { formatClosingDate, normalizeExtractedDate, inferPublishDateFromUrl } from '../../domain/dateParser.js';
import {
  isTenderSuppressed,
  isSuppressedForNoTrackMatchOnly,
  upsertScrapedTender,
  recordFilteredTender,
  touchFilteredTender,
  UNDATED_MAX_AGE_DAYS
} from '../../db/index.js';
import { enqueueDocumentJobs, refreshTenderDocFetchStatus } from '../../db/repositories/ingestJobsRepo.js';
import { deriveDossierLabel } from '../../services/dossierManager.js';
import { UPFRONT_MAX_DOCS } from '../../services/ingestBudget.js';
import { asErrorLike, reportIgnoredError } from '../../../shared/errors.js';
import { NOT_MATCHED, ProcessTenderResult, referencesOnlyPriorYears } from './ingestShared.js';

/**
 * An unmatched, undated listing whose only date is an upload-folder guess is held for its documents
 * up to twice the usual undated age: the folder date is an upper bound on when it was published, and
 * nothing has been read yet. A matched listing is dropped at 1x only once its documents were read and
 * gave nothing (`ingestPipeline.ts`). Both rules are in docs/05 (SCR-17).
 */
export const UPLOAD_FOLDER_HOLD_MAX_AGE_DAYS = 2 * UNDATED_MAX_AGE_DAYS;

/** Building the persisted tender payload and holding unmatched listings for document-scope review (docs/15 F2). */

export function buildScrapedTenderPayload(
  base: {
    tenderId: string;
    canonicalId?: string;
    item: RawScrapedItem;
    portal: PortalDefinition;
    candidates: string[];
    publishDate: string | null;
    publishDateSource: 'listing' | 'upload_folder' | null;
  },
  overrides: {
    domain_tracks?: string[];
    matched_keywords?: string[];
    match_score?: number;
    semantic_score?: number | null;
    embedding?: Buffer | null;
    closing_date?: string | null;
    closing_date_formatted: string;
    cached_dossiers?: CachedDossier[];
    has_corrigendum: number;
    ingestion_status: 'awaiting_scope' | 'staging' | 'ready';
    deadline_source: string | null;
    deadline_confidence?: string | null;
    doc_fetch_status: 'none' | 'pending' | 'partial' | 'complete' | 'failed';
    needs_review?: number;
    review_reason?: string | null;
  }
): Parameters<typeof upsertScrapedTender>[0] {
  const { tenderId, canonicalId, item, portal, candidates, publishDate, publishDateSource } = base;
  return {
    id: tenderId,
    canonical_id: canonicalId ?? tenderId,
    reference_no: item.referenceNo || null,
    title: item.title,
    organization: item.organization,
    portal_id: portal.id,
    portal_name: portal.name,
    direct_url: item.directUrl,
    domain_tracks: overrides.domain_tracks ?? [],
    matched_keywords: overrides.matched_keywords ?? [],
    match_score: overrides.match_score ?? 0,
    semantic_score: overrides.semantic_score ?? 0,
    embedding: overrides.embedding ?? null,
    publish_date: publishDate,
    publish_date_source: publishDateSource,
    closing_date: overrides.closing_date ?? null,
    closing_date_formatted: overrides.closing_date_formatted,
    estimated_value: item.estimatedValue || null,
    location: item.location || 'Pakistan',
    description: item.description ?? '',
    cached_dossiers: overrides.cached_dossiers ?? [],
    attachment_urls: candidates,
    has_corrigendum: overrides.has_corrigendum,
    ingestion_status: overrides.ingestion_status,
    deadline_source: overrides.deadline_source,
    deadline_confidence: overrides.deadline_confidence ?? null,
    doc_fetch_status: overrides.doc_fetch_status,
    needs_review: overrides.needs_review ?? 0,
    review_reason: overrides.review_reason ?? null
  };
}

/** Why the listing matched no track, as shown on the Filtered out list. */
export interface ListingMiss {
  reason: 'no_keyword' | 'ignore_word';
  detail: string | null;
  hadWantedWord: boolean;
}

const NO_KEYWORD_MISS: ListingMiss = { reason: 'no_keyword', detail: null, hadWantedWord: false };

/** Puts a listing that matched no track on the Filtered out list (docs/13 MATCH-7). */
function recordFilteredListing(
  tenderId: string,
  item: RawScrapedItem,
  portal: PortalDefinition,
  candidates: string[],
  closingDate: string | null,
  miss: Omit<ListingMiss, 'reason'> & { reason: FilteredReason },
  detail: string | null = miss.detail
): void {
  try {
    recordFilteredTender({
      id: tenderId,
      reference_no: item.referenceNo || null,
      title: item.title,
      organization: item.organization,
      portal_id: portal.id,
      portal_name: portal.name,
      direct_url: item.directUrl,
      description: item.description && item.description !== item.title ? item.description : null,
      publish_date: item.publishDate || null,
      closing_date: closingDate,
      estimated_value: item.estimatedValue || null,
      location: item.location || null,
      attachment_urls: candidates,
      reason: miss.reason,
      reason_detail: detail,
      had_wanted_word: miss.hadWantedWord
    });
  } catch (err) {
    reportIgnoredError('FilteredOut', err);
  }
}

/**
 * A new listing under the operator's exclusions (M&R work, or PKR 25M or less; MATCH-12) goes on
 * the Filtered out list with that reason, without a download. Closed listings are skipped.
 */
export function filterOutExcludedListing(
  tenderId: string,
  item: RawScrapedItem,
  portal: PortalDefinition,
  candidates: string[],
  exclusion: TenderExclusion
): ProcessTenderResult {
  const normalizedClosing = item.closingDate ? normalizeExtractedDate(item.closingDate) : null;
  const closingMs = normalizedClosing ? new Date(normalizedClosing).getTime() : NaN;
  if (!isNaN(closingMs) && closingMs < Date.now()) return NOT_MATCHED;
  recordFilteredListing(tenderId, item, portal, candidates, normalizedClosing, {
    reason: exclusion.reason,
    detail: exclusion.detail,
    hadWantedWord: false
  });
  return NOT_MATCHED;
}

/**
 * A listing that matched no track goes on the Filtered out list (MATCH-7). If it has documents and
 * a generic title (`isGenericListing`) it is also held as 'awaiting_scope' (hidden from every view) with its first documents queued; the
 * worker releases it if the document text matches a track and removes it otherwise (docs/15 F2).
 * Listings that are plainly over or old are skipped without a record or a download.
 */
export function holdForDocumentScope(
  tenderId: string,
  item: RawScrapedItem,
  portal: PortalDefinition,
  candidates: string[],
  miss: ListingMiss = NO_KEYWORD_MISS
): ProcessTenderResult {
  const normalizedClosing = item.closingDate ? normalizeExtractedDate(item.closingDate) : null;
  const closingMs = normalizedClosing ? new Date(normalizedClosing).getTime() : NaN;
  if (!isNaN(closingMs) && closingMs < Date.now()) return NOT_MATCHED;
  if (!normalizedClosing) {
    if (referencesOnlyPriorYears(`${item.title} ${item.directUrl}`)) return NOT_MATCHED;
    const publishMs = item.publishDate ? new Date(item.publishDate).getTime() : NaN;
    if (!isNaN(publishMs) && Date.now() - publishMs > UNDATED_MAX_AGE_DAYS * 86400000) return NOT_MATCHED;
    const inferred =
      inferPublishDateFromUrl(item.directUrl) || candidates.map(inferPublishDateFromUrl).find(Boolean) || null;
    if (
      inferred &&
      Date.now() - new Date(`${inferred}T23:59:59+05:00`).getTime() > UPLOAD_FOLDER_HOLD_MAX_AGE_DAYS * 86400000
    )
      return NOT_MATCHED;
  }
  try {
    if (isTenderSuppressed(tenderId, tenderId, normalizedClosing)) {
      // Already judged from its documents (or removed before the list existed): keep it listed.
      // A tender the operator deleted, or one that expired, is not a keyword decision and stays off.
      if (!touchFilteredTender(tenderId) && isSuppressedForNoTrackMatchOnly(tenderId, tenderId)) {
        recordFilteredListing(tenderId, item, portal, candidates, normalizedClosing, {
          ...miss,
          reason: miss.hadWantedWord ? miss.reason : 'documents_no_match'
        });
      }
      return NOT_MATCHED;
    }
  } catch (err) {
    reportIgnoredError('Ingest', err);
  }
  // Documents can only add a track to a generic listing (`rescoreTracksWithDocumentScope`), so a
  // specific title that matched nothing can never be released: list it, but download nothing (SCR-1).
  if (candidates.length === 0 || !isGenericListing(item)) {
    recordFilteredListing(tenderId, item, portal, candidates, normalizedClosing, miss);
    return NOT_MATCHED;
  }

  const inferredPublish = item.publishDate
    ? null
    : inferPublishDateFromUrl(item.directUrl) || candidates.map(inferPublishDateFromUrl).find(Boolean) || null;
  try {
    upsertScrapedTender(
      buildScrapedTenderPayload(
        {
          tenderId,
          item,
          portal,
          candidates,
          publishDate: item.publishDate || inferredPublish || null,
          publishDateSource: item.publishDate ? 'listing' : inferredPublish ? 'upload_folder' : null
        },
        {
          closing_date: normalizedClosing,
          closing_date_formatted: formatClosingDate(normalizedClosing),
          has_corrigendum: item.isCorrigendum ? 1 : 0,
          ingestion_status: 'awaiting_scope',
          deadline_source: normalizedClosing ? 'html_row' : null,
          doc_fetch_status: 'pending'
        }
      )
    );
  } catch (err) {
    // Like the other writes here: a failed hold still lists the tender, it just downloads nothing (SCR-17).
    reportIgnoredError('Ingest', err);
    recordFilteredListing(tenderId, item, portal, candidates, normalizedClosing, miss);
    return NOT_MATCHED;
  }
  recordFilteredListing(
    tenderId,
    item,
    portal,
    candidates,
    normalizedClosing,
    miss,
    miss.detail || 'Its documents are being checked for your keywords.'
  );
  try {
    enqueueDocumentJobs(
      tenderId,
      candidates.slice(0, UPFRONT_MAX_DOCS).map(url => ({ url, label: deriveDossierLabel(url) }))
    );
    refreshTenderDocFetchStatus(tenderId);
  } catch (errCaught) {
    const err = asErrorLike(errCaught);
    console.warn(`[CrawlIngest] Could not queue scope documents for ${tenderId}:`, err.message);
  }
  return { isNew: false, hasCorrigendum: false, matched: false, awaitingScope: true };
}
