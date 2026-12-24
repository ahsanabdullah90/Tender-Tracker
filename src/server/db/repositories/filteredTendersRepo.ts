import { db, safeJsonParse } from '../connection.js';
import type { FilteredReason, FilteredTender, FilteredTenderPage } from '../../../shared/filteredTypes.js';
import type { SqlValue } from '../rowTypes.js';
import { IN_ACTIVE_PROFILE_SQL } from '../../domain/profileMatching.js';

/**
 * The Filtered out list (docs/13 MATCH-7): one row for every scanned listing the keyword rules
 * keep out of the Inbox, with its title, buyer, link and the reason, so nothing disappears
 * without a trace and anything can be brought back. Downloaded documents are not kept here.
 */

/** A dated row is kept until this many days after its closing date. */
const FILTERED_CLOSING_GRACE_DAYS = 7;
/** An undated row is kept this many days (longer while the portal still lists it). */
const FILTERED_UNDATED_RETENTION_DAYS = 90;
/** How long a portal's last sighting keeps an undated row past its retention. */
const FILTERED_UNDATED_SEEN_GRACE_DAYS = 7;

export interface FilteredTenderInput {
  id: string;
  canonical_id?: string | null;
  reference_no?: string | null;
  title: string;
  organization?: string | null;
  portal_id: string;
  portal_name?: string | null;
  direct_url?: string | null;
  description?: string | null;
  publish_date?: string | null;
  closing_date?: string | null;
  estimated_value?: string | null;
  location?: string | null;
  attachment_urls?: string[] | null;
  reason: FilteredReason;
  reason_detail?: string | null;
  had_wanted_word?: boolean;
}

/** A stored row: the listing plus the columns only the server uses. */
export interface FilteredTenderRow extends FilteredTender {
  canonical_id: string;
  attachment_urls: string | null;
}

/** Listing text is capped so one long description cannot bloat the list. */
const MAX_DESCRIPTION_CHARS = 2000;

/**
 * Adds a listing to the Filtered out list, or refreshes the row it already has. The first
 * `filtered_at` is kept. A 'keywords_changed' reason is not replaced by a later document
 * outcome, and a wanted-word flag, once set, stays.
 */
export function recordFilteredTender(input: FilteredTenderInput): void {
  db.prepare(
    `
    INSERT INTO filtered_tenders (
      id, canonical_id, reference_no, title, organization, portal_id, portal_name, direct_url, description,
      publish_date, closing_date, estimated_value, location, attachment_urls, reason, reason_detail, had_wanted_word
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      title = excluded.title,
      organization = COALESCE(excluded.organization, filtered_tenders.organization),
      portal_name = COALESCE(excluded.portal_name, filtered_tenders.portal_name),
      direct_url = COALESCE(excluded.direct_url, filtered_tenders.direct_url),
      description = COALESCE(excluded.description, filtered_tenders.description),
      publish_date = COALESCE(excluded.publish_date, filtered_tenders.publish_date),
      closing_date = COALESCE(excluded.closing_date, filtered_tenders.closing_date),
      estimated_value = COALESCE(excluded.estimated_value, filtered_tenders.estimated_value),
      location = COALESCE(excluded.location, filtered_tenders.location),
      attachment_urls = CASE WHEN excluded.attachment_urls = '[]' THEN filtered_tenders.attachment_urls ELSE excluded.attachment_urls END,
      reason = CASE
        WHEN filtered_tenders.reason = 'keywords_changed' AND excluded.reason IN ('documents_no_match', 'documents_unread')
          THEN filtered_tenders.reason ELSE excluded.reason END,
      reason_detail = CASE
        WHEN filtered_tenders.reason = 'keywords_changed' AND excluded.reason IN ('documents_no_match', 'documents_unread')
          THEN filtered_tenders.reason_detail
        ELSE COALESCE(excluded.reason_detail, CASE WHEN filtered_tenders.had_wanted_word = 1 THEN filtered_tenders.reason_detail END)
      END,
      had_wanted_word = MAX(filtered_tenders.had_wanted_word, excluded.had_wanted_word),
      last_seen_at = CURRENT_TIMESTAMP
    -- A repeat scan of an unchanged listing writes nothing unless last_seen_at is a few hours old.
    WHERE filtered_tenders.title IS NOT excluded.title
      OR filtered_tenders.reason IS NOT excluded.reason
      OR excluded.had_wanted_word > filtered_tenders.had_wanted_word
      OR (excluded.closing_date IS NOT NULL AND excluded.closing_date IS NOT filtered_tenders.closing_date)
      OR (excluded.reason_detail IS NOT NULL AND excluded.reason_detail IS NOT filtered_tenders.reason_detail)
      OR (excluded.attachment_urls <> '[]' AND excluded.attachment_urls IS NOT filtered_tenders.attachment_urls)
      OR julianday('now') - julianday(filtered_tenders.last_seen_at) > 0.25
  `
  ).run(
    input.id,
    input.canonical_id || input.id,
    input.reference_no || null,
    input.title,
    input.organization || null,
    input.portal_id,
    input.portal_name || null,
    input.direct_url || null,
    input.description ? input.description.slice(0, MAX_DESCRIPTION_CHARS) : null,
    input.publish_date || null,
    input.closing_date || null,
    input.estimated_value || null,
    input.location || null,
    JSON.stringify((input.attachment_urls || []).filter(Boolean)),
    input.reason,
    input.reason_detail || null,
    input.had_wanted_word ? 1 : 0
  );
}

