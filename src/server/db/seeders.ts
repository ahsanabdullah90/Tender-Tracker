import Database from 'better-sqlite3';
import { db } from './connection.js';
import { sanitizeOriginUrl } from '../../shared/documentUtils.js';
import { PORTAL_DEFINITIONS } from '../domain/portalList.js';
import { reportIgnoredError } from '../../shared/errors.js';
import type { PortalHealthRow } from './rowTypes.js';

/** Idempotent seeders for default domain tracks and the portal health catalogue. */

export function seedDefaultDomainTracks(database: Database.Database = db): void {
  const count = (database.prepare('SELECT COUNT(*) as count FROM domain_tracks').get() as { count: number }).count;
  if (count > 0) return;
  const userCleared = database
    .prepare("SELECT value FROM app_settings WHERE key = 'domain_tracks_user_cleared'")
    .get() as { value: string } | undefined;
  if (userCleared?.value === '1') return;

  const defaultTracks = [
    {
      id: 'track-construction',
      name: 'Construction & Civil Works',
      positive: [
        'construction',
        'civil works',
        'renovation',
        'rehabilitation',
        'infrastructure',
        'masonry',
        'building repair',
        'prefabricated',
        'asphalt',
        'earthwork'
      ],
      negative: ['software', 'janitorial']
    },
    {
      id: 'track-solar',
      name: 'Solar & Clean Energy',
      positive: [
        'solar',
        'solarization',
        'pv system',
        'photovoltaic',
        'inverter',
        'net metering',
        'clean energy',
        'hybrid solar',
        'solar panels',
        'battery bank'
      ],
      negative: ['solar geyser repair']
    },
    {
      id: 'track-education',
      name: 'Education & Learning',
      positive: [
        'education',
        'curriculum',
        'textbooks',
        'learning material',
        'school supplies',
        'classroom',
        'literacy',
        'edtech',
        'teacher training',
        'scholarships'
      ],
      negative: []
    },
    {
      id: 'track-tvet',
      name: 'Vocational Training (TVET)',
      positive: [
        'tvet',
        'vocational',
        'skill development',
        'technical training',
        'capacity building',
        'youth skills',
        'apprenticeship',
        'employability',
        'vocational courses',
        'training service provider',
        'skills for',
        'tool kits'
      ],
      negative: []
    },
    {
      id: 'track-stationery',
      name: 'Stationery & Office Supplies',
      positive: [
        'stationery',
        'office supplies',
        'printing',
        'paper rim',
        'toner',
        'cartridge',
        'office equipment',
        'consumables',
        'it consumables',
        'photocopier'
      ],
      negative: []
    },
    {
      id: 'track-media',
      name: 'Media, Documentaries & Communications',
      positive: [
        'documentary',
        'media production',
        'video production',
        'digital communications',
        'animation',
        'short film',
        'advocacy campaign',
        'awareness campaign',
        'public relations',
        'audio visual',
        'event management'
      ],
      negative: ['cctv', 'surveillance camera', 'security camera']
    }
  ];

  const insertStmt = database.prepare(`
    INSERT INTO domain_tracks (id, name, positive_keywords, negative_keywords, is_active)
    VALUES (?, ?, ?, ?, 1)
  `);

  const insertMany = database.transaction((tracks: typeof defaultTracks) => {
    for (const t of tracks) {
      insertStmt.run(t.id, t.name, JSON.stringify(t.positive), JSON.stringify(t.negative));
    }
  });

  insertMany(defaultTracks);
}

