/**
 * Tender read queries: Inbox list/filter/search (FTS5 + substring + semantic fallback), single-tender
 * lookup, row mapping, document-job count enrichment, and per-portal Inbox summary counts.
 * Re-exported from tendersRepo.ts.
 */
import { db, safeJsonParse } from '../connection.js';
import type { Tender, BidBrief, TenderSummary } from '../../../shared/types.js';
import type { EligibilityReport } from '../../../shared/eligibility.js';
import { ACTIVE_UNEXPIRED_SQL, NOT_FIT_REVIEW_SQL, NOT_STAGING_SQL } from './tenderLifecycleRepo.js';
import { computeTextSemanticSimilarity } from '../../domain/embeddingService.js';
import type { TenderRow, SqlValue } from '../rowTypes.js';
import { getChecklistSummaryMap } from './bidChecklistRepo.js';

function mapTenderRow(row: TenderRow): Tender {
  const {
    rowid: _rowid,
    embedding: _embedding,
    extracted_text: _extractedText,
    summary_source_chars: _summaryChars,
    ...rest
  } = row;
  return {
    ...rest,
    structured_summary: safeJsonParse<TenderSummary | null>(row.structured_summary, null),
    secondary_sources: safeJsonParse(row.secondary_sources, []),
    domain_tracks: safeJsonParse(row.domain_tracks, []),
    matched_keywords: safeJsonParse(row.matched_keywords, []),
    cached_dossiers: safeJsonParse(row.cached_dossiers, []),
    attachment_urls: safeJsonParse(row.attachment_urls, []),
    bid_brief: safeJsonParse<BidBrief | null>(row.bid_brief, null),
    gap_report: safeJsonParse(row.gap_report, null),
    eligibility_report: safeJsonParse<EligibilityReport | null>(row.eligibility_report, null)
  };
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
  'doc_state',
  'doc_state_detail',
  'doc_state_at',
  'doc_next_try_at',
  'needs_review',
  'review_reason',
  'bid_brief',
  'structured_summary',
  'gap_report',
  'eligibility_report',
  'eligibility_status',
  'eligibility_checked_at',
  'restored_at',
  'fit_score',
  'fit_reason',
  'fit_sector',
  'fit_work_type',
  'fit_checked_at',
  'fit_review',
  'fit_rescued',
  'created_at',
  'updated_at'
].join(', ');

/** Summary projection: the list columns without the heavy brief, Summary and gap-report JSON. */
const TENDER_SUMMARY_COLUMNS = TENDER_LIST_COLUMNS.split(', ')
  .filter(
    col => col !== 'bid_brief' && col !== 'structured_summary' && col !== 'gap_report' && col !== 'eligibility_report'
  )
  .join(', ');

/** Below this many SQL matches, a natural-language search also tries semantic similarity. */
const SEMANTIC_FALLBACK_BELOW = 5;
/** The semantic fallback scores only the most recently updated rows, so a search with few hits stays quick (D4-4). */
export const SEMANTIC_FALLBACK_MAX_ROWS = 1000;

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, ch => `\\${ch}`);
}

export interface TenderListFilters {
  track?: string;
  portalId?: string;
  status?: string;
  search?: string;
  bookmarkedOnly?: boolean;
  corrigendumOnly?: boolean;
  unreadOnly?: boolean;
  excludeExpired?: boolean;
  /** Return at most this many tenders (after search). */
  limit?: number;
  /** `summary` leaves out `bid_brief`, `structured_summary`, `gap_report` and `eligibility_report` (the detail call returns them). */
  fields?: 'full' | 'summary';
}

