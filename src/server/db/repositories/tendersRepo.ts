import { db, generateRecordId, safeJsonParse } from '../connection.js';
import {
  Tender,
  BidBrief,
  TENDER_STATUSES,
  type AgencyHistorySummary,
  type OpportunityStatus
} from '../../../shared/types.js';
import { ACTIVE_UNEXPIRED_SQL, NOT_STAGING_SQL } from './tenderLifecycleRepo.js';
import {
  buildTenderEmbeddingText,
  computeFastSemanticEmbedding,
  computeTextSemanticSimilarity,
  serializeEmbedding,
  EMBEDDING_BLOB_BYTES,
  MINILM_BLOB_HEADER_HEX
} from '../../domain/embeddingService.js';
import { syncReferenceNorm } from './tenderIngestRepo.js';
import type { TenderRow, SqlValue } from '../rowTypes.js';

export * from './tenderIngestRepo.js';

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

function mapTenderRow(row: TenderRow): Tender {
  const { rowid: _rowid, embedding: _embedding, extracted_text: _extractedText, ...rest } = row;
  return {
    ...rest,
    secondary_sources: safeJsonParse(row.secondary_sources, []),
    domain_tracks: safeJsonParse(row.domain_tracks, []),
    matched_keywords: safeJsonParse(row.matched_keywords, []),
    cached_dossiers: safeJsonParse(row.cached_dossiers, []),
    attachment_urls: safeJsonParse(row.attachment_urls, []),
    bid_brief: safeJsonParse<BidBrief | null>(row.bid_brief, null),
    gap_report: safeJsonParse(row.gap_report, null)
  };
}

export function setTenderGapReport(id: string, report: unknown | null): Tender | null {
  db.prepare('UPDATE tenders SET gap_report = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(
    report ? JSON.stringify(report) : null,
    id
  );
  return getTenderById(id);
}

/**
 * Converts a raw operator search string into a safe FTS5 prefix query (`"tok1"* "tok2"*`).
 * Strips FTS5 syntax characters (`"`, `-`, `*`, `(`, `)`, `:`, `+`, etc.) so punctuation-heavy
 * inputs never trigger SQLite `fts5: syntax error`. Returns `null` when no alphanumeric tokens exist.
 */
