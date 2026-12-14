import {
  getTenderById,
  updateTenderFields,
  setTenderProvenance,
  updateTenderTracks,
  recordDeadlineExtension,
  appendTenderExtractedText,
  getTenderExtractedText,
  mergeDuplicateTenders
} from '../db/repositories/tendersRepo.js';
import { isRejectedDeadline } from '../db/repositories/alertsRepo.js';
import { findCanonicalMatch } from './deduplicator.js';
import { proposeCorrigendumChanges } from './corrigendumAlerts.js';
import { deleteTenders } from '../db/repositories/tenderLifecycleRepo.js';
import { getMatchTracks } from '../db/repositories/trackRulesRepo.js';
import { DocumentExtractionResult } from './documentExtractor.js';
import {
  resolveCanonicalDeadline,
  formatClosingDate,
  DeadlineSourceKind,
  DeadlineConfidence
} from '../domain/dateParser.js';
import { applyDocumentScopeToTracks } from '../domain/trackMatcher.js';
import { canBriefFromSource, isNonTenderSource } from '../domain/tenderSourceFilter.js';
import { Tender } from '../../shared/types.js';

/**
 * The one place a document reading is applied to a stored tender (docs/16 B3). Used by the
 * background worker, the "Fetch documents" action and the "Analyze"/"Refresh" actions, so all
 * of them follow the same rules:
 *  - later deadline wins; a corrigendum's new deadline, bid opening, pre-bid meeting, bid security
 *    and other changes wait in Alerts until accepted (an earlier one also flags the tender);
 *  - only a trustworthy document date auto-expires a tender, never on the deadline day itself,
 *    and never a bookmarked, flagged or triaged tender;
 *  - deadline provenance (source, confidence) is updated with every deadline change;
 *  - reference and value are only filled in when empty.
 */

export interface ApplyDocumentOptions {
  /**
   * Where the result came from. Defaults to the document type (corrigendum_doc / primary_doc).
   * 'html_detail' is used for a summary of a detail page's text (Analyze without documents).
   */
  source?: DeadlineSourceKind;
  /** Replace the description even when one exists (an explicit operator "Analyze"). */
  replaceDescription?: boolean;
  /** Allow auto-expiry (deletion) on this result. Default true; detail-page text never expires. */
  allowAutoExpire?: boolean;
  /** File label or name, used to spot non-tender attachments before saving text or briefs. */
  label?: string;
}