export function getAllTenders(filters?: TenderListFilters): Tender[] {
  const { whereSql, params } = buildTenderListWhere(filters);
  const selectCols = filters?.fields === 'summary' ? TENDER_SUMMARY_COLUMNS : TENDER_LIST_COLUMNS;
  const orderSql = ' ORDER BY CASE WHEN closing_date IS NULL THEN 1 ELSE 0 END, closing_date ASC, updated_at DESC';
  const limit = filters?.limit && filters.limit > 0 ? Math.floor(filters.limit) : null;
  const limitSql = limit ? ` LIMIT ${limit}` : '';
  const rawSearch = filters?.search?.trim() || '';

  if (!rawSearch) {
    const rows = db
      .prepare(`SELECT ${selectCols} FROM tenders_ps AS tenders WHERE ${whereSql}${orderSql}${limitSql}`)
      .all(...params);
    return attachDocJobCounts((rows as TenderRow[]).map(mapTenderRow));
  }

  // The match runs in SQL: FTS5 (which covers the document text) or a substring of the short fields.
  const like = `%${escapeLike(rawSearch)}%`;
  const likeSql = ['title', 'organization', 'reference_no', 'portal_name', 'description']
    .map(col => `COALESCE(${col}, '') LIKE ? ESCAPE '\\'`)
    .join(' OR ');
  const likeParams = [like, like, like, like, like];
  const ftsQuery = buildFts5PrefixQuery(rawSearch);
  const runMatch = (withFts: boolean) => {
    const matchSql = withFts
      ? `(id IN (SELECT r.id FROM tenders r WHERE r.rowid IN (SELECT rowid FROM tenders_fts WHERE tenders_fts MATCH ?)) OR ${likeSql})`
      : `(${likeSql})`;
    const matchParams = withFts ? [ftsQuery as string, ...likeParams] : likeParams;
    return {
      matchSql,
      matchParams,
      rows: db
        .prepare(
          `SELECT ${selectCols} FROM tenders_ps AS tenders WHERE ${whereSql} AND ${matchSql}${orderSql}${limitSql}`
        )
        .all(...params, ...matchParams) as TenderRow[]
    };
  };
  let result: ReturnType<typeof runMatch>;
  try {
    result = ftsQuery ? runMatch(true) : runMatch(false);
  } catch {
    // Exotic input FTS5 still rejects: fall back to the substring match alone.
    result = runMatch(false);
  }
  let rows = result.rows;

  // Hybrid semantic fallback for natural-language queries, only when SQL found little.
  if (rawSearch.length >= 4 && rows.length < SEMANTIC_FALLBACK_BELOW && (!limit || rows.length < limit)) {
    const lowerSearch = rawSearch.toLowerCase();
    const candidates = db
      .prepare(
        `SELECT id, title, organization, embedding FROM tenders_ps AS tenders WHERE ${whereSql} AND NOT ${result.matchSql}` +
          ` ORDER BY updated_at DESC LIMIT ${SEMANTIC_FALLBACK_MAX_ROWS}`
      )
      .all(...params, ...result.matchParams) as Pick<TenderRow, 'id' | 'title' | 'organization' | 'embedding'>[];
    const semanticIds = candidates
      .filter(
        c =>
          computeTextSemanticSimilarity(lowerSearch, `${c.title || ''} ${c.organization || ''}`, null, c.embedding) >=
          0.58
      )
      .map(c => c.id)
      .slice(0, limit ? limit - rows.length : undefined);
    if (semanticIds.length > 0) {
      const extra = db
        .prepare(
          `SELECT ${selectCols} FROM tenders_ps AS tenders WHERE id IN (${semanticIds.map(() => '?').join(', ')})${orderSql}`
        )
        .all(...semanticIds) as TenderRow[];
      rows = [...rows, ...extra];
    }
  }

  return attachDocJobCounts(rows.map(mapTenderRow));
}

function buildTenderListWhere(filters?: TenderListFilters): { whereSql: string; params: SqlValue[] } {
  let query = NOT_STAGING_SQL;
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

  return { whereSql: query, params };
}

export function getTenderById(id: string): Tender | null {
  const row = db.prepare(`SELECT ${TENDER_LIST_COLUMNS} FROM tenders_ps AS tenders WHERE id = ?`).get(id) as
    TenderRow | undefined;
  if (!row) return null;
  return attachDocJobCounts([mapTenderRow(row)])[0];
}

/** Cheap existence check for routes that only need a 404 (DA-5). */
export function tenderExists(id: string): boolean {
  return db.prepare('SELECT 1 FROM tenders WHERE id = ?').get(id) !== undefined;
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

  const summaryMap = getChecklistSummaryMap(tenders.map(t => t.id));
  return tenders.map(t => {
    const c = countsByTender.get(t.id);
    const checklistSummary = summaryMap.get(t.id);
    if (!c && !checklistSummary) return t;
    return {
      ...t,
      ...(c
        ? {
            doc_jobs_pending: c.pending,
            doc_jobs_processing: c.processing,
            doc_jobs_done: c.done,
            doc_jobs_failed: c.failed
          }
        : {}),
      ...(checklistSummary ? { checklist_summary: checklistSummary } : {})
    };
  });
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
      FROM tenders_ps AS tenders
      WHERE pipeline_status IN ('New Opportunity', 'Watching')
        AND ${NOT_STAGING_SQL}
        AND ${ACTIVE_UNEXPIRED_SQL}
        AND ${NOT_FIT_REVIEW_SQL}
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
    .all() as ReturnType<typeof getPortalTenderSummary>;
}
