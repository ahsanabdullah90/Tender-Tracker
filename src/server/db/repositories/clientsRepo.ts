import { db } from '../connection.js';
import { currentProfileId } from '../profileContext.js';
import { getProfileSetting, setProfileSetting } from './appSettingsRepo.js';
import { syncAgencyNames } from './agencyHistoryRepo.js';
import {
  clientCoverage,
  clampQuietDays,
  isClientQuiet,
  normalizeAgencyName,
  DEFAULT_CLIENT_QUIET_DAYS
} from '../../domain/clients.js';
import type { Client, ClientSource, FoundViaAnswer, FoundViaPrompt } from '../../../shared/clientTypes.js';

/**
 * Client list (EX-4a), per profile: the organisations that issue the tenders the operator tracks, where each is
 * found (a portal, its own site or the newspaper) and which have gone quiet. Names only, no figures.
 */

const TRACKED_SQL = `('Under Review','Planned','Preparing Bid','Submitted','Won','Lost','Cancelled')`;
const QUIET_DAYS_SETTING = 'client_quiet_days';
const NOT_NAMED = 'Not Specified';

interface ClientRow {
  id: number;
  name: string;
  name_key: string;
  newspaper_only: number;
  updated_at: string | null;
}
interface SourceRow {
  id: number;
  client_id: number;
  kind: 'portal' | 'own_site';
  portal_id: string | null;
  url: string | null;
  confirmed: number;
}

const toMs = (s: string | null | undefined): number => {
  if (!s) return NaN;
  return Date.parse(s.includes('T') ? s : `${s.replace(' ', 'T')}Z`);
};

export function getClientQuietDays(): number {
  const raw = getProfileSetting(QUIET_DAYS_SETTING);
  return raw ? clampQuietDays(raw) : DEFAULT_CLIENT_QUIET_DAYS;
}

export function setClientQuietDays(days: number): number {
  const clamped = clampQuietDays(days);
  setProfileSetting(QUIET_DAYS_SETTING, String(clamped));
  return clamped;
}

