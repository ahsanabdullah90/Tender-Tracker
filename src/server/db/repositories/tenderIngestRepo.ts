import { db } from '../connection.js';
import { currentProfileId } from '../profileContext.js';
import type { ProfileMatch } from '../../domain/profileMatching.js';
import { assignTenderToProfiles } from './profileStateRepo.js';
import { normalizeReferenceNo } from '../../domain/referenceNo.js';
import { markProposalDraftsStale } from './proposalsRepo.js';
import { refreshTenderDocState } from './docStateRepo.js';
import {
  hasDecidedScopeAlert,
  hasPendingDeadlineProposal,
  insertPendingAlert,
  isRejectedDeadline,
  recordEarlierDeadlineAlert
} from './alertsRepo.js';
import { buildDeadlineChange } from '../../domain/alertChanges.js';
import type { IngestionStatus } from './tenderLifecycleRepo.js';
import type { CachedDossier } from '../../../shared/types.js';
import type { SqlValue } from '../rowTypes.js';

// Duplicate detection, "Also listed on" sources and duplicate merging live in tenderDedupRepo.ts.
export * from './tenderDedupRepo.js';
/** A view update reports no changed rows, so callers that return "did it apply" check the tender exists. */
function tenderRowExists(id: string): boolean {
  return db.prepare('SELECT 1 FROM tenders WHERE id = ?').get(id) !== undefined;
}

export function setTenderIngestionStatus(id: string, status: IngestionStatus): boolean {
  return db.prepare('UPDATE tenders SET ingestion_status = ? WHERE id = ?').run(status, id).changes > 0;
}

export interface TenderProvenanceUpdate {
  deadline_source?: string | null;
  deadline_confidence?: string | null;
  doc_fetch_status?: string;
  needs_review?: number;
  review_reason?: string | null;
}

/** Updates only the provenance/review columns given (Phase 3/4). */
export function setTenderProvenance(id: string, update: TenderProvenanceUpdate): boolean {
  const allowed = [
    'deadline_source',
    'deadline_confidence',
    'doc_fetch_status',
    'needs_review',
    'review_reason'
  ] as const;
  // A new "deadline moved earlier" flag becomes an alert; one the operator already rejected is dropped.
  const rejected = update.needs_review === 1 && recordEarlierDeadlineAlert(id, update.review_reason) === 'rejected';
  const fields: TenderProvenanceUpdate = rejected
    ? { ...update, needs_review: undefined, review_reason: undefined }
    : update;
  const keys = allowed.filter(k => fields[k] !== undefined);
  if (keys.length === 0) return false;
  const sql = `UPDATE tenders_ps SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`;
  db.prepare(sql).run(...keys.map(k => fields[k] as SqlValue), id);
  const changed = tenderRowExists(id);
  // The stored document state follows the fetch status (DR-1).
  if (changed && keys.includes('doc_fetch_status')) refreshTenderDocState(id);
  return changed;
}

/** Operator confirmed a flagged tender (e.g. a deadline moved earlier): clears the review flag. */
export function clearTenderReviewFlag(id: string): boolean {
  db.prepare(
    'UPDATE tenders_ps SET needs_review = 0, review_reason = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?'
  ).run(id);
  return tenderRowExists(id);
}

/** Replaces a tender's matched tracks and keywords (document-scope re-scoring, Phase 2.5). */
export function updateTenderTracks(id: string, tracks: string[], keywords: string[]): boolean {
  db.prepare('UPDATE tenders_ps SET domain_tracks = ?, matched_keywords = ? WHERE id = ?').run(
    JSON.stringify(tracks),
    JSON.stringify(Array.from(new Set(keywords))),
    id
  );
  return tenderRowExists(id);
}

function currentClosingDate(tenderId: string): string | null {
  const row = db.prepare('SELECT closing_date FROM tenders WHERE id = ?').get(tenderId) as
    { closing_date: string | null } | undefined;
  return row?.closing_date ?? null;
}

/**
 * Logs a deadline extension as a pending alert (docs/10 "Alerts") and marks the tender amended.
 * Called before the caller writes the new deadline, so the stored one is the previous deadline.
 */
export function recordDeadlineExtension(
  tenderId: string,
  previousFormatted: string,
  newFormatted: string,
  newIso?: string | null
): void {
  const tx = db.transaction(() => {
    insertPendingAlert({
      tenderId,
      changeType: 'deadline_extension',
      previousValue: previousFormatted,
      newValue: newFormatted,
      changes: [buildDeadlineChange(previousFormatted, newFormatted, currentClosingDate(tenderId), newIso)],
      appliedAtDetection: true
    });
    markProposalDraftsStale(tenderId, `Deadline extended: ${previousFormatted} → ${newFormatted}`);
  });
  tx();
}

