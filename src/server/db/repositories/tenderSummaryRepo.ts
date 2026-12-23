import { db, safeJsonParse } from '../connection.js';
import type { BidBrief, CachedDossier, TenderSummary } from '../../../shared/types.js';
import { SUMMARY_MIN_SOURCE_CHARS } from '../../domain/tenderSummary.js';

/** A tender waiting for its structured Summary (docs/13 SUM-1). */
export interface SummaryCandidate {
  id: string;
  title: string;
  organization: string | null;
  reference_no: string | null;
  location: string | null;
  description: string | null;
  estimated_value: string | null;
  closing_date_formatted: string | null;
  bid_brief: BidBrief | null;
  documentLabels: string[];
  hasDocuments: boolean;
  hasSummary: boolean;
  textChars: number;
}

interface SummaryCandidateRow {
  id: string;
  title: string;
  organization: string | null;
  reference_no: string | null;
  location: string | null;
  description: string | null;
  estimated_value: string | null;
  closing_date_formatted: string | null;
  bid_brief: string | null;
  cached_dossiers: string | null;
  text_chars: number | null;
  has_summary: number;
}

const SUMMARY_CANDIDATE_SELECT = `
  SELECT id, title, organization, reference_no, location, description, estimated_value, closing_date_formatted, bid_brief,
         cached_dossiers, COALESCE(length(extracted_text), 0) AS text_chars,
         structured_summary IS NOT NULL AS has_summary
  FROM tenders
`;

function mapSummaryCandidateRow(row: SummaryCandidateRow): SummaryCandidate {
  const dossiers = safeJsonParse<CachedDossier[]>(row.cached_dossiers, []);
  return {
    id: row.id,
    title: row.title,
    organization: row.organization,
    reference_no: row.reference_no,
    location: row.location,
    description: row.description,
    estimated_value: row.estimated_value,
    closing_date_formatted: row.closing_date_formatted,
    bid_brief: safeJsonParse<BidBrief | null>(row.bid_brief, null),
    documentLabels: dossiers.map(d => d.label).filter((l): l is string => Boolean(l)),
    hasDocuments: dossiers.length > 0,
    hasSummary: Boolean(row.has_summary),
    textChars: row.text_chars ?? 0
  };
}

/**
 * Open, visible tenders whose Summary is missing or out of date: built from the listing before
 * document or notice text arrived, or built before that text grew by more than a fifth. A listing
 * Summary with a `sourceNote` was built that way because the files are not tender documents, so it
 * waits for new text. Tracked tenders come first, then the newest.
 */
export function getTendersNeedingSummary(limit: number, options: { onlyMissing?: boolean } = {}): SummaryCandidate[] {
  const staleSql = options.onlyMissing
    ? ''
    : `OR (COALESCE(length(extracted_text), 0) >= @min AND (
                (json_extract(structured_summary, '$.source') = 'listing'
                  AND json_extract(structured_summary, '$.sourceNote') IS NULL)
                OR COALESCE(length(extracted_text), 0) > COALESCE(summary_source_chars, 0) * 1.2 + 200))`;
  const rows = db
    .prepare(
      `${SUMMARY_CANDIDATE_SELECT}
       WHERE COALESCE(ingestion_status, 'ready') = 'ready' AND slimmed_at IS NULL
         AND COALESCE(pipeline_status, 'New Opportunity') != 'Passed'
         AND (closing_date IS NULL OR julianday(closing_date) IS NULL OR julianday(closing_date) >= julianday('now'))
         AND (structured_summary IS NULL ${staleSql})
       ORDER BY CASE WHEN COALESCE(pipeline_status, 'New Opportunity') != 'New Opportunity' THEN 0 ELSE 1 END,
                created_at DESC, id ASC
       LIMIT @limit`
    )
    .all(options.onlyMissing ? { limit } : { min: SUMMARY_MIN_SOURCE_CHARS, limit }) as SummaryCandidateRow[];
  return rows.map(mapSummaryCandidateRow);
}

/** Loads a single tender in the shape needed to build or refresh its structured Summary. */
export function getSummaryCandidateById(id: string): SummaryCandidate | null {
  const row = db.prepare(`${SUMMARY_CANDIDATE_SELECT} WHERE id = ?`).get(id) as SummaryCandidateRow | undefined;
  return row ? mapSummaryCandidateRow(row) : null;
}

/** The tender's document and notice text, read only when the AI writes its Summary. */
export function getTenderSummaryText(id: string): string {
  const row = db.prepare('SELECT extracted_text FROM tenders WHERE id = ?').get(id) as
    { extracted_text: string | null } | undefined;
  return row?.extracted_text || '';
}

export function saveTenderSummary(id: string, summary: TenderSummary, sourceChars: number): void {
  db.prepare('UPDATE tenders SET structured_summary = ?, summary_source_chars = ? WHERE id = ?').run(
    JSON.stringify(summary),
    sourceChars,
    id
  );
}

export interface TenderSummaryQueueCounts {
  totalOpen: number;
  withSummary: number;
  needingSummary: number;
}

/** Counts open, visible tenders with summaries and those missing or needing a summary refresh. */
export function getTenderSummaryQueueCounts(): TenderSummaryQueueCounts {
  const row = db
    .prepare(
      `
      SELECT
        COUNT(*) AS totalOpen,
        SUM(CASE WHEN structured_summary IS NOT NULL THEN 1 ELSE 0 END) AS withSummary,
        SUM(
          CASE WHEN (
            structured_summary IS NULL
            OR (COALESCE(length(extracted_text), 0) >= @min AND (
              (json_extract(structured_summary, '$.source') = 'listing'
                AND json_extract(structured_summary, '$.sourceNote') IS NULL)
              OR COALESCE(length(extracted_text), 0) > COALESCE(summary_source_chars, 0) * 1.2 + 200))
          ) THEN 1 ELSE 0 END
        ) AS needingSummary
      FROM tenders_ps AS tenders
      WHERE COALESCE(ingestion_status, 'ready') = 'ready' AND slimmed_at IS NULL
        AND COALESCE(pipeline_status, 'New Opportunity') != 'Passed'
        AND (closing_date IS NULL OR julianday(closing_date) IS NULL OR julianday(closing_date) >= julianday('now'))
    `
    )
    .get({ min: SUMMARY_MIN_SOURCE_CHARS }) as
    { totalOpen: number | null; withSummary: number | null; needingSummary: number | null } | undefined;

  return {
    totalOpen: row?.totalOpen || 0,
    withSummary: row?.withSummary || 0,
    needingSummary: row?.needingSummary || 0
  };
}