export function applyDocumentResultToTender(
  tender: Tender,
  result: DocumentExtractionResult,
  options: ApplyDocumentOptions = {}
): 'expired' | 'updated' {
  const source: DeadlineSourceKind =
    options.source ?? (result.docType === 'corrigendum' ? 'corrigendum_doc' : 'primary_doc');
  const fromDocument = source === 'corrigendum_doc' || source === 'primary_doc';
  const allowAutoExpire = options.allowAutoExpire ?? fromDocument;

  const resolved = resolveCanonicalDeadline(
    {
      date: tender.closing_date,
      source: (tender.deadline_source as DeadlineSourceKind) || 'html_row',
      confidence: (tender.deadline_confidence as DeadlineConfidence) || null
    },
    [
      {
        date: result.closingDateISO,
        source,
        confidence: result.confidence,
        canAutoExpire: fromDocument ? result.canAutoExpire : false,
        cancelled: result.isCancellation,
        hasExplicitTime: result.closingDateHasExplicitTime
      }
    ],
    Date.now(),
    tender.publish_date
  );

  const autoExpirable = tender.pipeline_status === 'New Opportunity' && !tender.is_bookmarked && !tender.needs_review;
  if (allowAutoExpire && resolved.canAutoExpire && autoExpirable) {
    console.log(
      `[DocumentApply] Tender ${tender.id} document deadline has passed (${resolved.closingDate}). Auto-expiring.`
    );
    deleteTenders([tender.id], 'auto-expired');
    return 'expired';
  }

  const updates: Parameters<typeof updateTenderFields>[1] = {};
  let needsReview = resolved.needsReview;
  let reviewReason = resolved.reviewReason;
  let deadlineChanged = false;
  // A corrigendum's new deadline waits in Alerts with its other changes until accepted (docs/10).
  const isCorrigendum = source === 'corrigendum_doc';
  const holdDeadline =
    isCorrigendum &&
    Boolean(tender.closing_date) &&
    Boolean(resolved.closingDate) &&
    resolved.closingDate !== tender.closing_date;
  if (isCorrigendum) proposeCorrigendumChanges(tender, result);

  if (resolved.closingDate && resolved.closingDate !== tender.closing_date) {
    // A date read from page text (not a document) may fill in or extend a deadline, but never
    // set an already-past one.
    // A deadline the operator rejected in Alerts is never written back (docs/10 "Alerts").
    const rejected = isRejectedDeadline(tender.id, resolved.closingDate);
    if (rejected && reviewReason?.startsWith('deadline_moved_earlier')) {
      needsReview = false;
      reviewReason = null;
    }
    const acceptable = !rejected && !holdDeadline && (fromDocument || !resolved.isExpired);
    if (acceptable) {
      const formatted =
        result.closingDateISO === resolved.closingDate &&
        result.closingDateFormatted &&
        result.closingDateFormatted !== 'Not Available'
          ? result.closingDateFormatted
          : formatClosingDate(resolved.closingDate);
      if (resolved.isExtension && tender.closing_date) {
        recordDeadlineExtension(
          tender.id,
          tender.closing_date_formatted || formatClosingDate(tender.closing_date),
          formatted,
          resolved.closingDate
        );
      }
      updates.closing_date = resolved.closingDate;
      updates.closing_date_formatted = formatted;
      deadlineChanged = true;
      if (resolved.isExpired && !resolved.canAutoExpire && !resolved.withinDeadlineDay && !needsReview) {
        needsReview = true;
        reviewReason = `uncertain_past_deadline: a document suggests ${formatted}, but it could not be confirmed`;
      }
    }
  }

  if (result.referenceNo && !tender.reference_no) updates.reference_no = result.referenceNo;
  if (result.estimatedValue && !tender.estimated_value) updates.estimated_value = result.estimatedValue;
  if (
    result.summaryScope &&
    (options.replaceDescription || !tender.description || tender.description === tender.title)
  ) {
    updates.description = result.summaryScope;
  }
  // The quick brief never comes from a file that is not this tender's document (BID-1).
  if (
    result.bidBrief &&
    (options.replaceDescription || !tender.bid_brief) &&
    canBriefFromSource(result.extractedText, tender, options.label)
  ) {
    updates.bid_brief = result.bidBrief;
  }
  if (Object.keys(updates).length) updateTenderFields(tender.id, updates);
  if (result.extractedText && !isNonTenderSource(result.extractedText, tender, options.label)) {
    appendTenderExtractedText(tender.id, result.extractedText);
  }

  // Re-score tracks with the document's scope of work (Phase 2.5) for tenders not yet triaged.
  if (result.scopeText && tender.pipeline_status === 'New Opportunity') {
    const activeTracks = getMatchTracks();
    const rescored = applyDocumentScopeToTracks(
      { matchedTracks: tender.domain_tracks || [], matchedKeywords: tender.matched_keywords || [] },
      {
        title: tender.title,
        organization: tender.organization,
        description: updates.description ?? tender.description,
        referenceNo: (updates.reference_no ?? tender.reference_no) || undefined,
        directUrl: tender.direct_url
      },
      result.scopeText,
      activeTracks
    );
    if (rescored.changed) updateTenderTracks(tender.id, rescored.tracks, rescored.keywords);
  }

  const provenance: Parameters<typeof setTenderProvenance>[1] = {};
  const effectiveClosingDate = updates.closing_date ?? tender.closing_date;
  if (deadlineChanged || (!holdDeadline && !tender.deadline_source && effectiveClosingDate && resolved.closingDate)) {
    provenance.deadline_source = resolved.source;
    provenance.deadline_confidence = resolved.confidence;
  }
  if (needsReview && !tender.needs_review) {
    provenance.needs_review = 1;
    provenance.review_reason = reviewReason;
  }
  setTenderProvenance(tender.id, provenance);
  return 'updated';
}

/**
 * Re-checks a ready tender for cross-portal duplicates after document extraction enriches its
 * reference number, deadline, summary, or cached dossier SHA-256 hashes. Only high-confidence
 * matches ('reference' or 'document_hash') auto-merge, and never when both tenders are triaged
 * or bookmarked, or when either side is 'Passed'.
 */
export function reconcilePostDocumentDuplicate(
  tenderId: string
): { winnerId: string; duplicateId: string; tier: 'reference' | 'document_hash' } | null {
  const tender = getTenderById(tenderId);
  if (!tender || tender.ingestion_status !== 'ready' || tender.pipeline_status === 'Passed') {
    return null;
  }

  const documentHashes = (Array.isArray(tender.cached_dossiers) ? tender.cached_dossiers : [])
    .map(d => d?.sha256)
    .filter((h): h is string => typeof h === 'string' && h.length > 0);

  const match = findCanonicalMatch({
    referenceNo: tender.reference_no,
    title: tender.title,
    organization: tender.organization,
    closingDate: tender.closing_date,
    portalId: tender.portal_id,
    excludeTenderId: tender.id,
    description: tender.description,
    extractedText: getTenderExtractedText(tender.id),
    documentHashes
  });

  if (!match.isDuplicate || !match.matchedTenderId || match.matchedTenderId === tender.id) {
    return null;
  }
  if (match.tier !== 'reference' && match.tier !== 'document_hash') {
    return null;
  }

  const other = getTenderById(match.matchedTenderId);
  if (!other || other.portal_id === tender.portal_id || other.pipeline_status === 'Passed') {
    return null;
  }

  const tenderUntriaged = tender.pipeline_status === 'New Opportunity' && !tender.is_bookmarked;
  const otherUntriaged = other.pipeline_status === 'New Opportunity' && !other.is_bookmarked;
  if (!tenderUntriaged && !otherUntriaged) {
    return null;
  }

  const winner = tenderUntriaged ? other : tender;
  const duplicate = tenderUntriaged ? tender : other;
  if (!mergeDuplicateTenders(winner.id, duplicate.id)) {
    return null;
  }
  console.log(`[DocumentApply] Post-document dedup (${match.tier}) merged ${duplicate.id} into ${winner.id}.`);
  return { winnerId: winner.id, duplicateId: duplicate.id, tier: match.tier };
}