/** Marks a client as changed by the operator, so OneDrive sync counts the change. */
function touchClient(id: number): void {
  db.prepare('UPDATE clients SET updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(id);
}

/**
 * Adds every organisation that was ever tracked, submitted or dropped after tracking (in this profile) to the
 * list, and pre-fills each unreviewed client's sources with the portals its tenders were found on (unconfirmed).
 * The decision log keeps the organisation of a tender that has since been deleted. Safe to call again: it only
 * adds, and a removed client stays removed. Returns the number of new clients.
 */
export function seedClients(): number {
  const profileId = currentProfileId();
  syncAgencyNames();
  const orgs = db
    .prepare(
      `SELECT organization FROM tenders_ps
       WHERE organization IS NOT NULL AND TRIM(organization) NOT IN ('', @none) AND pipeline_status IN ${TRACKED_SQL}
       UNION
       SELECT organization FROM triage_decisions
       WHERE organization IS NOT NULL AND TRIM(organization) NOT IN ('', @none) AND profile_id = @profile
         AND undone_at IS NULL AND decision IN ('track', 'drop')`
    )
    .all({ none: NOT_NAMED, profile: profileId }) as { organization: string }[];
  const insert = db.prepare('INSERT OR IGNORE INTO clients (profile_id, name, name_key) VALUES (?, ?, ?)');
  let added = 0;
  db.transaction(() => {
    for (const { organization } of orgs) {
      const key = normalizeAgencyName(organization);
      if (key) added += insert.run(profileId, organization.trim(), key).changes;
    }
    // Suggested sources: where this client's tenders were actually found.
    db.prepare(
      `INSERT OR IGNORE INTO client_sources (client_id, kind, portal_id, confirmed)
       SELECT DISTINCT c.id, 'portal', t.portal_id, 0
       FROM clients c
       JOIN agency_names a ON a.norm = c.name_key
       JOIN tenders_ps t ON t.organization = a.organization
       JOIN portal_health ph ON ph.portal_id = t.portal_id
       WHERE c.profile_id = ? AND c.removed = 0 AND c.newspaper_only = 0 AND c.sources_reviewed = 0 AND t.portal_id != 'manual'`
    ).run(profileId);
    liftNewspaperMarks(profileId);
  })();
  return added;
}

/**
 * A portal that sends a "newspaper only" client's tender after the mark was made disproves it: the mark is
 * lifted and that portal is suggested, so the client can be confirmed and watched again.
 */
function liftNewspaperMarks(profileId: string): void {
  const arrived = db
    .prepare(
      `SELECT DISTINCT c.id AS id, t.portal_id AS portal
       FROM clients c
       JOIN agency_names a ON a.norm = c.name_key
       JOIN tenders_ps t ON t.organization = a.organization
       JOIN portal_health ph ON ph.portal_id = t.portal_id
       WHERE c.profile_id = ? AND c.removed = 0 AND c.newspaper_only = 1 AND t.portal_id != 'manual'
         AND julianday(t.created_at) > julianday(c.updated_at)`
    )
    .all(profileId) as { id: number; portal: string }[];
  for (const r of arrived) {
    db.prepare(
      `INSERT OR IGNORE INTO client_sources (client_id, kind, portal_id, confirmed) VALUES (?, 'portal', ?, 0)`
    ).run(r.id, r.portal);
    db.prepare('UPDATE clients SET newspaper_only = 0 WHERE id = ?').run(r.id);
  }
}

/**
 * Listings per client key: tenders in this profile and filtered-out listings, with the newest first-seen time.
 * A tender typed in by hand counts as a tender but not as hearing from the client: no source sent it.
 */
function listingStats(): Map<string, { count: number; lastMs: number; lastAt: string | null }> {
  const stats = new Map<string, { count: number; lastMs: number; lastAt: string | null }>();
  const add = (org: string, n: number, at: string | null) => {
    const key = normalizeAgencyName(org);
    if (!key) return;
    const s = stats.get(key) ?? { count: 0, lastMs: -Infinity, lastAt: null };
    s.count += n;
    const ms = toMs(at);
    if (Number.isFinite(ms) && ms > s.lastMs) {
      s.lastMs = ms;
      s.lastAt = at;
    }
    stats.set(key, s);
  };
  for (const r of db
    .prepare(
      `SELECT organization, COUNT(*) AS n, MAX(CASE WHEN portal_id != 'manual' THEN created_at END) AS last
       FROM tenders_ps WHERE organization IS NOT NULL GROUP BY organization`
    )
    .all() as { organization: string; n: number; last: string | null }[])
    add(r.organization, r.n, r.last);
  for (const r of db
    .prepare(
      `SELECT organization, MAX(filtered_at) AS last FROM filtered_tenders
       WHERE organization IS NOT NULL GROUP BY organization`
    )
    .all() as { organization: string; last: string | null }[])
    add(r.organization, 0, r.last);
  return stats;
}

export function listClients(nowMs: number = Date.now()): Client[] {
  const profileId = currentProfileId();
  const clients = db
    .prepare(
      'SELECT id, name, name_key, newspaper_only, updated_at FROM clients WHERE profile_id = ? AND removed = 0 ORDER BY name COLLATE NOCASE'
    )
    .all(profileId) as ClientRow[];
  const sources = db
    .prepare(
      `SELECT s.id, s.client_id, s.kind, s.portal_id, s.url, s.confirmed FROM client_sources s
       JOIN clients c ON c.id = s.client_id WHERE c.profile_id = ? ORDER BY s.id`
    )
    .all(profileId) as SourceRow[];
  const byClient = new Map<number, ClientSource[]>();
  for (const s of sources) {
    const list = byClient.get(s.client_id) ?? [];
    list.push({ id: s.id, kind: s.kind, portal_id: s.portal_id, url: s.url, confirmed: Boolean(s.confirmed) });
    byClient.set(s.client_id, list);
  }
  const stats = listingStats();
  const quietDays = getClientQuietDays();
  return clients.map(c => {
    const own = byClient.get(c.id) ?? [];
    const confirmed = own.filter(s => s.confirmed).length;
    const stat = stats.get(c.name_key);
    const newspaperOnly = Boolean(c.newspaper_only);
    const lastSeenAt = stat?.lastAt ?? null;
    return {
      id: c.id,
      name: c.name,
      newspaperOnly,
      coverage: clientCoverage({
        newspaperOnly,
        confirmedSources: confirmed,
        suggestedSources: own.length - confirmed
      }),
      sources: own,
      tenderCount: stat?.count ?? 0,
      lastSeenAt,
      quiet: isClientQuiet(
        { newspaperOnly, confirmedSources: confirmed, lastSeenAt, confirmedAt: c.updated_at },
        quietDays,
        nowMs
      )
    };
  });
}

export interface ClientSourceInput {
  kind: 'portal' | 'own_site';
  portal_id?: string | null;
  url?: string | null;
}

function sourceKey(s: ClientSourceInput): { portal: string | null; url: string | null } {
  return s.kind === 'portal' ? { portal: s.portal_id ?? null, url: null } : { portal: null, url: s.url ?? null };
}

/** Saves the operator's answer for one client: its sources (all confirmed) and whether it is newspaper only. */
export function updateClient(id: number, input: { newspaperOnly: boolean; sources: ClientSourceInput[] }): boolean {
  if (!ownClient(id)) return false;
  const insert = db.prepare(
    'INSERT OR IGNORE INTO client_sources (client_id, kind, portal_id, url, confirmed) VALUES (?, ?, ?, ?, 1)'
  );
  db.transaction(() => {
    db.prepare('DELETE FROM client_sources WHERE client_id = ?').run(id);
    for (const s of input.sources) {
      const k = sourceKey(s);
      if (k.portal || k.url) insert.run(id, s.kind, k.portal, k.url);
    }
    db.prepare('UPDATE clients SET newspaper_only = ?, sources_reviewed = 1 WHERE id = ?').run(
      input.newspaperOnly ? 1 : 0,
      id
    );
    touchClient(id);
  })();
  return true;
}

function ownClient(id: number): boolean {
  return Boolean(
    db.prepare('SELECT 1 FROM clients WHERE id = ? AND profile_id = ? AND removed = 0').get(id, currentProfileId())
  );
}

/**
 * Takes a client off the list (its tenders stay). Seeding does not add it back; if an answer about one of its
 * tenders brings it back, it returns with the sources it had.
 */
export function removeClient(id: number): boolean {
  if (!ownClient(id)) return false;
  db.transaction(() => {
    db.prepare('UPDATE clients SET removed = 1 WHERE id = ?').run(id);
    touchClient(id);
  })();
  return true;
}

/** Confirms the suggested sources of every client that has no confirmed one yet. Returns how many clients. */
export function confirmSuggestedSources(): number {
  const profileId = currentProfileId();
  const ids = (
    db
      .prepare(
        `SELECT c.id FROM clients c WHERE c.profile_id = ? AND c.removed = 0 AND c.newspaper_only = 0
           AND EXISTS (SELECT 1 FROM client_sources s WHERE s.client_id = c.id)
           AND NOT EXISTS (SELECT 1 FROM client_sources s WHERE s.client_id = c.id AND s.confirmed = 1)`
      )
      .all(profileId) as { id: number }[]
  ).map(r => r.id);
  db.transaction(() => {
    for (const id of ids) {
      db.prepare('UPDATE client_sources SET confirmed = 1 WHERE client_id = ?').run(id);
      db.prepare('UPDATE clients SET sources_reviewed = 1 WHERE id = ?').run(id);
      touchClient(id);
    }
  })();
  return ids.length;
}

/** Duplicate merge: each profile's found-via answer moves to the kept copy, unless that copy has its own. */
export function moveFoundVia(winnerId: string, duplicateId: string): void {
  db.prepare('UPDATE OR IGNORE tender_found_via SET tender_id = ? WHERE tender_id = ?').run(winnerId, duplicateId);
}

function ensureClientForTender(tenderId: string): number | null {
  const t = db.prepare('SELECT organization FROM tenders_ps WHERE id = ?').get(tenderId) as
    { organization: string | null } | undefined;
  const key = normalizeAgencyName(t?.organization);
  if (!t?.organization || !key || t.organization === NOT_NAMED) return null;
  const profileId = currentProfileId();
  db.prepare('INSERT OR IGNORE INTO clients (profile_id, name, name_key) VALUES (?, ?, ?)').run(
    profileId,
    t.organization.trim(),
    key
  );
  const row = db.prepare('SELECT id FROM clients WHERE profile_id = ? AND name_key = ?').get(profileId, key) as
    { id: number } | undefined;
  return row?.id ?? null;
}

/**
 * The "where did you find it?" answer for one tender (the miss log). It also teaches the client list: a portal
 * or an own-site URL becomes a confirmed source, and "newspaper" marks a client that has no other source yet.
 * Returns false when this profile does not hold the tender.
 */
export function saveFoundVia(
  tenderId: string,
  input: { answer: FoundViaAnswer; portalId?: string | null; url?: string | null; note?: string | null }
): boolean {
  const profileId = currentProfileId();
  const held = db
    .prepare('SELECT 1 FROM tender_profile_state WHERE tender_id = ? AND profile_id = ?')
    .get(tenderId, profileId);
  if (!held) return false;
  db.transaction(() => {
    db.prepare(
      `INSERT INTO tender_found_via (tender_id, profile_id, answer, portal_id, url, note) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(tender_id, profile_id) DO UPDATE SET answer = excluded.answer, portal_id = excluded.portal_id,
         url = excluded.url, note = excluded.note, created_at = CURRENT_TIMESTAMP`
    ).run(
      tenderId,
      profileId,
      input.answer,
      input.portalId ?? null,
      input.url ?? null,
      input.note?.slice(0, 500) ?? null
    );
    const clientId = ensureClientForTender(tenderId);
    if (!clientId) return;
    // The operator is telling us about this client, so a removed one comes back.
    db.prepare('UPDATE clients SET removed = 0 WHERE id = ?').run(clientId);
    // A first confirmation starts the quiet clock; a later answer about the client must not restart it.
    // (OneDrive sync counts the answer itself.)
    const confirmedBefore = db.prepare('SELECT 1 FROM client_sources WHERE client_id = ? AND confirmed = 1');
    if (!confirmedBefore.get(clientId)) touchClient(clientId);
    if ((input.answer === 'portal' && input.portalId) || (input.answer === 'own_site' && input.url)) {
      db.prepare('UPDATE clients SET newspaper_only = 0 WHERE id = ?').run(clientId);
    }
    if (input.answer === 'portal' && input.portalId) {
      db.prepare(
        `INSERT OR IGNORE INTO client_sources (client_id, kind, portal_id, confirmed) VALUES (?, 'portal', ?, 0)`
      ).run(clientId, input.portalId);
      db.prepare(
        `UPDATE client_sources SET confirmed = 1 WHERE client_id = ? AND kind = 'portal' AND portal_id = ?`
      ).run(clientId, input.portalId);
    } else if (input.answer === 'own_site' && input.url) {
      db.prepare(
        `INSERT OR IGNORE INTO client_sources (client_id, kind, url, confirmed) VALUES (?, 'own_site', ?, 0)`
      ).run(clientId, input.url);
      db.prepare(`UPDATE client_sources SET confirmed = 1 WHERE client_id = ? AND kind = 'own_site' AND url = ?`).run(
        clientId,
        input.url
      );
    } else if (input.answer === 'newspaper') {
      db.prepare(
        `UPDATE clients SET newspaper_only = 1 WHERE id = ?
           AND NOT EXISTS (SELECT 1 FROM client_sources WHERE client_id = clients.id)`
      ).run(clientId);
    }
  })();
  return true;
}

/**
 * The prompts to show: tracked tenders with no answer yet that were added by hand, or whose client has no source at
 * all. A tender a scan found needs no question: the app knows where it came from.
 */
export function listFoundViaPrompts(clients: readonly Client[] = listClients()): FoundViaPrompt[] {
  const byKey = new Map(clients.map(c => [normalizeAgencyName(c.name), c]));
  if (byKey.size === 0) return [];
  const rows = db
    .prepare(
      `SELECT t.id, t.title, t.organization, t.portal_id FROM tenders_ps t
       WHERE t.pipeline_status IN ${TRACKED_SQL} AND t.organization IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM tender_found_via f WHERE f.tender_id = t.id AND f.profile_id = ?)
       ORDER BY t.updated_at DESC`
    )
    .all(currentProfileId()) as { id: string; title: string; organization: string; portal_id: string }[];
  const prompts: FoundViaPrompt[] = [];
  for (const r of rows) {
    const c = byKey.get(normalizeAgencyName(r.organization));
    if (c && (r.portal_id === 'manual' || c.coverage === 'missing'))
      prompts.push({ tender_id: r.id, title: r.title, client_id: c.id, client: c.name });
  }
  return prompts;
}