/** Logs a scope revision corrigendum as a pending alert, unless the same one was already decided. */
export function recordScopeCorrigendum(tenderId: string, description: string): void {
  const tx = db.transaction(() => {
    if (hasDecidedScopeAlert(tenderId, description)) return;
    insertPendingAlert({
      tenderId,
      changeType: 'scope_revision',
      previousValue: null,
      newValue: description,
      changes: [],
      appliedAtDetection: false
    });
    markProposalDraftsStale(tenderId, `Scope corrigendum: ${description.slice(0, 120)}`);
  });
  tx();
}

/**
 * Lookup map of known tender links/titles for a portal (used by pagination early-stop in crawlerEngine).
 */
export function getKnownTenderMapForPortal(
  portalId: string
): Map<string, { closing_date: string | null; has_corrigendum: number }> {
  const rows = db
    .prepare(
      `
    SELECT direct_url, title, closing_date, has_corrigendum
    FROM tenders
    WHERE portal_id = ?
  `
    )
    .all(portalId) as {
    direct_url: string | null;
    title: string;
    closing_date: string | null;
    has_corrigendum: number;
  }[];

  const map = new Map<string, { closing_date: string | null; has_corrigendum: number }>();
  for (const r of rows) {
    const key = (r.direct_url || r.title || '').toLowerCase();
    if (key) {
      map.set(key, { closing_date: r.closing_date ?? null, has_corrigendum: Number(r.has_corrigendum || 0) });
    }
  }
  return map;
}

/**
 * A later deadline seen on a re-scan (docs/10 "Alerts"): proposes it as a pending alert and leaves
 * the tender's deadline as it is until the operator accepts. Skipped when the operator already
 * rejected that date or an alert already proposes it. Returns true when a new alert was written.
 */
export function proposeLaterDeadline(
  id: string,
  closingDate: string,
  formattedDate: string,
  previousFormatted: string
): boolean {
  const tx = db.transaction((): boolean => {
    if (isRejectedDeadline(id, closingDate) || hasPendingDeadlineProposal(id, closingDate)) return false;
    insertPendingAlert({
      tenderId: id,
      changeType: 'deadline_extension',
      previousValue: previousFormatted,
      newValue: formattedDate,
      changes: [buildDeadlineChange(previousFormatted, formattedDate, currentClosingDate(id), closingDate)],
      appliedAtDetection: false
    });
    return true;
  });
  return tx();
}
/** Sets a tender's deadline and its provenance together (never one without the other). */
export function setTenderDeadline(
  id: string,
  closingDate: string | null,
  formatted: string,
  source: string | null,
  confidence: string | null
): boolean {
  return (
    db
      .prepare(
        `
    UPDATE tenders SET closing_date = ?, closing_date_formatted = ?, deadline_source = ?, deadline_confidence = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `
      )
      .run(closingDate, formatted, source, confidence, id).changes > 0
  );
}

/**
 * Releases a tender held for its documents (awaiting_scope) once a track matches (docs/15 F2). The tracks go to the
 * profiles that matched (P-2b): `profileMatches` names them, else the active profile gets `tracks`.
 */
export function setTenderTracksAndRelease(
  id: string,
  tracks: string[],
  keywords: string[],
  matchScore: number,
  profileMatches?: ProfileMatch[]
): boolean {
  const released =
    db.prepare("SELECT 1 FROM tenders WHERE id = ? AND ingestion_status = 'awaiting_scope'").get(id) !== undefined;
  if (released) {
    db.prepare(
      `UPDATE tenders SET ingestion_status = 'ready', created_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND ingestion_status = 'awaiting_scope'`
    ).run(id);
    assignTenderToProfiles(
      id,
      profileMatches ?? [
        { profileId: currentProfileId(), matchedTracks: tracks, matchedKeywords: keywords, matchScore }
      ]
    );
    clearFilteredListing(id);
  }
  return released;
}

/** A tender that is visible again leaves the Filtered out list (docs/13 MATCH-7). */
function clearFilteredListing(id: string): void {
  db.prepare('DELETE FROM filtered_tenders WHERE id = ?').run(id);
}

export interface UpsertScrapedTenderInput {
  /** Leaves the Filtered out row in place for profiles that have not scored it (the fit check, P-2d). */
  keep_filtered_listing?: boolean;
  id: string;
  canonical_id: string;
  reference_no: string | null;
  title: string;
  organization: string;
  portal_id: string;
  portal_name: string;
  direct_url: string;
  domain_tracks: string[];
  matched_keywords: string[];
  match_score: number;
  semantic_score: number;
  embedding: Buffer | null;
  publish_date: string | null;
  /** 'listing' (stated by the portal) or 'upload_folder' (inferred upper bound; never used for ageing). */
  publish_date_source?: 'listing' | 'upload_folder' | null;
  closing_date: string | null;
  closing_date_formatted: string;
  estimated_value: string | null;
  location: string;
  description: string;
  cached_dossiers: CachedDossier[];
  attachment_urls: string[];
  has_corrigendum: number;
  ingestion_status: IngestionStatus;
  deadline_source: string | null;
  deadline_confidence: string | null;
  doc_fetch_status: string;
  needs_review: number;
  review_reason: string | null;
  /** The profiles whose groups matched, each with its own tracks (P-2b); absent means the active profile and the fields above. */
  profile_matches?: ProfileMatch[];
}