export function seedPortalHealth(database: Database.Database = db): void {
  const deletedRows = (database.prepare('SELECT portal_id FROM deleted_portals').all() || []) as {
    portal_id: string;
  }[];
  const deletedSet = new Set(deletedRows.map(r => r.portal_id));
  const activeDefinitions = PORTAL_DEFINITIONS.filter(p => !deletedSet.has(p.id));

  // INSERT OR IGNORE so user edits to URLs, access modes, tiers, and statuses are NEVER overwritten on reboot
  const insertStmt = database.prepare(`
    INSERT OR IGNORE INTO portal_health (
      portal_id, portal_name, category, tier, base_url, tenders_url, login_url,
      status, last_items_found, consecutive_zero_yields, access_mode, verified_status
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)
  `);

  const insertMany = database.transaction((portals: typeof PORTAL_DEFINITIONS) => {
    for (const p of portals) {
      const initialStatus =
        p.accessMode === 'login_required'
          ? 'hitl_required'
          : p.accessMode === 'offline_broken'
            ? 'error'
            : p.accessMode === 'cloudflare'
              ? 'hitl_required'
              : 'online';
      insertStmt.run(
        p.id,
        p.name,
        p.category,
        p.tier,
        p.baseUrl,
        p.tendersUrl,
        p.loginUrl || null,
        initialStatus,
        p.accessMode,
        p.verifiedStatus
      );

      // Heal legacy DB records where a portal was previously flagged as offline_broken due to host TLS errors,
      // but our SSL-tolerant agent now supports it as public:
      if (p.accessMode === 'public') {
        try {
          database
            .prepare(
              `
            UPDATE portal_health
            SET access_mode = 'public',
                verified_status = ?,
                status = 'online',
                last_error_message = NULL
            WHERE portal_id = ? AND access_mode = 'offline_broken' AND (verified_status LIKE '%TLS%' OR verified_status LIKE '%certificate%')
          `
            )
            .run(p.verifiedStatus, p.id);
        } catch (err) {
          reportIgnoredError('Migration', err);
        }
      }

      // If loginUrl is defined in PORTAL_DEFINITIONS and not set in DB, populate it
      if (p.loginUrl) {
        try {
          database
            .prepare(
              "UPDATE portal_health SET login_url = ? WHERE portal_id = ? AND (login_url IS NULL OR login_url = '')"
            )
            .run(p.loginUrl, p.id);
        } catch (err) {
          reportIgnoredError('Migration', err);
        }
      }

      // Repair any corrupted base_url (e.g. containing a file path) or root-downgraded auto-healed tenders_url
      try {
        const dbRow = database
          .prepare(
            'SELECT base_url, tenders_url, verified_status, access_mode, tier, category FROM portal_health WHERE portal_id = ?'
          )
          .get(p.id) as
          | Pick<PortalHealthRow, 'base_url' | 'tenders_url' | 'verified_status' | 'access_mode' | 'tier' | 'category'>
          | undefined;
        if (dbRow) {
          const cleanBase = sanitizeOriginUrl(dbRow.base_url, p.baseUrl);
          if (cleanBase && cleanBase !== dbRow.base_url) {
            database.prepare('UPDATE portal_health SET base_url = ? WHERE portal_id = ?').run(cleanBase, p.id);
          }

          // If a previous auto-heal downgraded a specific path (like /ActiveTenders.aspx) to a bare root "/", restore canonical tendersUrl
          const defPath = new URL(p.tendersUrl).pathname;
          const dbPath = new URL(dbRow.tenders_url).pathname;
          if (
            defPath &&
            defPath !== '/' &&
            (dbPath === '/' || dbPath === '') &&
            String(dbRow.verified_status || '').startsWith('Auto-healed')
          ) {
            database
              .prepare(
                'UPDATE portal_health SET base_url = ?, tenders_url = ?, verified_status = ? WHERE portal_id = ?'
              )
              .run(p.baseUrl, p.tendersUrl, p.verifiedStatus, p.id);
          }

          // Rule 7 sync: upgrade known dead legacy domains to canonical definitions from PORTAL_DEFINITIONS
          if (p.id === 'sppra' && String(dbRow.tenders_url).includes('e.pprasindh.gov.pk')) {
            database
              .prepare(
                'UPDATE portal_health SET base_url = ?, tenders_url = ?, verified_status = ? WHERE portal_id = ?'
              )
              .run(p.baseUrl, p.tendersUrl, p.verifiedStatus, p.id);
          }
          if (p.id === 'adb' && String(dbRow.tenders_url) === 'https://www.adb.org/projects/tenders?country=PAK') {
            database
              .prepare(
                `UPDATE portal_health
                 SET tenders_url = ?,
                     verified_status = ?,
                     status = CASE WHEN status = 'selector_broken' THEN 'hitl_required' ELSE status END,
                     consecutive_zero_yields = CASE WHEN status = 'selector_broken' THEN 0 ELSE consecutive_zero_yields END,
                     last_error_code = CASE WHEN status = 'selector_broken' THEN NULL ELSE last_error_code END,
                     last_error_message = CASE WHEN status = 'selector_broken' THEN NULL ELSE last_error_message END
                 WHERE portal_id = ?`
              )
              .run(p.tendersUrl, p.verifiedStatus, p.id);
          }
          if (
            p.id === 'kppra' &&
            (String(dbRow.tenders_url).includes('kp.eprocure.gov.pk') ||
              dbRow.tenders_url !== p.tendersUrl ||
              dbRow.access_mode === 'offline_broken' ||
              dbRow.tier !== p.tier)
          ) {
            database
              .prepare(
                "UPDATE portal_health SET portal_name = ?, tier = ?, base_url = ?, tenders_url = ?, access_mode = ?, status = 'online', verified_status = ?, last_error_message = NULL, last_error_code = NULL WHERE portal_id = ?"
              )
              .run(p.name, p.tier, p.baseUrl, p.tendersUrl, p.accessMode, p.verifiedStatus, p.id);
          }
          if (
            p.id === 'punjab_eproc' &&
            (String(dbRow.base_url).startsWith('http://') ||
              String(dbRow.base_url).includes('ppra.punjab.gov.pk') ||
              String(dbRow.tenders_url).startsWith('http://'))
          ) {
            database
              .prepare('UPDATE portal_health SET base_url = ?, tenders_url = ? WHERE portal_id = ?')
              .run(p.baseUrl, p.tendersUrl, p.id);
          }
          if (
            p.id === 'gilgit' &&
            (String(dbRow.tenders_url).includes('gilgitbaltistan.gov.pk') ||
              dbRow.tenders_url !== p.tendersUrl ||
              dbRow.access_mode !== p.accessMode ||
              dbRow.category !== p.category)
          ) {
            database
              .prepare(
                "UPDATE portal_health SET portal_name = ?, category = ?, base_url = ?, tenders_url = ?, access_mode = ?, status = 'online', verified_status = ?, last_error_message = NULL, last_error_code = NULL WHERE portal_id = ?"
              )
              .run(p.name, p.category, p.baseUrl, p.tendersUrl, p.accessMode, p.verifiedStatus, p.id);
          }
        }
      } catch (err) {
        reportIgnoredError('Migration', err);
      }
    }
  });

  insertMany(activeDefinitions);
}