/**
 * Notes that a scan saw a listing already on the list. Returns false when it is not on the list.
 * The timestamp is written at most every few hours so a scan does not rewrite every row.
 */
export function touchFilteredTender(id: string): boolean {
  const row = db
    .prepare(`SELECT julianday('now') - julianday(last_seen_at) > 0.25 AS stale FROM filtered_tenders WHERE id = ?`)
    .get(id) as { stale: number } | undefined;
  if (!row) return false;
  if (row.stale) db.prepare('UPDATE filtered_tenders SET last_seen_at = CURRENT_TIMESTAMP WHERE id = ?').run(id);
  return true;
}

export function removeFilteredTender(id: string): boolean {
  return db.prepare('DELETE FROM filtered_tenders WHERE id = ?').run(id).changes > 0;
}

/** The document links saved with a Filtered out listing (the list itself leaves them out). */
export function getFilteredAttachmentUrls(id: string): string[] {
  const row = db.prepare('SELECT attachment_urls FROM filtered_tenders WHERE id = ?').get(id) as
    { attachment_urls: string | null } | undefined;
  return safeJsonParse<string[]>(row?.attachment_urls, []).filter(Boolean);
}

export function getFilteredTender(id: string): FilteredTender | null {
  const row = db.prepare(`SELECT * FROM (${WITH_PROFILE_FIT_SQL}) WHERE id = ?`).get(id) as
    FilteredTenderRow | undefined;
  return row ? toFilteredTender(row) : null;
}

/** A listing with the active profile's own fit verdict in place of the frozen shared columns (P-2c). */
const WITH_PROFILE_FIT_SQL = `SELECT f.id, f.canonical_id, f.reference_no, f.title, f.organization, f.portal_id, f.portal_name,
  f.direct_url, f.description, f.publish_date, f.closing_date, f.estimated_value, f.location, f.attachment_urls,
  f.reason, f.reason_detail, f.had_wanted_word, f.filtered_at, f.last_seen_at,
  x.fit_score, x.fit_reason, x.fit_sector, x.fit_work_type, x.fit_checked_at
  FROM filtered_tenders f
  LEFT JOIN filtered_listing_fit x ON x.listing_id = f.id AND x.profile_id = active_profile()`;

function toFilteredTender(row: FilteredTenderRow): FilteredTender {
  const { canonical_id: _canonical, attachment_urls: _urls, ...rest } = row;
  return rest;
}

/** A row is hidden once its tender is visible again to the active profile, whichever path released it. */
const STILL_FILTERED_SQL = `NOT EXISTS (
  SELECT 1 FROM tenders_ps AS tenders WHERE tenders.id = f.id AND COALESCE(tenders.ingestion_status, 'ready') = 'ready'
    AND ${IN_ACTIVE_PROFILE_SQL}
)`;

export interface FilteredTenderQuery {
  search?: string;
  portalId?: string;
  reason?: FilteredReason;
  wantedOnly?: boolean;
  limit?: number;
  offset?: number;
}

