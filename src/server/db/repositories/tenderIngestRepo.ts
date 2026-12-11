import { db } from '../connection.js';
import { normalizeReferenceNo } from '../../domain/referenceNo.js';
import { markProposalDraftsStale } from './proposalsRepo.js';
import {
  hasDecidedScopeAlert,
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
  const sql = `UPDATE tenders SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`;
  return db.prepare(sql).run(...keys.map(k => fields[k] as SqlValue), id).changes > 0;
}

/** Operator confirmed a flagged tender (e.g. a deadline moved earlier): clears the review flag. */
export function clearTenderReviewFlag(id: string): boolean {
  return (
    db
      .prepare(
        `
    UPDATE tenders SET needs_review = 0, review_reason = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?
  `
      )
      .run(id).changes > 0
  );
}

/** Replaces a tender's matched tracks and keywords (document-scope re-scoring, Phase 2.5). */
export function updateTenderTracks(id: string, tracks: string[], keywords: string[]): boolean {
  return (
    db
      .prepare('UPDATE tenders SET domain_tracks = ?, matched_keywords = ? WHERE id = ?')
      .run(JSON.stringify(tracks), JSON.stringify(Array.from(new Set(keywords))), id).changes > 0
  );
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
 * Logs a deadline extension seen on a re-scan: updates the deadline (relabelled as a listing date),
 * marks the tender amended and writes a pending alert. A deadline the operator rejected is skipped.
 */
export function applyDuplicateDeadlineExtension(
  id: string,
  closingDate: string,
  formattedDate: string,
  previousFormatted: string
): void {
  const tx = db.transaction(() => {
    // The operator rejected this deadline in Alerts: keep the one they chose.
    if (isRejectedDeadline(id, closingDate)) return;
    const previousIso = currentClosingDate(id);
    db.prepare(
      `
      UPDATE tenders SET closing_date = ?, closing_date_formatted = ?, has_corrigendum = 1, viewed = 0,
        deadline_source = 'html_row', deadline_confidence = NULL, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `
    ).run(closingDate, formattedDate, id);

    insertPendingAlert({
      tenderId: id,
      changeType: 'deadline_extension',
      previousValue: previousFormatted,
      newValue: formattedDate,
      changes: [buildDeadlineChange(previousFormatted, formattedDate, previousIso, closingDate)],
      appliedAtDetection: true
    });
    markProposalDraftsStale(id, `Deadline extended: ${previousFormatted} → ${formattedDate}`);
  });
  tx();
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

/** Releases a tender held for its documents (awaiting_scope) once a track matches (docs/15 F2). */
export function setTenderTracksAndRelease(
  id: string,
  tracks: string[],
  keywords: string[],
  matchScore: number
): boolean {
  const released =
    db
      .prepare(
        `
    UPDATE tenders SET domain_tracks = ?, matched_keywords = ?, match_score = ?, ingestion_status = 'ready',
      created_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND ingestion_status = 'awaiting_scope'
  `
      )
      .run(JSON.stringify(tracks), JSON.stringify(Array.from(new Set(keywords))), matchScore, id).changes > 0;
  if (released) clearFilteredListing(id);
  return released;
}

/** A tender that is visible again leaves the Filtered out list (docs/13 MATCH-7). */
function clearFilteredListing(id: string): void {
  db.prepare('DELETE FROM filtered_tenders WHERE id = ?').run(id);
}

export interface UpsertScrapedTenderInput {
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
      if (input.ingestion_status !== 'awaiting_scope') clearFilteredListing(input.id);
      return true;
    }
    if (existing.ingestion_status !== 'staging' && existing.ingestion_status !== 'awaiting_scope') return false;
    if (input.ingestion_status !== 'awaiting_scope') clearFilteredListing(input.id);
    db.prepare(
      `
      UPDATE tenders SET
        canonical_id = ?, reference_no = ?, reference_norm = ?, title = ?, organization = ?, portal_id = ?, portal_name = ?, direct_url = ?,
        domain_tracks = ?, matched_keywords = ?, match_score = ?, semantic_score = ?, embedding = COALESCE(?, embedding),
        publish_date = ?, publish_date_source = ?, closing_date = ?, closing_date_formatted = ?, estimated_value = ?, location = ?,
        description = ?, cached_dossiers = ?, attachment_urls = ?, has_corrigendum = ?, ingestion_status = ?, deadline_source = ?,
        deadline_confidence = ?, doc_fetch_status = ?, needs_review = ?, review_reason = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND ingestion_status IN ('staging', 'awaiting_scope')
    `
    ).run(...values, input.id);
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
    `DELETE FROM tenders WHERE id = ? AND ingestion_status = 'staging' AND pipeline_status = 'New Opportunity'`
  ).run(id);
}
