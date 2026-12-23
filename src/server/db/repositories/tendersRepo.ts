import { db, generateRecordId } from '../connection.js';
import { getPktDateKey } from '../../../shared/pktDate.js';
import { isPostSubmissionStatus, type Tender, type BidBrief, type CachedDossier } from '../../../shared/types.js';
import {
  buildTenderEmbeddingText,
  computeFastSemanticEmbedding,
  serializeEmbedding,
  EMBEDDING_BLOB_BYTES,
  MINILM_BLOB_HEADER_HEX
} from '../../domain/embeddingService.js';
import { syncReferenceNorm } from './tenderIngestRepo.js';
import { getTenderById } from './tenderQueriesRepo.js';
import type { TenderRow } from '../rowTypes.js';
export { getAgencyHistorySummary } from './agencyHistoryRepo.js';

export * from './tenderIngestRepo.js';
export {
  buildFts5PrefixQuery,
  getAllTenders,
  getTenderById,
  tenderExists,
  getTenderExtractedText,
  getPortalTenderSummary
} from './tenderQueriesRepo.js';

export interface EmbeddingBackfillRow {
  id: string;
  title: string;
  organization: string | null;
  description: string | null;
  embedding: Buffer | null;
}

/** Tenders whose stored embedding is missing, legacy-untagged, or not in the MiniLM space. */
export function getTendersNeedingModelEmbedding(limit: number = 100): EmbeddingBackfillRow[] {
  return db
    .prepare(
      `
    SELECT id, title, organization, description, embedding FROM tenders
    WHERE embedding IS NULL
       OR length(embedding) <> ?
       OR hex(substr(embedding, 1, 4)) <> ?
    ORDER BY updated_at DESC
    LIMIT ?
  `
    )
    .all(EMBEDDING_BLOB_BYTES, MINILM_BLOB_HEADER_HEX, limit) as EmbeddingBackfillRow[];
}

/**
 * Stores a re-computed embedding only if the tender's text and embedding are unchanged since
 * `row` was read, so a concurrent edit is never overwritten with a vector of the old text.
 * Does not touch updated_at (Inbox ordering).
 */
export function setTenderEmbeddingIfUnchanged(row: EmbeddingBackfillRow, blob: Buffer): boolean {
  const res = db
    .prepare(
      `
    UPDATE tenders SET embedding = ?
    WHERE id = ? AND title IS ? AND organization IS ? AND description IS ? AND embedding IS ?
  `
    )
    .run(blob, row.id, row.title, row.organization, row.description, row.embedding);
  return res.changes > 0;
}

export function countTenderEmbeddingsBySpace(): {
  totalTenders: number;
  indexedTenders: number;
  modelIndexedTenders: number;
} {
  const row = db
    .prepare(
      `
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN embedding IS NOT NULL THEN 1 ELSE 0 END) AS indexed,
      SUM(CASE WHEN length(embedding) = ? AND hex(substr(embedding, 1, 4)) = ? THEN 1 ELSE 0 END) AS model
    FROM tenders
  `
    )
    .get(EMBEDDING_BLOB_BYTES, MINILM_BLOB_HEADER_HEX) as
    { total: number; indexed: number | null; model: number | null } | undefined;
  return { totalTenders: row?.total || 0, indexedTenders: row?.indexed || 0, modelIndexedTenders: row?.model || 0 };
}

export function setTenderGapReport(id: string, report: unknown | null): Tender | null {
  db.prepare('UPDATE tenders_ps SET gap_report = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(
    report ? JSON.stringify(report) : null,
    id
  );
  return getTenderById(id);
}

const MAX_EXTRACTED_TEXT_CHARS = 120_000;

/**
 * Stores or appends normalized extracted document text on `tenders.extracted_text` (automatically
 * indexed by `tenders_fts` triggers for full-text Inbox search). Skips duplicate chunks and caps
 * per-tender text at 120 KB so multi-document tenders stay compact.
 */