export function buildFts5PrefixQuery(rawSearch: string): string | null {
  const tokens = rawSearch.match(/[\p{L}\p{N}_]+/gu);
  if (!tokens || tokens.length === 0) return null;
  return tokens
    .slice(0, 16)
    .map(tok => `"${tok}"*`)
    .join(' ');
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

const TENDER_LIST_COLUMNS = [
  'id',
  'canonical_id',
  'reference_no',
  'reference_norm',
  'title',
  'organization',
  'portal_id',
  'portal_name',
  'direct_url',
  'secondary_sources',
  'domain_tracks',
  'matched_keywords',
  'match_score',
  'semantic_score',
  'publish_date',
  'publish_date_source',
  'closing_date',
  'closing_date_formatted',
  'result_expected_date',
  'deadline_source',
  'deadline_confidence',
  'estimated_value',
  'location',
  'description',
  'attachment_urls',
  'cached_dossiers',
  'has_corrigendum',
  'pipeline_status',
  'status_notes',
  'is_bookmarked',
  'viewed',
  'passed_at',
  'slimmed_at',
  'ingestion_status',
  'doc_fetch_status',
  'needs_review',
  'review_reason',
  'bid_brief',
  'gap_report',
  'created_at',
  'updated_at'
].join(', ');

export function getAllTenders(filters?: {
  track?: string;
  portalId?: string;
  status?: string;
  search?: string;
  bookmarkedOnly?: boolean;
  corrigendumOnly?: boolean;
  unreadOnly?: boolean;
  excludeExpired?: boolean;
}): Tender[] {
  const hasSearch = Boolean(filters?.search && filters.search.trim());
  const selectCols = hasSearch ? 'rowid, *' : TENDER_LIST_COLUMNS;
  let query = `SELECT ${selectCols} FROM tenders WHERE ${NOT_STAGING_SQL}`;
  const params: SqlValue[] = [];

  if (filters?.status && filters.status !== 'All') {
    if (filters.status.includes(',')) {
      const parts = filters.status
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
      if (parts.length > 0) {
        query += ` AND pipeline_status IN (${parts.map(() => '?').join(', ')})`;
        params.push(...parts);
      }
    } else {
      query += ' AND pipeline_status = ?';
      params.push(filters.status);
    }
  }

  if (filters?.portalId && filters.portalId !== 'All') {
    query += ' AND portal_id = ?';
    params.push(filters.portalId);
  }

  if (filters?.excludeExpired) {
    // Undated tenders age from their publish date, or from when we first saw them if the portal gave none.
    query += ` AND ${ACTIVE_UNEXPIRED_SQL}`;
  }

  if (filters?.bookmarkedOnly) {
    query += ' AND is_bookmarked = 1';
  }

  if (filters?.corrigendumOnly) {
    query += ' AND has_corrigendum = 1';
  }

  if (filters?.unreadOnly) {
    query += ' AND viewed = 0';
  }

  if (filters?.track && filters.track !== 'All') {
    query += ' AND EXISTS (SELECT 1 FROM json_each(tenders.domain_tracks) WHERE value = ?)';
    params.push(filters.track);
  }

  query += ' ORDER BY CASE WHEN closing_date IS NULL THEN 1 ELSE 0 END, closing_date ASC, updated_at DESC';

  let rows = db.prepare(query).all(...params) as TenderRow[];

  if (filters?.search && filters.search.trim()) {
    const rawSearch = filters.search.trim();
    const lowerSearch = rawSearch.toLowerCase();

    const ftsQuery = buildFts5PrefixQuery(rawSearch);
    const ftsMatchedRowIds = new Set<number>();
    if (ftsQuery) {
      try {
        const hits = db.prepare('SELECT rowid FROM tenders_fts WHERE tenders_fts MATCH ?').all(ftsQuery) as {
          rowid: number;
        }[];
        for (const h of hits) ftsMatchedRowIds.add(h.rowid);
      } catch {
        // Safe fallback to substring/semantic filters on exotic inputs
      }
    }

    rows = rows.filter(row => {
      if (typeof row.rowid === 'number' && ftsMatchedRowIds.has(row.rowid)) {
        return true;
      }

      const titleMatch = (row.title || '').toLowerCase().includes(lowerSearch);
      const orgMatch = (row.organization || '').toLowerCase().includes(lowerSearch);
      const refMatch = (row.reference_no || '').toLowerCase().includes(lowerSearch);
      const portalMatch = (row.portal_name || '').toLowerCase().includes(lowerSearch);
      const descMatch = (row.description || '').toLowerCase().includes(lowerSearch);
      const docMatch = (row.extracted_text || '').toLowerCase().includes(lowerSearch);

      if (titleMatch || orgMatch || refMatch || portalMatch || descMatch || docMatch) {
        return true;
      }

      // Hybrid Semantic Search fallback for natural-language queries (>= 4 chars)
      if (lowerSearch.length >= 4) {
        const candidateText = `${row.title || ''} ${row.organization || ''}`;
        const sim = computeTextSemanticSimilarity(lowerSearch, candidateText, null, row.embedding);
        if (sim >= 0.58) {
          return true;
        }
      }

      return false;
    });
  }

  return attachDocJobCounts(rows.map(mapTenderRow));
}

export function getTenderById(id: string): Tender | null {
  const row = db.prepare('SELECT * FROM tenders WHERE id = ?').get(id) as TenderRow | undefined;
  if (!row) return null;
  return attachDocJobCounts([mapTenderRow(row)])[0];
}

export function getTenderExtractedText(id: string): string {
  const row = db.prepare('SELECT extracted_text FROM tenders WHERE id = ?').get(id) as
    { extracted_text?: string | null } | undefined;
  return row?.extracted_text || '';
}

function attachDocJobCounts(tenders: Tender[]): Tender[] {
  if (tenders.length === 0) return tenders;
  const countsByTender = new Map<string, { pending: number; processing: number; done: number; failed: number }>();

  try {
    const CHUNK_SIZE = 400;
    for (let i = 0; i < tenders.length; i += CHUNK_SIZE) {
      const ids = tenders.slice(i, i + CHUNK_SIZE).map(t => t.id);
      const placeholders = ids.map(() => '?').join(', ');
      const rows = db
        .prepare(
          `
        SELECT tender_id, status, COUNT(*) AS n
        FROM document_ingest_jobs
        WHERE tender_id IN (${placeholders})
        GROUP BY tender_id, status
      `
        )
        .all(...ids) as { tender_id: string; status: string; n: number }[];
      for (const r of rows) {
        let c = countsByTender.get(r.tender_id);
        if (!c) {
          c = { pending: 0, processing: 0, done: 0, failed: 0 };
          countsByTender.set(r.tender_id, c);
        }
        if (r.status in c) (c as Record<string, number>)[r.status] = r.n;
      }
    }
  } catch {
    return tenders;
  }

  return tenders.map(t => {
    const c = countsByTender.get(t.id);
    if (!c) return t;
    return {
      ...t,
      doc_jobs_pending: c.pending,
      doc_jobs_processing: c.processing,
      doc_jobs_done: c.done,
      doc_jobs_failed: c.failed
    };
  });
}

export function updateTenderStatus(id: string, newStatus: string, notes?: string) {
  const tender = getTenderById(id);
  if (!tender) return false;

  const previousStatus = tender.pipeline_status;

  const updateTx = db.transaction(() => {
    let passedClause = '';
    if (newStatus === 'Passed') {
      passedClause = ', passed_at = CURRENT_TIMESTAMP';
    } else {
      passedClause = ', passed_at = NULL, slimmed_at = NULL';
    }

    db.prepare(
      `
      UPDATE tenders 
      SET pipeline_status = ?, status_notes = COALESCE(?, status_notes), updated_at = CURRENT_TIMESTAMP${passedClause}
      WHERE id = ?
    `
    ).run(newStatus, notes, id);

    db.prepare(
      `
      INSERT INTO pipeline_audit_logs (id, tender_id, previous_status, new_status, notes)
      VALUES (?, ?, ?, ?, ?)
    `
    ).run(generateRecordId('log'), id, previousStatus, newStatus, notes || null);
  });

  updateTx();
  return true;
}

/**
 * Calculates per-portal total and unread tender counts for active opportunities
 */
export function getPortalTenderSummary(): {
  portal_id: string;
  portal_name: string;
  total_count: number;
  unread_count: number;
}[] {
  return db
    .prepare(
      `
    WITH active_tenders AS (
      SELECT portal_id, portal_name, viewed
      FROM tenders
      WHERE pipeline_status IN ('New Opportunity', 'Watching')
        AND ${NOT_STAGING_SQL}
        AND ${ACTIVE_UNEXPIRED_SQL}
    )
    SELECT 
      t.portal_id as portal_id,
      COALESCE(ph.portal_name, MAX(t.portal_name)) as portal_name,
      COUNT(*) as total_count,
      SUM(CASE WHEN t.viewed = 0 THEN 1 ELSE 0 END) as unread_count
    FROM active_tenders t
    LEFT JOIN portal_health ph ON ph.portal_id = t.portal_id
    GROUP BY t.portal_id
    ORDER BY unread_count DESC, total_count DESC
  `
    )
    .all() as any[];
}

export function toggleTenderBookmark(id: string): { success: boolean; is_bookmarked: number } {
  const tender = getTenderById(id);
  if (!tender) return { success: false, is_bookmarked: 0 };

  const nextState = tender.is_bookmarked === 1 ? 0 : 1;
  db.prepare(
    `
    UPDATE tenders 
    SET is_bookmarked = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `
  ).run(nextState, id);

  return { success: true, is_bookmarked: nextState };
}

export function updateTenderNotes(id: string, notes: string): boolean {
  const res = db
    .prepare(
      `
    UPDATE tenders SET status_notes = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
  `
    )
    .run(notes, id);
  return res.changes > 0;
}

export function markTenderViewed(id: string, viewed: boolean = true): boolean {
  const res = db
    .prepare(
      `
    UPDATE tenders SET viewed = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
  `
    )
    .run(viewed ? 1 : 0, id);
  return res.changes > 0;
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

export function updateTenderFields(
  id: string,
  fields: Partial<{
    title: string;
    organization: string;
    reference_no: string | null;
    closing_date: string | null;
    closing_date_formatted: string;
    estimated_value: string | null;
    description: string;
    direct_url: string;
    location: string | null;
    cached_dossiers: any[];
    has_corrigendum: number;
    deadline_source?: string | null;
    deadline_confidence?: string | null;
    bid_brief?: BidBrief | null;
  }>
): Tender | null {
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
  cached_dossiers?: any[];
}): Tender {
  const id = generateRecordId('tender-manual');
  const today = new Date().toISOString().slice(0, 10);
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
    FROM tenders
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

/**
 * Agency name key for history grouping (Upgrade 5.2): case, punctuation, `&`/`and`, a leading
 * "The" and parenthesised acronyms are ignored, so "The Higher Education Commission (HEC)" and
 * "Higher Education Commission" group together.
 */
export function normalizeAgencyName(name: string | null | undefined): string {
  return (name || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^the /, '');
}

type AgencyHistoryRow = Pick<
  Tender,
  | 'id'
  | 'title'
  | 'organization'
  | 'reference_no'
  | 'pipeline_status'
  | 'closing_date'
  | 'publish_date'
  | 'publish_date_source'
  | 'has_corrigendum'
  | 'created_at'
>;

const AGENCY_HISTORY_RECENT_LIMIT = 10;

/** Past tenders, corrigendum rate, average lead time and our pipeline outcomes for one agency. */
export function getAgencyHistorySummary(organization: string, excludeTenderId: string): AgencyHistorySummary {
  const key = normalizeAgencyName(organization);
  const outcomes = Object.fromEntries(TENDER_STATUSES.map(s => [s, 0])) as Record<OpportunityStatus, number>;
  const empty: AgencyHistorySummary = {
    organization,
    normalizedName: key,
    totalTenders: 0,
    corrigendumCount: 0,
    corrigendumRate: 0,
    avgLeadTimeDays: null,
    outcomes,
    recent: []
  };
  if (!key) return empty;

  const rows = (
    db
      .prepare(
        `SELECT id, title, organization, reference_no, pipeline_status, closing_date, publish_date,
                publish_date_source, has_corrigendum, created_at
         FROM tenders
         WHERE id != ? AND organization IS NOT NULL AND organization != '' AND ${NOT_STAGING_SQL}`
      )
      .all(excludeTenderId) as AgencyHistoryRow[]
  ).filter(r => normalizeAgencyName(r.organization) === key);
  if (rows.length === 0) return empty;

  let corrigendumCount = 0;
  let leadTotal = 0;
  let leadCount = 0;
  for (const row of rows) {
    if (row.has_corrigendum === 1) corrigendumCount++;
    if (row.pipeline_status in outcomes) outcomes[row.pipeline_status]++;
    // An upload-folder publish date is only an upper bound (docs/13), so fall back to first-seen.
    const start = Date.parse((row.publish_date_source !== 'upload_folder' && row.publish_date) || row.created_at || '');
    const end = Date.parse(row.closing_date || '');
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
      leadTotal += (end - start) / 86_400_000;
      leadCount++;
    }
  }

  const sortKey = (r: AgencyHistoryRow) => Date.parse(r.closing_date || r.created_at || '') || 0;
  const recent = [...rows]
    .sort((a, b) => sortKey(b) - sortKey(a))
    .slice(0, AGENCY_HISTORY_RECENT_LIMIT)
    .map(r => ({
      id: r.id,
      title: r.title,
      reference_no: r.reference_no,
      pipeline_status: r.pipeline_status,
      closing_date: r.closing_date,
      has_corrigendum: r.has_corrigendum
    }));

  return {
    organization,
    normalizedName: key,
    totalTenders: rows.length,
    corrigendumCount,
    corrigendumRate: corrigendumCount / rows.length,
    avgLeadTimeDays: leadCount > 0 ? Math.round((leadTotal / leadCount) * 10) / 10 : null,
    outcomes,
    recent
  };
}