/** One page of the Filtered out list: rows that had a wanted word first, then the best AI fit, then the newest. */
export function listFilteredTenders(query: FilteredTenderQuery = {}): FilteredTenderPage {
  const where: string[] = [STILL_FILTERED_SQL];
  const params: SqlValue[] = [];
  const search = (query.search || '').trim();
  if (search) {
    const like = `%${search.replace(/[\\%_]/g, m => `\\${m}`)}%`;
    where.push(
      `(f.title LIKE ? ESCAPE '\\' OR f.organization LIKE ? ESCAPE '\\' OR f.reference_no LIKE ? ESCAPE '\\')`
    );
    params.push(like, like, like);
  }
  if (query.portalId) {
    where.push('f.portal_id = ?');
    params.push(query.portalId);
  }
  if (query.reason) {
    where.push('f.reason = ?');
    params.push(query.reason);
  }
  if (query.wantedOnly) where.push('f.had_wanted_word = 1');
  const whereSql = where.join(' AND ');
  const limit = Math.min(200, Math.max(1, Math.floor(query.limit ?? 50)));
  const offset = Math.max(0, Math.floor(query.offset ?? 0));

  const rows = db
    .prepare(
      `SELECT f.* FROM (${WITH_PROFILE_FIT_SQL}) f WHERE ${whereSql}
       ORDER BY f.had_wanted_word DESC, COALESCE(f.fit_score, -1) DESC, f.filtered_at DESC, f.id ASC LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset) as FilteredTenderRow[];
  const total = (
    db.prepare(`SELECT COUNT(*) AS c FROM (${WITH_PROFILE_FIT_SQL}) f WHERE ${whereSql}`).get(...params) as {
      c: number;
    }
  ).c;

  const counts = db
    .prepare(
      `SELECT COUNT(*) AS total, COALESCE(SUM(f.had_wanted_word), 0) AS wanted
       FROM filtered_tenders f WHERE ${STILL_FILTERED_SQL}`
    )
    .get() as { total: number; wanted: number };
  const portals = db
    .prepare(
      `SELECT f.portal_id, COALESCE(MAX(f.portal_name), f.portal_id) AS portal_name, COUNT(*) AS count
       FROM filtered_tenders f WHERE ${STILL_FILTERED_SQL}
       GROUP BY f.portal_id ORDER BY count DESC`
    )
    .all() as { portal_id: string; portal_name: string; count: number }[];

  return {
    items: rows.map(toFilteredTender),
    total,
    summary: { total: counts.total, hadWantedWord: counts.wanted, portals }
  };
}

/** Start of today in Pakistan time (UTC+5, no daylight saving), as an ISO string. */
function pktMidnightIso(now = Date.now()): string {
  const offset = 5 * 3_600_000;
  return new Date(Math.floor((now + offset) / 86_400_000) * 86_400_000 - offset).toISOString();
}

/** Rows on the Filtered out list (tenders that are visible again are not counted), and those added today (PKT). */
export function countFilteredTenders(): { total: number; hadWantedWord: number; today: number } {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS total, COALESCE(SUM(f.had_wanted_word), 0) AS wanted,
              COALESCE(SUM(CASE WHEN datetime(f.filtered_at) >= datetime(?) THEN 1 ELSE 0 END), 0) AS today
       FROM filtered_tenders f WHERE ${STILL_FILTERED_SQL}`
    )
    .get(pktMidnightIso()) as { total: number; wanted: number; today: number };
  return { total: row.total, hadWantedWord: row.wanted, today: row.today };
}

/** Forgets the profiles' fit verdicts of listings that are no longer on the Filtered out list. */
function pruneListingVerdicts(): number {
  return db.prepare('DELETE FROM filtered_listing_fit WHERE listing_id NOT IN (SELECT id FROM filtered_tenders)').run()
    .changes;
}

/**
 * Removes rows that have run their course: closed more than FILTERED_CLOSING_GRACE_DAYS ago,
 * undated and older than FILTERED_UNDATED_RETENTION_DAYS (unless the portal listed it this
 * week), or whose tender is visible in the app again. Returns how many rows were removed.
 */
export function cleanExpiredFilteredTenders(): number {
  const removed = db
    .prepare(
      `
    DELETE FROM filtered_tenders
    WHERE (closing_date IS NOT NULL AND julianday('now') > julianday(closing_date, '+${FILTERED_CLOSING_GRACE_DAYS} days'))
       OR (closing_date IS NOT NULL AND julianday(closing_date) IS NULL
           AND julianday('now') > julianday(filtered_at, '+${FILTERED_UNDATED_RETENTION_DAYS} days'))
       OR (closing_date IS NULL
           AND julianday('now') > julianday(filtered_at, '+${FILTERED_UNDATED_RETENTION_DAYS} days')
           AND julianday('now') > julianday(last_seen_at, '+${FILTERED_UNDATED_SEEN_GRACE_DAYS} days'))
       OR (EXISTS (SELECT 1 FROM tenders t WHERE t.id = filtered_tenders.id AND COALESCE(t.ingestion_status, 'ready') = 'ready')
           AND NOT EXISTS (SELECT 1 FROM profiles p
                           WHERE NOT EXISTS (SELECT 1 FROM filtered_listing_fit x WHERE x.listing_id = filtered_tenders.id AND x.profile_id = p.id)
                             AND NOT EXISTS (SELECT 1 FROM tender_profile_state s WHERE s.tender_id = filtered_tenders.id AND s.profile_id = p.id)))
  `
    )
    .run().changes;
  // The profiles' fit verdicts go with the listing.
  pruneListingVerdicts();
  return removed;
}