/** Gives a scraped tender to the profiles that matched it (P-2b); with no list, the active profile and the input's own tracks. */
function assignScrapedTender(input: UpsertScrapedTenderInput): void {
  if (input.ingestion_status === 'awaiting_scope') return;
  const matches = input.profile_matches ?? [
    {
      profileId: currentProfileId(),
      matchedTracks: input.domain_tracks,
      matchedKeywords: input.matched_keywords,
      matchScore: input.match_score
    }
  ];
  assignTenderToProfiles(input.id, matches, {
    needsReview: input.needs_review === 1,
    reviewReason: input.review_reason
  });
}

/**
 * Inserts a newly scraped tender, or completes a row this ingest itself created ('staging' or
 * 'awaiting_scope'). A row that is already 'ready' is NEVER overwritten: re-scans of stored
 * tenders go through the crawler's re-scan path, which changes deadlines only with a corrigendum
 * log or a review flag (docs/16 A1, A5). Returns true when the row was written.
 */
export function upsertScrapedTender(input: UpsertScrapedTenderInput): boolean {
  const values = [
    input.canonical_id,
    input.reference_no,
    normalizeReferenceNo(input.reference_no),
    input.title,
    input.organization,
    input.portal_id,
    input.portal_name,
    input.direct_url,
    JSON.stringify(input.domain_tracks),
    JSON.stringify(Array.from(new Set(input.matched_keywords))),
    input.match_score,
    input.semantic_score,
    input.embedding,
    input.publish_date,
    input.publish_date_source ?? null,
    input.closing_date,
    input.closing_date_formatted,
    input.estimated_value,
    input.location,
    input.description,
    JSON.stringify(input.cached_dossiers),
    JSON.stringify(input.attachment_urls),
    input.has_corrigendum,
    input.ingestion_status,
    input.deadline_source,
    input.deadline_confidence,
    input.doc_fetch_status,
    input.needs_review,
    input.review_reason
  ];

  // Positions in `values` of the per-profile columns (domain_tracks, matched_keywords, match_score, needs_review, review_reason).
  const perProfile = new Set([8, 9, 10, 27, 28]);
  const sharedValues = values.filter((_, i) => !perProfile.has(i));

  const tx = db.transaction((): boolean => {
    const existing = db.prepare('SELECT ingestion_status FROM tenders WHERE id = ?').get(input.id) as
      { ingestion_status: string | null } | undefined;
    if (!existing) {
      db.prepare(
        `
        INSERT INTO tenders (
          canonical_id, reference_no, reference_norm, title, organization, portal_id, portal_name, direct_url,
          domain_tracks, matched_keywords, match_score, semantic_score, embedding, publish_date, publish_date_source,
          closing_date, closing_date_formatted, estimated_value, location, description, cached_dossiers, attachment_urls,
          has_corrigendum, ingestion_status, deadline_source, deadline_confidence, doc_fetch_status, needs_review, review_reason,
          pipeline_status, id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'New Opportunity', ?)
      `
      ).run(...values, input.id);
      if (input.ingestion_status !== 'awaiting_scope' && !input.keep_filtered_listing) clearFilteredListing(input.id);
      assignScrapedTender(input);
      return true;
    }
    if (existing.ingestion_status !== 'staging' && existing.ingestion_status !== 'awaiting_scope') return false;
    if (input.ingestion_status !== 'awaiting_scope' && !input.keep_filtered_listing) clearFilteredListing(input.id);
    // Shared columns only: each matched profile's tracks, words, score and review flag go to its own state row (P-2b).
    db.prepare(
      `
      UPDATE tenders SET
        canonical_id = ?, reference_no = ?, reference_norm = ?, title = ?, organization = ?, portal_id = ?, portal_name = ?, direct_url = ?,
        semantic_score = ?, embedding = COALESCE(?, embedding),
        publish_date = ?, publish_date_source = ?, closing_date = ?, closing_date_formatted = ?, estimated_value = ?, location = ?,
        description = ?, cached_dossiers = ?, attachment_urls = ?, has_corrigendum = ?, ingestion_status = ?, deadline_source = ?,
        deadline_confidence = ?, doc_fetch_status = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND ingestion_status IN ('staging', 'awaiting_scope')
    `
    ).run(...sharedValues, input.id);
    assignScrapedTender(input);
    return true;
  });
  return tx();
}

/**
 * Removes a row this ingest staged and then rejected. Only a 'staging' row still in the Inbox
 * stage can be removed, so a stored tender can never be deleted here (docs/16 A1).
 */
export function deleteStagedTender(id: string): void {
  db.prepare(
    `DELETE FROM tenders WHERE id = ? AND ingestion_status = 'staging' AND id IN (SELECT id FROM tenders_ps WHERE pipeline_status = 'New Opportunity')`
  ).run(id);
}
