import type Database from 'better-sqlite3';
import { db, safeJsonParse } from '../connection.js';
import { countRealDossiers } from '../../../shared/documentUtils.js';
import { deriveDocState, type DocState, type DocStateResult } from '../../../shared/docState.js';

/**
 * Stored document state per tender (DR-1): `doc_state`, `doc_state_detail`, `doc_state_at` (when the state last
 * changed, UTC ISO) and `doc_next_try_at`. Recomputed by every path that changes a tender's files or download
 * jobs (see `refreshTenderDocFetchStatus` and `failJob`), filled once for older rows by `backfillMissingDocStates`,
 * and recomputed for every open tender at start-up by `recomputeOpenDocStates`, so slimming, merging duplicates,
 * a restore, a OneDrive Pull or a relabel cannot leave it stale.
 */

interface TenderDocRow {
  doc_fetch_status: string | null;
  cached_dossiers: string | null;
  extracted_text_length: number | null;
  doc_state: string | null;
  doc_state_detail: string | null;
  doc_next_try_at: string | null;
}

/** The detail-page job labels (`DETAIL_DISCOVER_LABEL`, `DETAIL_REFRESH_LABEL`); a test keeps them in step. */
export const DETAIL_JOB_LABELS = ['__detail_discover__', '__detail_refresh__'] as const;

/** SQLite `datetime()` values are UTC without a zone: make them ISO so the client reads them correctly. */
function toIso(value: string | null | undefined): string | null {
  if (!value) return null;
  return value.includes('T') ? value : `${value.replace(' ', 'T')}Z`;
}

const hasColumns = new WeakSet<Database.Database>();

/** False while an older migration runs on a database that has not got the v28 columns yet. */
function docStateColumnsExist(database: Database.Database): boolean {
  if (hasColumns.has(database)) return true;
  const found = database.prepare(`SELECT 1 FROM pragma_table_info('tenders') WHERE name = 'doc_state'`).get();
  if (found) hasColumns.add(database);
  return Boolean(found);
}

export function computeTenderDocState(tenderId: string, database: Database.Database = db): DocStateResult | null {
  const row = database
    .prepare(
      `SELECT doc_fetch_status, cached_dossiers, length(COALESCE(extracted_text, '')) AS extracted_text_length
       FROM tenders WHERE id = ?`
    )
    .get(tenderId) as Pick<TenderDocRow, 'doc_fetch_status' | 'cached_dossiers' | 'extracted_text_length'> | undefined;
  if (!row) return null;
  const counts = database
    .prepare(
      `SELECT
         SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
         SUM(CASE WHEN status = 'processing' THEN 1 ELSE 0 END) AS processing,
         SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
         SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) AS done,
         SUM(CASE WHEN status = 'done' AND label IN (?, ?) THEN 1 ELSE 0 END) AS detail_done,
         MIN(CASE WHEN status = 'pending' AND attempts > 0 THEN next_retry_at END) AS next_try
       FROM document_ingest_jobs WHERE tender_id = ?`
    )
    .get(...DETAIL_JOB_LABELS, tenderId) as {
    pending: number | null;
    processing: number | null;
    failed: number | null;
    done: number | null;
    detail_done: number | null;
    next_try: string | null;
  };
  const lastError = database
    .prepare(
      `SELECT last_error FROM document_ingest_jobs
       WHERE tender_id = ? AND last_error IS NOT NULL AND status IN ('failed', 'pending', 'processing')
       ORDER BY (status = 'failed') DESC, next_retry_at DESC LIMIT 1`
    )
    .get(tenderId) as { last_error: string } | undefined;
  const dossiers = safeJsonParse<{ originalUrl?: string | null }[]>(row.cached_dossiers ?? null, []);
  // A fetch is finished when the portal's detail page was read, or the queued files were all handled and the tender
  // holds no document list at all. A list with only the old shared "Tender Notice" link says nothing about the portal.
  const fetchFinished = (counts.detail_done || 0) > 0 || ((counts.done || 0) > 0 && dossiers.length === 0);
  return deriveDocState({
    realFiles: countRealDossiers(dossiers),
    docFetchStatus: row.doc_fetch_status,
    jobs: { pending: counts.pending || 0, processing: counts.processing || 0, failed: counts.failed || 0 },
    retriedPending: Boolean(counts.next_try),
    lastError: lastError?.last_error ?? null,
    nextTryAt: toIso(counts.next_try),
    fetchFinished,
    noticeTextSaved: (row.extracted_text_length || 0) > 0
  });
}

/** Recomputes and stores a tender's document state. `doc_state_at` only moves when the state itself changes. */
export function refreshTenderDocState(tenderId: string, database: Database.Database = db): DocState | null {
  if (!docStateColumnsExist(database)) return null;
  const next = computeTenderDocState(tenderId, database);
  if (!next) return null;
  const current = database
    .prepare('SELECT doc_state, doc_state_detail, doc_next_try_at FROM tenders WHERE id = ?')
    .get(tenderId) as Pick<TenderDocRow, 'doc_state' | 'doc_state_detail' | 'doc_next_try_at'>;
  if (
    current.doc_state === next.state &&
    current.doc_state_detail === next.detail &&
    current.doc_next_try_at === next.nextTryAt
  ) {
    return next.state;
  }
  if (current.doc_state === next.state) {
    database
      .prepare('UPDATE tenders SET doc_state_detail = ?, doc_next_try_at = ? WHERE id = ?')
      .run(next.detail, next.nextTryAt, tenderId);
  } else {
    database
      .prepare(
        'UPDATE tenders SET doc_state = ?, doc_state_detail = ?, doc_next_try_at = ?, doc_state_at = ? WHERE id = ?'
      )
      .run(next.state, next.detail, next.nextTryAt, new Date().toISOString(), tenderId);
  }
  return next.state;
}

function refreshAll(ids: { id: string }[], database: Database.Database): number {
  if (ids.length === 0) return 0;
  const tx = database.transaction(() => {
    for (const { id } of ids) refreshTenderDocState(id, database);
  });
  tx();
  return ids.length;
}

/** Fills the state of every tender that has none yet (older rows, tenders saved with no download jobs). */
export function backfillMissingDocStates(database: Database.Database = db): number {
  return refreshAll(
    database.prepare('SELECT id FROM tenders WHERE doc_state IS NULL').all() as { id: string }[],
    database
  );
}

/**
 * Start-up self-check: recomputes the state of every tender with none and of every open tender that is not passed,
 * so a change made outside the fetch paths (slimming, duplicate merge, restore, OneDrive Pull, relabel) shows at once.
 */
export function recomputeOpenDocStates(database: Database.Database = db): number {
  if (!docStateColumnsExist(database)) return 0;
  const ids = database
    .prepare(
      `SELECT id FROM tenders_ps AS tenders
       WHERE doc_state IS NULL
          OR (COALESCE(pipeline_status, '') != 'Passed'
              AND (closing_date IS NULL OR julianday(closing_date) >= julianday('now') - 1))`
    )
    .all() as { id: string }[];
  return refreshAll(ids, database);
}