export function appendTenderExtractedText(id: string, text: string): boolean {
  const cleaned = (text || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return false;

  const existingRow = db.prepare('SELECT extracted_text FROM tenders WHERE id = ?').get(id) as
    { extracted_text?: string | null } | undefined;
  if (!existingRow) return false;

  const existing = existingRow.extracted_text || '';
  const signature = cleaned.slice(0, 200);
  if (signature.length >= 20 && existing.includes(signature)) {
    return false;
  }

  const combined = existing
    ? `${existing}\n${cleaned}`.slice(0, MAX_EXTRACTED_TEXT_CHARS)
    : cleaned.slice(0, MAX_EXTRACTED_TEXT_CHARS);

  if (combined === existing) return false;
  return db.prepare('UPDATE tenders SET extracted_text = ? WHERE id = ?').run(combined, id).changes > 0;
}

export function hasTenderExtractedText(id: string): boolean {
  const row = db.prepare(`SELECT length(COALESCE(extracted_text, '')) AS len FROM tenders WHERE id = ?`).get(id) as
    { len: number } | undefined;
  return Boolean(row && row.len > 0);
}

/**
 * Moves a tender to a new stage and writes the pipeline audit log. `notes` replaces the tender's status notes;
 * `auditNote` only labels the audit log row (e.g. "Moved on OneDrive") and leaves the operator's notes alone.
 */
export function updateTenderStatus(
  id: string,
  newStatus: string,
  notes?: string,
  auditNote?: string,
  passReason?: string
) {
  const tender = getTenderById(id);
  if (!tender) return false;
  if (isPostSubmissionStatus(tender.pipeline_status) && newStatus === 'Passed') {
    return false;
  }

  const previousStatus = tender.pipeline_status;
  const cleanPassReason = passReason?.trim() || '';
  let resolvedNotes = notes;
  let passEntry: string | undefined;
  if (newStatus === 'Passed' && cleanPassReason) {
    passEntry = `Passed reason: ${cleanPassReason}`;
    if (resolvedNotes === undefined) {
      const existing = tender.status_notes?.trim() || '';
      if (!existing) resolvedNotes = passEntry;
      else if (existing.endsWith(passEntry)) resolvedNotes = existing;
      else resolvedNotes = `${existing}\n\n${passEntry}`;
    }
  }

  const updateTx = db.transaction(() => {
    let passedClause = '';
    if (newStatus === 'Passed') {
      passedClause = ', passed_at = CURRENT_TIMESTAMP';
    } else {
      passedClause = ', passed_at = NULL, slimmed_at = NULL';
    }

    db.prepare(
      `
      UPDATE tenders_ps 
      SET pipeline_status = ?, status_notes = COALESCE(?, status_notes), updated_at = CURRENT_TIMESTAMP${passedClause}
      WHERE id = ?
    `
    ).run(newStatus, resolvedNotes, id);

    db.prepare(
      `
      INSERT INTO pipeline_audit_logs (id, tender_id, previous_status, new_status, notes)
      VALUES (?, ?, ?, ?, ?)
    `
    ).run(generateRecordId('log'), id, previousStatus, newStatus, auditNote || passEntry || notes || null);
  });

  updateTx();
  return true;
}

export function toggleTenderBookmark(id: string): { success: boolean; is_bookmarked: number } {
  const tender = getTenderById(id);
  if (!tender) return { success: false, is_bookmarked: 0 };

  const nextState = tender.is_bookmarked === 1 ? 0 : 1;
  db.prepare(
    `
    UPDATE tenders_ps 
    SET is_bookmarked = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `
  ).run(nextState, id);

  return { success: true, is_bookmarked: nextState };
}

export function updateTenderNotes(id: string, notes: string): boolean {
  db.prepare('UPDATE tenders_ps SET status_notes = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(notes, id);
  return db.prepare('SELECT 1 FROM tenders WHERE id = ?').get(id) !== undefined; // a view update reports no changes
}

/** Opening a tender never adds it to a profile (P2B-2): the view ignores the write unless the profile holds it. */
export function markTenderViewed(id: string, viewed: boolean = true): boolean {
  db.prepare('UPDATE tenders_ps SET viewed = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(viewed ? 1 : 0, id);
  return db.prepare('SELECT 1 FROM tenders WHERE id = ?').get(id) !== undefined; // a view update reports no changes
}

/** Pass null or an empty string to clear the date. */
export function updateTenderResultDate(id: string, date: string | null): boolean {
  const res = db
    .prepare(
      `
    UPDATE tenders SET result_expected_date = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
  `
    )
    .run(date || null, id);
  return res.changes > 0;
}

export type TenderFieldUpdates = Partial<{
  title: string;
  organization: string;
  reference_no: string | null;
  closing_date: string | null;
  closing_date_formatted: string;
  estimated_value: string | null;
  description: string;
  direct_url: string;
  location: string | null;
  cached_dossiers: CachedDossier[];
  has_corrigendum: number;
  deadline_source?: string | null;
  deadline_confidence?: string | null;
  bid_brief?: BidBrief | null;
}>;

/** Edits a tender's fields in one transaction, so 
eference_norm never drifts from 
eference_no (DA-5). */
export function updateTenderFields(id: string, fields: TenderFieldUpdates): Tender | null {
  return db.transaction(() => updateTenderFieldsInTx(id, fields))();
}

function updateTenderFieldsInTx(id: string, fields: TenderFieldUpdates): Tender | null {
  const existing = getTenderById(id);
  if (!existing) return null;

  const nextTitle = fields.title !== undefined ? fields.title : existing.title;
  const nextOrg = fields.organization !== undefined ? fields.organization : existing.organization;
  const nextDesc = fields.description !== undefined ? fields.description : existing.description;

  const nextDeadlineSource =
    fields.deadline_source !== undefined
      ? fields.deadline_source
      : fields.closing_date !== undefined && fields.closing_date !== existing.closing_date
        ? fields.closing_date
          ? 'manual'
          : null
        : existing.deadline_source;

  const nextDeadlineConfidence =
    fields.deadline_confidence !== undefined
      ? fields.deadline_confidence
      : fields.closing_date !== undefined && fields.closing_date !== existing.closing_date
        ? fields.closing_date
          ? 'high'
          : null
        : existing.deadline_confidence;

  // Only re-embed when the embedded text actually changed. Previously every update (including
  // fetch-documents and analyze, which only touch dossiers/dates) overwrote a MiniLM vector with
  // a fast-space one. When the text did change, a fast-tagged vector is stored now and the
  // background backfill upgrades it to MiniLM.
  const textChanged =
    nextTitle !== existing.title ||
    nextOrg !== existing.organization ||
    (nextDesc || '') !== (existing.description || '');
  const existingEmbedding =
    (db.prepare('SELECT embedding FROM tenders WHERE id = ?').get(id) as Pick<TenderRow, 'embedding'> | undefined)
      ?.embedding ?? null;
  const embeddingBuf =
    textChanged || !existingEmbedding
      ? serializeEmbedding(
          computeFastSemanticEmbedding(
            buildTenderEmbeddingText({ title: nextTitle, organization: nextOrg, description: nextDesc })
          ),
          'fast'
        )
      : existingEmbedding;

  db.prepare(
    `
    UPDATE tenders
    SET title = ?,
        organization = ?,
        reference_no = ?,
        closing_date = ?,
        closing_date_formatted = ?,
        deadline_source = ?,
        deadline_confidence = ?,
        estimated_value = ?,
        description = ?,
        direct_url = ?,
        location = ?,
        cached_dossiers = ?,
        has_corrigendum = ?,
        bid_brief = ?,
        embedding = ?,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `
  ).run(
    nextTitle,
    nextOrg,
    fields.reference_no !== undefined ? fields.reference_no : existing.reference_no,
    fields.closing_date !== undefined ? fields.closing_date : existing.closing_date,
    fields.closing_date_formatted !== undefined ? fields.closing_date_formatted : existing.closing_date_formatted,
    nextDeadlineSource,
    nextDeadlineConfidence,
    fields.estimated_value !== undefined ? fields.estimated_value : existing.estimated_value,
    nextDesc,
    fields.direct_url !== undefined ? fields.direct_url : existing.direct_url,
    fields.location !== undefined ? fields.location : existing.location,
    fields.cached_dossiers !== undefined
      ? JSON.stringify(fields.cached_dossiers)
      : JSON.stringify(existing.cached_dossiers || []),
    fields.has_corrigendum !== undefined ? fields.has_corrigendum : existing.has_corrigendum,
    fields.bid_brief !== undefined
      ? fields.bid_brief
        ? JSON.stringify(fields.bid_brief)
        : null
      : existing.bid_brief
        ? JSON.stringify(existing.bid_brief)
        : null,
    embeddingBuf,
    id
  );
  if (fields.reference_no !== undefined) syncReferenceNorm(id);

  return getTenderById(id);
}

export function createManualTender(input: {
  title: string;
  organization: string;
  reference_no?: string | null;
  portal_name?: string;
  direct_url?: string;
  closing_date?: string | null;
  closing_date_formatted?: string;
  estimated_value?: string | null;
  location?: string | null;
  description?: string;
  domain_tracks?: string[];
  matched_keywords?: string[];
  match_score?: number;
  cached_dossiers?: CachedDossier[];
}): Tender {
  const id = generateRecordId('tender-manual');
  const today = getPktDateKey();
  const embeddingBuf = serializeEmbedding(
    computeFastSemanticEmbedding(
      buildTenderEmbeddingText({
        title: input.title,
        organization: input.organization,
        description: input.description
      })
    )
  );

  db.prepare(
    `
    INSERT INTO tenders (
      id, canonical_id, reference_no, title, organization, portal_id, portal_name, direct_url,
      domain_tracks, matched_keywords, match_score, publish_date, closing_date, closing_date_formatted,
      deadline_source, deadline_confidence,
      estimated_value, location, description, cached_dossiers, has_corrigendum, pipeline_status, embedding
    ) VALUES (?, ?, ?, ?, ?, 'manual', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'New Opportunity', ?)
  `
  ).run(
    id,
    id,
    input.reference_no || null,
    input.title.trim(),
    input.organization.trim(),
    input.portal_name?.trim() || 'Manual Entry',
    input.direct_url?.trim() || '#',
    JSON.stringify(input.domain_tracks || []),
    JSON.stringify(input.matched_keywords || []),
    input.match_score ?? 80,
    today,
    input.closing_date || null,
    input.closing_date_formatted || 'Not Available',
    input.closing_date ? 'manual' : null,
    input.closing_date ? 'high' : null,
    input.estimated_value || null,
    input.location || 'Pakistan',
    input.description ?? '',
    JSON.stringify(input.cached_dossiers || []),
    embeddingBuf
  );
  syncReferenceNorm(id);

  return getTenderById(id)!;
}

export function getAllTenderDossierRows(): { id: string; cached_dossiers: string }[] {
  return db.prepare('SELECT id, cached_dossiers FROM tenders').all() as { id: string; cached_dossiers: string }[];
}

export interface TenderDossierMigrationRow {
  id: string;
  portal_id: string;
  reference_no: string | null;
  title: string;
  cached_dossiers: string;
}

export function getAllTendersWithDossiers(): TenderDossierMigrationRow[] {
  return db
    .prepare(
      `
    SELECT id, portal_id, reference_no, title, cached_dossiers
    FROM tenders
    WHERE cached_dossiers IS NOT NULL AND cached_dossiers != '[]'
  `
    )
    .all() as TenderDossierMigrationRow[];
}

export interface EarlierDeadlineReviewRow {
  id: string;
  closing_date: string | null;
  deadline_source: string | null;
  deadline_confidence: string | null;
  review_reason: string | null;
  extracted_text: string;
}

export function getEarlierDeadlineReviewTenders(): EarlierDeadlineReviewRow[] {
  return db
    .prepare(
      `
    SELECT id, closing_date, deadline_source, deadline_confidence, review_reason, extracted_text
    FROM tenders_ps AS tenders
    WHERE needs_review = 1
      AND review_reason LIKE 'deadline_moved_earlier:%'
      AND extracted_text IS NOT NULL
      AND extracted_text != ''
  `
    )
    .all() as EarlierDeadlineReviewRow[];
}

export function setTenderCachedDossiersRaw(id: string, cachedDossiersJson: string): void {
  db.prepare('UPDATE tenders SET cached_dossiers = ? WHERE id = ?').run(cachedDossiersJson, id);
}
