import type Database from 'better-sqlite3';
import { db, safeJsonParse } from '../connection.js';
import { countRealDossiers } from '../../../shared/documentUtils.js';
import { deriveDocState, type DocState, type DocStateResult } from '../../../shared/docState.js';

/**
 * Stored document state per tender (DR-1): `doc_state`, `doc_state_detail`, `doc_state_at` (when the state last
 * changed) and `doc_next_try_at`. Recomputed by every path that changes a tender's files or download jobs
 * (see `refreshTenderDocFetchStatus` and `failJob`), and filled once for older rows by `backfillMissingDocStates`.
 */

interface TenderDocRow {
  doc_fetch_status: string | null;
  cached_dossiers: string | null;
  doc_state: string | null;
  doc_state_detail: string | null;
  doc_next_try_at: string | null;
}

/** SQLite `datetime()` values are UTC without a zone: make them ISO so the client reads them correctly. */
function toIso(value: string | null | undefined): string | null {
  if (!value) return null;
  return value.includes('T') ? value : `${value.replace(' ', 'T')}Z`;
}

const hasColumns = new WeakSet<Database.Database>();

/** False while an older migration runs on a database that has not got the v28 columns yet. */
function docStateColumnsExist(database: Database.Database): boolean {
  if (hasColumns.has(database)) return true;
  const found = database.prepare("SELECT 1 FROM pragma_table_info('tenders') WHERE name = 'doc_state'").get();
  if (found) hasColumns.add(database);
  return Boolean(found);
}

export function computeTenderDocState(tenderId: string, database: Database.Database = db): DocStateResult | null {
  const row = database.prepare('SELECT doc_fetch_status, cached_dossiers FROM tenders WHERE id = ?').get(tenderId) as
    Pick<TenderDocRow, 'doc_fetch_status' | 'cached_dossiers'> | undefined;
  if (!row) return null;
  const counts = database
    .prepare(
      `SELECT
         SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
         SUM(CASE WHEN status = 'processing' THEN 1 ELSE 0 END) AS processing,
         SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
         MIN(CASE WHEN status = 'pending' AND attempts > 0 THEN next_retry_at END) AS next_try
       FROM document_ingest_jobs WHERE tender_id = ?`
    )
    .get(tenderId) as {
    pending: number | null;
    processing: number | null;
    failed: number | null;
    next_try: string | null;
  };
  const lastError = database
    .prepare(
      `SELECT last_error FROM document_ingest_jobs
       WHERE tender_id = ? AND last_error IS NOT NULL AND status IN ('failed', 'pending', 'processing')
       ORDER BY (status = 'failed') DESC, next_retry_at DESC LIMIT 1`
    )
    .get(tenderId) as { last_error: string } | undefined;
  return deriveDocState({
    realFiles: countRealDossiers(safeJsonParse<{ originalUrl?: string | null }[]>(row.cached_dossiers ?? null, [])),
    docFetchStatus: row.doc_fetch_status,
    jobs: { pending: counts.pending || 0, processing: counts.processing || 0, failed: counts.failed || 0 },
    retriedPending: Boolean(counts.next_try),
    lastError: lastError?.last_error ?? null,
    nextTryAt: toIso(counts.next_try)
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
        `UPDATE tenders SET doc_state = ?, doc_state_detail = ?, doc_next_try_at = ?, doc_state_at = datetime('now') WHERE id = ?`
      )
      .run(next.state, next.detail, next.nextTryAt, tenderId);
  }
  return next.state;
}

/** Fills the state of every tender that has none yet (older rows, tenders saved with no download jobs). */
export function backfillMissingDocStates(database: Database.Database = db): number {
  const ids = database.prepare('SELECT id FROM tenders WHERE doc_state IS NULL').all() as { id: string }[];
  if (ids.length === 0) return 0;
  const tx = database.transaction(() => {
    for (const { id } of ids) refreshTenderDocState(id, database);
  });
  tx();
  return ids.length;
}
