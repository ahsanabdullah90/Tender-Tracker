import fs from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import { db, generateRecordId, safeJsonParse } from '../connection.js';
import { normalizeReferenceNo } from '../../domain/referenceNo.js';
import { DOSSIERS_DIR } from '../../domain/paths.js';
import { resolveSafeSubdir } from '../../domain/fileUtils.js';
import { markProposalDraftsStale } from './proposalsRepo.js';
import type { IngestionStatus } from './tenderLifecycleRepo.js';
import { reportIgnoredError } from '../../../shared/errors.js';
import type { CachedDossier } from '../../../shared/types.js';
import type { SqlValue, TenderRow } from '../rowTypes.js';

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
export function setTenderProvenance(id: string, fields: TenderProvenanceUpdate): boolean {
  const allowed = [
    'deadline_source',
    'deadline_confidence',
    'doc_fetch_status',
    'needs_review',
    'review_reason'
  ] as const;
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

/** Logs a deadline extension as an unacknowledged corrigendum and marks the tender amended. */
export function recordDeadlineExtension(tenderId: string, previousFormatted: string, newFormatted: string): void {
  const tx = db.transaction(() => {
    db.prepare(
      `
      INSERT INTO corrigendum_logs (id, tender_id, change_type, previous_value, new_value, is_acknowledged)
      VALUES (?, ?, 'deadline_extension', ?, ?, 0)
    `
    ).run(generateRecordId('corr'), tenderId, previousFormatted, newFormatted);
    db.prepare('UPDATE tenders SET has_corrigendum = 1, viewed = 0 WHERE id = ?').run(tenderId);
    markProposalDraftsStale(tenderId, `Deadline extended: ${previousFormatted} → ${newFormatted}`);
  });
  tx();
}

/** Logs a scope revision corrigendum and marks the tender amended and unviewed. */
export function recordScopeCorrigendum(tenderId: string, description: string): void {
  const tx = db.transaction(() => {
    db.prepare(
      `
      INSERT INTO corrigendum_logs (id, tender_id, change_type, previous_value, new_value, is_acknowledged)
      VALUES (?, ?, 'scope_revision', NULL, ?, 0)
    `
    ).run(generateRecordId('corr'), tenderId, description);
    db.prepare('UPDATE tenders SET has_corrigendum = 1, viewed = 0 WHERE id = ?').run(tenderId);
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

/** Recomputes `reference_norm` from `reference_no` (one normalisation for every write path). */
export function syncReferenceNorm(id: string): void {
  const row = db.prepare('SELECT reference_no FROM tenders WHERE id = ?').get(id) as
    { reference_no: string | null } | undefined;
  if (!row) return;
  db.prepare('UPDATE tenders SET reference_norm = ? WHERE id = ?').run(normalizeReferenceNo(row.reference_no), id);
}

/**
 * Backfills `reference_norm` for every row and clears stored references that fail validation
 * (date fragments such as "Jun-2026", "FY-2026-27"; docs/15 F3). Returns how many references were
 * cleared.
 */
export function backfillReferenceNorms(database: Database.Database = db): { normalized: number; cleared: number } {
  const rows = database.prepare('SELECT id, reference_no FROM tenders WHERE reference_no IS NOT NULL').all() as {
    id: string;
    reference_no: string;
  }[];
  let normalized = 0;
  let cleared = 0;
  const setNorm = database.prepare('UPDATE tenders SET reference_norm = ? WHERE id = ?');
  const clear = database.prepare('UPDATE tenders SET reference_no = NULL, reference_norm = NULL WHERE id = ?');
  database.transaction(() => {
    for (const r of rows) {
      const norm = normalizeReferenceNo(r.reference_no);
      if (norm) {
        setNorm.run(norm, r.id);
        normalized++;
      } else {
        clear.run(r.id);
        cleared++;
      }
    }
  })();
  return { normalized, cleared };
}

export interface DedupCandidateRow {
  id: string;
  canonical_id: string;
  reference_no?: string | null;
  title: string;
  organization: string;
  closing_date: string | null;
  embedding: Buffer | null;
  portal_id: string;
  description?: string | null;
  cached_dossiers?: string | null;
  pipeline_status?: string;
  is_bookmarked?: number;
}

/**
 * Tenders with the same normalised reference (stored in `reference_norm`, computed by
 * normalizeReferenceNo). Tenders held for their documents ('awaiting_scope') are not considered;
 * staging rows are, so a tender being verified is not inserted twice.
 */
export function findTendersByReferenceNorm(referenceNorm: string): DedupCandidateRow[] {
  return db
    .prepare(
      `
    SELECT id, canonical_id, reference_no, title, organization, closing_date, embedding, portal_id,
           description, cached_dossiers, pipeline_status, is_bookmarked
    FROM tenders
    WHERE (reference_norm = ?
        -- Rows written before reference_norm existed (or by direct SQL) are matched on the fly.
        OR (reference_norm IS NULL AND reference_no IS NOT NULL
            AND LOWER(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(reference_no, '-', ''), '/', ''), ' ', ''), '_', ''), '.', ''), char(9), ''), '(', ''), ')', ''), '&', ''), ',', '')) = ?))
      AND COALESCE(ingestion_status, 'ready') != 'awaiting_scope'
  `
    )
    .all(referenceNorm, referenceNorm) as DedupCandidateRow[];
}

/**
 * Similarity-dedup candidates from OTHER portals:
 * - Dated incoming candidate: other-portal dated tenders within ±1.5 days OR recent undated tenders (last 30 days).
 * - Undated incoming candidate: other-portal undated tenders (last 14 days) OR recent dated open tenders (last 30 days).
 * Rows of the same portal are never similarity candidates (docs/16 A3, DED-3).
 */
export function findDedupCandidates(
  closingDate?: string | null,
  excludePortalId?: string | null,
  options?: { includeAwaitingScope?: boolean }
): DedupCandidateRow[] {
  const portalClause = excludePortalId ? 'AND portal_id != ?' : '';
  const portalParams = excludePortalId ? [excludePortalId] : [];
  const scopeClause = options?.includeAwaitingScope
    ? ''
    : "AND COALESCE(ingestion_status, 'ready') != 'awaiting_scope'";

  if (closingDate) {
    return db
      .prepare(
        `
      SELECT id, canonical_id, reference_no, title, organization, closing_date, embedding, portal_id,
             description, cached_dossiers, pipeline_status, is_bookmarked
      FROM tenders
      WHERE (
        (closing_date IS NOT NULL AND ABS(julianday(closing_date) - julianday(?)) <= 1.5)
        OR (closing_date IS NULL AND created_at >= datetime('now', '-30 days'))
      )
      ${scopeClause}
      ${portalClause}
    `
      )
      .all(closingDate, ...portalParams) as DedupCandidateRow[];
  }
  return db
    .prepare(
      `
    SELECT id, canonical_id, reference_no, title, organization, closing_date, embedding, portal_id,
           description, cached_dossiers, pipeline_status, is_bookmarked
    FROM tenders
    WHERE (
      (closing_date IS NULL AND created_at >= datetime('now', '-14 days'))
      OR (closing_date IS NOT NULL AND created_at >= datetime('now', '-30 days') AND julianday(closing_date) >= julianday('now', '-2 days'))
    )
    ${scopeClause}
    ${portalClause}
  `
    )
    .all(...portalParams) as DedupCandidateRow[];
}

export interface SecondarySourceInput {
  portalName: string;
  directUrl: string;
  discoveredAt: string;
  /** The deadline that source showed, kept for the operator (it never changes the tender's own; docs/16 A4). */
  closingDate?: string | null;
}

/**
 * Records another portal that lists the same tender ("Also listed on"). The tender's own portal is
 * never recorded (docs/16 B1), and entries are unique by link, so two different notices on the
 * same secondary portal are both kept.
 */
export function appendSecondarySource(id: string, source: SecondarySourceInput): boolean {
  const row = db.prepare('SELECT secondary_sources, portal_name FROM tenders WHERE id = ?').get(id) as
    { secondary_sources?: string; portal_name?: string } | undefined;
  if (!row) return false;
  if (source.portalName === row.portal_name) return false;
  const sources = safeJsonParse<SecondarySourceInput[]>(row.secondary_sources, []);
  if (sources.some(s => s.directUrl === source.directUrl)) return false;
  sources.push(
    source.closingDate
      ? source
      : { portalName: source.portalName, directUrl: source.directUrl, discoveredAt: source.discoveredAt }
  );
  db.prepare('UPDATE tenders SET secondary_sources = ? WHERE id = ?').run(JSON.stringify(sources), id);
  return true;
}

/** One-time cleanup: removes "Also listed on" entries that name the tender's own portal (B1). */
export function removeSelfSecondarySources(database: Database.Database = db): number {
  const rows = database
    .prepare(
      `SELECT id, portal_name, secondary_sources FROM tenders WHERE secondary_sources IS NOT NULL AND secondary_sources != '[]'`
    )
    .all() as { id: string; portal_name: string; secondary_sources: string }[];
  let changed = 0;
  const update = database.prepare('UPDATE tenders SET secondary_sources = ? WHERE id = ?');
  database.transaction(() => {
    for (const r of rows) {
      const sources = safeJsonParse<SecondarySourceInput[]>(r.secondary_sources, []);
      const kept = sources.filter(s => s.portalName !== r.portal_name);
      if (kept.length !== sources.length) {
        update.run(JSON.stringify(kept), r.id);
        changed++;
      }
    }
  })();
  return changed;
}

/** Adds document links seen on a re-scan to the stored list (union, order kept). */
export function mergeTenderAttachmentUrls(id: string, attachmentUrls: string[]): boolean {
  if (!attachmentUrls || attachmentUrls.length === 0) return false;
  const row = db.prepare('SELECT attachment_urls FROM tenders WHERE id = ?').get(id) as
    { attachment_urls?: string } | undefined;
  if (!row) return false;
  const existing = safeJsonParse<string[]>(row.attachment_urls, []);
  const merged = [...existing];
  for (const u of attachmentUrls) if (u && !merged.includes(u)) merged.push(u);
  if (merged.length === existing.length) return false;
  return db.prepare('UPDATE tenders SET attachment_urls = ? WHERE id = ?').run(JSON.stringify(merged), id).changes > 0;
}

/**
 * Merges a duplicate tender row into an existing canonical winner inside a single transaction.
 * Preserves the duplicate's portal link under `secondary_sources` ("Also listed on"), unions
 * attachments, cached dossiers, and matched tracks, re-homes active document jobs, and removes the
 * duplicate row without suppressing the winner's `canonical_id`.
 */
export function mergeDuplicateTenders(winnerId: string, duplicateId: string): boolean {
  if (!winnerId || !duplicateId || winnerId === duplicateId) return false;

  const tx = db.transaction(
    (): { dupDir: string | null; migratedFiles: Array<{ from: string; to: string }> } | null => {
      const winner = db.prepare('SELECT * FROM tenders WHERE id = ?').get(winnerId) as TenderRow | undefined;
      const dup = db.prepare('SELECT * FROM tenders WHERE id = ?').get(duplicateId) as TenderRow | undefined;
      if (!winner || !dup) return null;

      // 1. Secondary sources ("Also listed on")
      const sources = safeJsonParse<SecondarySourceInput[]>(winner.secondary_sources, []);
      const seenUrls = new Set(sources.map(s => s.directUrl));
      const addSource = (s: SecondarySourceInput) => {
        if (!s.directUrl || s.portalName === winner.portal_name || seenUrls.has(s.directUrl)) return;
        seenUrls.add(s.directUrl);
        sources.push(
          s.closingDate ? s : { portalName: s.portalName, directUrl: s.directUrl, discoveredAt: s.discoveredAt }
        );
      };
      addSource({
        portalName: dup.portal_name,
        directUrl: dup.direct_url,
        discoveredAt: dup.created_at || new Date().toISOString(),
        closingDate: dup.closing_date || null
      });
      for (const s of safeJsonParse<SecondarySourceInput[]>(dup.secondary_sources, [])) {
        addSource(s);
      }

      // 2. Attachments & cached dossiers
      const attachments = [...safeJsonParse<string[]>(winner.attachment_urls, [])];
      for (const u of safeJsonParse<string[]>(dup.attachment_urls, [])) {
        if (u && !attachments.includes(u)) attachments.push(u);
      }

      const dossiers = [...safeJsonParse<CachedDossier[]>(winner.cached_dossiers, [])];
      const seenDossierKeys = new Set(
        dossiers.map(d =>
          d.sha256 ? `sha:${d.sha256}` : d.localPath ? `path:${d.localPath}` : `url:${d.originalUrl || ''}`
        )
      );
      const winnerDir = resolveSafeSubdir(DOSSIERS_DIR, winnerId);
      const dupDir = resolveSafeSubdir(DOSSIERS_DIR, duplicateId);
      const migratedFiles: Array<{ from: string; to: string }> = [];

      for (const rawD of safeJsonParse<Array<CachedDossier | null>>(dup.cached_dossiers, [])) {
        const d = rawD && typeof rawD === 'object' ? { ...rawD } : rawD;
        const key = d?.sha256
          ? `sha:${d.sha256}`
          : d?.localPath
            ? `path:${d.localPath}`
            : `url:${d?.originalUrl || ''}`;
        if (!seenDossierKeys.has(key)) {
          seenDossierKeys.add(key);
          if (d && typeof d.localPath === 'string' && winnerDir && dupDir) {
            const origFile = path.basename(d.localPath.replace(/\\/g, '/'));
            if (origFile && origFile !== '.' && origFile !== '..') {
              const srcPath = path.resolve(dupDir, origFile);
              if (srcPath.startsWith(dupDir + path.sep) && fs.existsSync(srcPath)) {
                fs.mkdirSync(winnerDir, { recursive: true });
                let destName = origFile;
                let destPath = path.resolve(winnerDir, destName);
                if (fs.existsSync(destPath)) {
                  const ext = path.extname(origFile);
                  const stem = ext ? origFile.slice(0, -ext.length) : origFile;
                  destName = `${stem}-merged-${Date.now()}${ext}`;
                  destPath = path.resolve(winnerDir, destName);
                }
                if (destPath.startsWith(winnerDir + path.sep)) {
                  try {
                    fs.copyFileSync(srcPath, destPath);
                    migratedFiles.push({ from: srcPath, to: destPath });
                    d.localPath = `/api/dossiers/${winnerId}/${encodeURIComponent(destName)}`;
                  } catch (err) {
                    reportIgnoredError('Dedup', err);
                  }
                }
              }
            }
          }
          if (d) dossiers.push(d);
        }
      }

      // 3. Tracks & keywords
      const tracks = [...safeJsonParse<string[]>(winner.domain_tracks, [])];
      for (const t of safeJsonParse<string[]>(dup.domain_tracks, [])) {
        if (t && !tracks.includes(t)) tracks.push(t);
      }
      const keywords = [...safeJsonParse<string[]>(winner.matched_keywords, [])];
      for (const k of safeJsonParse<string[]>(dup.matched_keywords, [])) {
        if (k && !keywords.includes(k)) keywords.push(k);
      }

      // 4. Fill empty metadata fields on winner
      const referenceNo = winner.reference_no || dup.reference_no || null;
      const referenceNorm = winner.reference_norm || dup.reference_norm || null;
      const estimatedValue = winner.estimated_value || dup.estimated_value || null;
      const description =
        winner.description && winner.description !== winner.title
          ? winner.description
          : dup.description || winner.description || null;
      const bidBrief = winner.bid_brief || dup.bid_brief || null;
      const winnerText = String(winner.extracted_text || '').trim();
      const dupText = String(dup.extracted_text || '').trim();
      const extractedText =
        winnerText && dupText && !winnerText.includes(dupText)
          ? `${winnerText}\n\n${dupText}`
          : winnerText || dupText || '';

      db.prepare(
        `
      UPDATE tenders SET
        secondary_sources = ?,
        attachment_urls = ?,
        cached_dossiers = ?,
        domain_tracks = ?,
        matched_keywords = ?,
        reference_no = ?,
        reference_norm = ?,
        estimated_value = ?,
        description = ?,
        bid_brief = ?,
        extracted_text = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `
      ).run(
        JSON.stringify(sources),
        JSON.stringify(attachments),
        JSON.stringify(dossiers),
        JSON.stringify(tracks),
        JSON.stringify(keywords),
        referenceNo,
        referenceNorm,
        estimatedValue,
        description,
        bidBrief,
        extractedText,
        winnerId
      );

      // 5. Re-home active document jobs to winner; duplicate jobs on same URL remain ignored & cascade-deleted
      db.prepare(
        `
      UPDATE OR IGNORE document_ingest_jobs
      SET tender_id = ?
      WHERE tender_id = ? AND status IN ('pending', 'processing')
    `
      ).run(winnerId, duplicateId);

      // 6. Suppress only the duplicate's own ID (never winner.canonical_id) so re-scans don't re-insert it
      db.prepare(
        `
      INSERT INTO deleted_tenders (id, canonical_id, closing_date, reason)
      VALUES (?, ?, ?, 'legacy')
      ON CONFLICT(id) DO NOTHING
    `
      ).run(dup.id, dup.id, dup.closing_date || null);

      // 7. Remove duplicate row
      db.prepare('DELETE FROM tenders WHERE id = ?').run(duplicateId);
      return { dupDir, migratedFiles };
    }
  );

  const result = tx();
  if (!result) return false;
  if (result.dupDir && fs.existsSync(result.dupDir)) {
    try {
      fs.rmSync(result.dupDir, { recursive: true, force: true });
    } catch (err) {
      reportIgnoredError('Dedup', err);
    }
  }
  return true;
}

/**
 * Logs a deadline extension seen on a re-scan: updates the deadline (relabelled as a listing date),
 * marks the tender amended and writes an unacknowledged corrigendum log.
 */
export function applyDuplicateDeadlineExtension(
  id: string,
  closingDate: string,
  formattedDate: string,
  previousFormatted: string
): void {
  const tx = db.transaction(() => {
    db.prepare(
      `
      UPDATE tenders SET closing_date = ?, closing_date_formatted = ?, has_corrigendum = 1, viewed = 0,
        deadline_source = 'html_row', deadline_confidence = NULL, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `
    ).run(closingDate, formattedDate, id);

    db.prepare(
      `
      INSERT INTO corrigendum_logs (id, tender_id, change_type, previous_value, new_value, is_acknowledged)
      VALUES (?, ?, 'deadline_extension', ?, ?, 0)
    `
    ).run(generateRecordId('corr'), id, previousFormatted, formattedDate);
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
  return (
    db
      .prepare(
        `
    UPDATE tenders SET domain_tracks = ?, matched_keywords = ?, match_score = ?, ingestion_status = 'ready',
      created_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND ingestion_status = 'awaiting_scope'
  `
      )
      .run(JSON.stringify(tracks), JSON.stringify(Array.from(new Set(keywords))), matchScore, id).changes > 0
  );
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
      return true;
    }
    if (existing.ingestion_status !== 'staging' && existing.ingestion_status !== 'awaiting_scope') return false;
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
