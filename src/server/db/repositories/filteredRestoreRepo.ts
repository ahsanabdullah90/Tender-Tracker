import { db, safeJsonParse } from '../connection.js';
import { isDownloadableCandidateUrl } from '../../../shared/documentUtils.js';
import { formatClosingDate } from '../../domain/dateTimeResolvers.js';
import { isDetailPageDiscoveryUrl } from '../../domain/detailDiscovery.js';
import { matchTracks, type ActiveTrackInput } from '../../domain/trackMatcher.js';
import { upsertScrapedTender } from './tenderIngestRepo.js';
import {
  DETAIL_DISCOVER_LABEL,
  JOB_PRIORITY,
  enqueueDocumentJobs,
  refreshTenderDocFetchStatus
} from './ingestJobsRepo.js';
import type { FilteredTenderRow } from './filteredTendersRepo.js';
import type { KeywordChangeTender } from '../../../shared/keywordChangeTypes.js';

/** Bringing listings back from the Filtered out list into the Inbox (docs/13 MATCH-7). */
export interface RestoreFilteredOptions {
  /** True for the operator's "Bring back": the tender is then never filtered out again. */
  byOperator: boolean;
  tracks?: string[];
  keywords?: string[];
  matchScore?: number;
  /** Replaces the value stored on the listing (F2-14: the old one was a bid-security figure); null clears it. */
  estimatedValue?: string | null;
  /** Leaves the row on the Filtered out list, for profiles that have not scored it yet (the fit check, P-2d). */
  keepListing?: boolean;
}

/**
 * Moves a listing from the Filtered out list into the Inbox. A tender row still held for its
 * documents is made visible as it is; otherwise the tender is created again from the listing and
 * its documents are queued for the background worker. Any automatic suppression is lifted.
 * Returns the tender id, or null when the listing is not on the list.
 */
export function restoreFilteredTender(id: string, options: RestoreFilteredOptions): string | null {
  const row = db.prepare('SELECT * FROM filtered_tenders WHERE id = ?').get(id) as FilteredTenderRow | undefined;
  if (!row) return null;
  const tracks = options.tracks ?? [];
  const keywords = Array.from(new Set(options.keywords ?? []));
  const matchScore = options.matchScore ?? 0;
  const attachmentUrls = safeJsonParse<string[]>(row.attachment_urls, []).filter(u => isDownloadableCandidateUrl(u));

  const tx = db.transaction(() => {
    const existing = db.prepare('SELECT ingestion_status FROM tenders WHERE id = ?').get(id) as
      { ingestion_status: string | null } | undefined;
    let queueDocuments = false;
    if (existing) {
      db.prepare(
        `UPDATE tenders_ps SET domain_tracks = ?, matched_keywords = ?, match_score = ?, ingestion_status = 'ready',
           created_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND ingestion_status = 'awaiting_scope'`
      ).run(JSON.stringify(tracks), JSON.stringify(keywords), matchScore, id);
    } else {
      const closingMs = row.closing_date ? new Date(row.closing_date).getTime() : NaN;
      const closingDate = isNaN(closingMs) ? null : row.closing_date;
      const wantsDetailDiscovery =
        attachmentUrls.length === 0 && isDetailPageDiscoveryUrl(row.direct_url, row.portal_id);
      upsertScrapedTender({
        keep_filtered_listing: options.keepListing,
        id,
        canonical_id: row.canonical_id || id,
        reference_no: row.reference_no,
        title: row.title,
        organization: row.organization || '',
        portal_id: row.portal_id,
        portal_name: row.portal_name || row.portal_id,
        direct_url: row.direct_url || '#',
        domain_tracks: tracks,
        matched_keywords: keywords,
        match_score: matchScore,
        semantic_score: 0,
        embedding: null,
        publish_date: row.publish_date,
        publish_date_source: row.publish_date ? 'listing' : null,
        closing_date: closingDate,
        closing_date_formatted: formatClosingDate(closingDate),
        estimated_value: options.estimatedValue !== undefined ? options.estimatedValue : row.estimated_value,
        location: row.location || 'Pakistan',
        description: row.description || '',
        cached_dossiers: [],
        attachment_urls: attachmentUrls,
        has_corrigendum: 0,
        ingestion_status: 'ready',
        deadline_source: closingDate ? 'html_row' : null,
        deadline_confidence: null,
        doc_fetch_status: attachmentUrls.length > 0 || wantsDetailDiscovery ? 'pending' : 'none',
        needs_review: 0,
        review_reason: null
      });
      if (attachmentUrls.length > 0) {
        enqueueDocumentJobs(
          id,
          attachmentUrls.map(url => ({ url }))
        );
        queueDocuments = true;
      } else if (wantsDetailDiscovery && row.direct_url) {
        enqueueDocumentJobs(id, [
          { url: row.direct_url, label: DETAIL_DISCOVER_LABEL, priority: JOB_PRIORITY.primary }
        ]);
        queueDocuments = true;
      }
    }
    if (options.byOperator) {
      db.prepare('UPDATE tenders SET restored_at = CURRENT_TIMESTAMP WHERE id = ?').run(id);
    }
    db.prepare(
      `DELETE FROM deleted_tenders WHERE (id = ? OR canonical_id = ?) AND COALESCE(reason, 'legacy') != 'user'`
    ).run(id, row.canonical_id || id);
    if (!options.keepListing) db.prepare('DELETE FROM filtered_tenders WHERE id = ?').run(id);
    // A tender another profile already brought in becomes this profile's too (P-2d).
    db.prepare('INSERT OR IGNORE INTO tender_profile_state (tender_id, profile_id) VALUES (?, active_profile())').run(
      id
    );
    if (queueDocuments) refreshTenderDocFetchStatus(id);
  });
  tx();
  return id;
}

/**
 * After a keyword change: every open listing on the Filtered out list that now matches a track
 * by keyword returns to the Inbox without waiting for a scan (docs/13 MATCH-7). Rows whose
 * tender row still exists are left to the tender re-score. Returns the listings brought back.
 */
export function returnMatchingFilteredTenders(
  activeTracks: ActiveTrackInput[],
  options: { dryRun?: boolean } = {}
): KeywordChangeTender[] {
  if (activeTracks.length === 0) return [];
  const rows = db
    .prepare(
      `
    SELECT f.id, f.canonical_id, f.title, f.organization, f.description, f.reference_no, f.portal_name, f.closing_date
    FROM filtered_tenders f
    WHERE NOT EXISTS (SELECT 1 FROM tenders t WHERE t.id = f.id)
      -- M&R and low-value listings stay out whatever the keywords say (MATCH-12).
      AND f.reason NOT IN ('repair_maintenance', 'under_value')
      AND (f.closing_date IS NULL OR julianday(f.closing_date) IS NULL OR julianday(f.closing_date) >= julianday('now'))
      AND NOT EXISTS (
        SELECT 1 FROM deleted_tenders d
        WHERE (d.id = f.id OR d.canonical_id = f.canonical_id) AND d.reason = 'user'
      )
  `
    )
    .all() as Pick<
    FilteredTenderRow,
    'id' | 'canonical_id' | 'title' | 'organization' | 'description' | 'reference_no' | 'portal_name' | 'closing_date'
  >[];

  // Keyword matches only: without the tender's documents a similarity guess is not enough to act on.
  const keywordTracks = activeTracks.map(t => ({ ...t, preparedSemantic: null, embedding: null }));
  const returned: KeywordChangeTender[] = [];
  for (const row of rows) {
    const match = matchTracks(
      {
        title: row.title,
        organization: row.organization || '',
        description: row.description || '',
        referenceNo: row.reference_no || ''
      },
      keywordTracks,
      { preparedTenderVector: null }
    );
    if (match.matchedTracks.length === 0) continue;
    // A dry run (keyword preview) reports the listing without restoring it.
    const restored = options.dryRun
      ? row.id
      : restoreFilteredTender(row.id, {
          byOperator: false,
          tracks: match.matchedTracks,
          keywords: match.matchedKeywords,
          matchScore: match.matchScore
        });
    if (restored) {
      returned.push({
        id: restored,
        title: row.title,
        organization: row.organization,
        portal_name: row.portal_name,
        closing_date: row.closing_date
      });
    }
  }
  return returned;
}
