import Database from 'better-sqlite3';
import { db, ensureDataDirectories } from './connection.js';
import { type Migration, type MigrationRunResult, addColumnIfMissing, runMigrations } from './migrations.js';
import { sealLegacySecrets, sealLegacySessionFiles } from './secretCipher.js';
import { SESSIONS_DIR } from '../domain/paths.js';
import { backfillExistingTenderDocumentJobs } from './repositories/ingestJobsRepo.js';
import { reportIgnoredError } from '../../shared/errors.js';
import { runAuditCleanupOnce } from './auditCleanup.js';
import { seedDefaultDomainTracks, seedPortalHealth } from './seeders.js';
import { VAULT_AND_PROPOSAL_MIGRATIONS } from './schemaVaultMigrations.js';
export { runAuditCleanupOnce, runAuditCleanup } from './auditCleanup.js';
export { seedDefaultDomainTracks, seedPortalHealth } from './seeders.js';

export const SCHEMA_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'baseline_core_tables',
    up: database => {
      database.exec(`
        -- 1. Tenders Table
        CREATE TABLE IF NOT EXISTS tenders (
          id TEXT PRIMARY KEY,
          canonical_id TEXT NOT NULL,
          reference_no TEXT,
          title TEXT NOT NULL,
          organization TEXT NOT NULL,
          portal_id TEXT NOT NULL,
          portal_name TEXT NOT NULL,
          direct_url TEXT NOT NULL,
          secondary_sources TEXT DEFAULT '[]',
          domain_tracks TEXT NOT NULL DEFAULT '[]',
          matched_keywords TEXT NOT NULL DEFAULT '[]',
          match_score INTEGER DEFAULT 0,
          publish_date TEXT,
          closing_date TEXT,
          closing_date_formatted TEXT,
          estimated_value TEXT,
          location TEXT,
          description TEXT,
          cached_dossiers TEXT DEFAULT '[]',
          has_corrigendum INTEGER DEFAULT 0,
          pipeline_status TEXT DEFAULT 'New Opportunity',
          status_notes TEXT DEFAULT '',
          is_bookmarked INTEGER DEFAULT 0,
          viewed INTEGER DEFAULT 0,
          passed_at TEXT,
          slimmed_at TEXT,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE INDEX IF NOT EXISTS idx_tenders_canonical ON tenders(canonical_id);
        CREATE INDEX IF NOT EXISTS idx_tenders_status ON tenders(pipeline_status);
        CREATE INDEX IF NOT EXISTS idx_tenders_closing ON tenders(closing_date);

        -- 2. Corrigendum & Delta Alert Logs
        CREATE TABLE IF NOT EXISTS corrigendum_logs (
          id TEXT PRIMARY KEY,
          tender_id TEXT NOT NULL,
          change_type TEXT NOT NULL,
          previous_value TEXT,
          new_value TEXT,
          is_acknowledged INTEGER DEFAULT 0,
          detected_at TEXT DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY(tender_id) REFERENCES tenders(id) ON DELETE CASCADE
        );

        -- 3. Solo Status History Log
        CREATE TABLE IF NOT EXISTS pipeline_audit_logs (
          id TEXT PRIMARY KEY,
          tender_id TEXT NOT NULL,
          previous_status TEXT,
          new_status TEXT NOT NULL,
          notes TEXT,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY(tender_id) REFERENCES tenders(id) ON DELETE CASCADE
        );

        -- 4. Dynamic User-Configurable Domain Tracks
        CREATE TABLE IF NOT EXISTS domain_tracks (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL UNIQUE,
          positive_keywords TEXT NOT NULL,
          negative_keywords TEXT NOT NULL,
          is_active INTEGER DEFAULT 1
        );

        -- 5. Portal Operational Health & Watchdog
        CREATE TABLE IF NOT EXISTS portal_health (
          portal_id TEXT PRIMARY KEY,
          portal_name TEXT NOT NULL,
          category TEXT NOT NULL,
          tier TEXT NOT NULL,
          base_url TEXT NOT NULL,
          tenders_url TEXT NOT NULL,
          login_url TEXT,
          auth_username TEXT,
          auth_password TEXT,
          session_cookies TEXT,
          status TEXT DEFAULT 'online',
          last_scan_at TEXT,
          last_items_found INTEGER DEFAULT 0,
          consecutive_zero_yields INTEGER DEFAULT 0,
          last_error_message TEXT,
          access_mode TEXT DEFAULT 'public',
          verified_status TEXT
        );

        -- 6. App Settings (Google AI Studio API Key & Preferences)
        CREATE TABLE IF NOT EXISTS app_settings (
          key TEXT PRIMARY KEY,
          value TEXT
        );

        -- 7. Pending File Purges (Resilient lock-retry queue for Windows / GDrive)
        CREATE TABLE IF NOT EXISTS pending_file_purges (
          id TEXT PRIMARY KEY,
          folder_path TEXT NOT NULL,
          attempts INTEGER DEFAULT 0,
          last_error TEXT,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        -- 8. Deleted Tenders (Suppression list preventing scraper re-importing open manual deletes)
        CREATE TABLE IF NOT EXISTS deleted_tenders (
          id TEXT PRIMARY KEY,
          canonical_id TEXT NOT NULL,
          closing_date TEXT,
          deleted_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE INDEX IF NOT EXISTS idx_deleted_tenders_canonical ON deleted_tenders(canonical_id);

        -- 9. Document Ingest Jobs (durable retry queue for tender document downloads + extraction)
        CREATE TABLE IF NOT EXISTS document_ingest_jobs (
          id TEXT PRIMARY KEY,
          tender_id TEXT NOT NULL REFERENCES tenders(id) ON DELETE CASCADE,
          url TEXT NOT NULL,
          label TEXT,
          priority INTEGER NOT NULL DEFAULT 50,      -- lower runs first: corrigendum=10, rfp/notice=20, other=50
          attempts INTEGER NOT NULL DEFAULT 0,
          max_attempts INTEGER NOT NULL DEFAULT 3,
          status TEXT NOT NULL DEFAULT 'pending',    -- pending | processing | done | failed
          lease_until TEXT,                          -- crash recovery for 'processing'
          last_error TEXT,
          next_retry_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          UNIQUE (tender_id, url)
        );
        CREATE INDEX IF NOT EXISTS idx_ingest_jobs_due ON document_ingest_jobs(status, next_retry_at);
        CREATE INDEX IF NOT EXISTS idx_ingest_jobs_tender ON document_ingest_jobs(tender_id);

        -- 10. Deleted Portals (tracks intentionally deleted portals so restarts do not re-seed them)
        CREATE TABLE IF NOT EXISTS deleted_portals (
          portal_id TEXT PRIMARY KEY,
          deleted_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
      `);
    }
  },
  {
    version: 2,
    name: 'tenders_embeddings_bid_brief_and_portal_error_code',
    up: database => {
      addColumnIfMissing(database, 'tenders', 'result_expected_date', 'TEXT');
      addColumnIfMissing(database, 'tenders', 'embedding', 'BLOB');
      addColumnIfMissing(database, 'tenders', 'semantic_score', 'REAL DEFAULT 0');
      addColumnIfMissing(database, 'tenders', 'extracted_text', "TEXT DEFAULT ''");
      addColumnIfMissing(database, 'tenders', 'bid_brief', 'TEXT');
      addColumnIfMissing(database, 'domain_tracks', 'embedding', 'BLOB');
      addColumnIfMissing(database, 'portal_health', 'last_error_code', 'TEXT');
    }
  },
  {
    version: 3,
    name: 'ingestion_provenance_columns_and_backfills',
    up: database => {
      /**
       * Ingestion-pipeline provenance columns (docs/13-ingestion-pipeline-plan.md, Phase 1):
       *   ingestion_status    'staging' | 'ready' | 'failed_verification'  (staging rows are hidden from every read path)
       *   deadline_source     'corrigendum_doc' | 'primary_doc' | 'html_detail' | 'html_row' | 'manual' | NULL
       *   deadline_confidence 'high' | 'medium' | 'low' | NULL
       *   doc_fetch_status    'none' | 'pending' | 'partial' | 'complete' | 'failed'
       *   needs_review        1 when the operator must confirm something (e.g. a corrigendum moved the deadline earlier)
       *   review_reason       human-readable reason for needs_review
       *
       * Existing rows are backfilled only when the migration actually adds the column, so pre-versioned
       * production databases (where the pipeline already populated these columns) are never overwritten.
       */
      addColumnIfMissing(database, 'tenders', 'ingestion_status', "TEXT DEFAULT 'ready'");
      if (addColumnIfMissing(database, 'tenders', 'deadline_source', 'TEXT')) {
        database
          .prepare(
            `
          UPDATE tenders
          SET deadline_source = CASE WHEN portal_id = 'manual' THEN 'manual' ELSE 'html_row' END
          WHERE closing_date IS NOT NULL
        `
          )
          .run();
      }
      addColumnIfMissing(database, 'tenders', 'deadline_confidence', 'TEXT');
      if (addColumnIfMissing(database, 'tenders', 'doc_fetch_status', "TEXT DEFAULT 'none'")) {
        database
          .prepare(
            `
          UPDATE tenders SET doc_fetch_status = 'complete'
          WHERE cached_dossiers IS NOT NULL AND cached_dossiers != '[]'
        `
          )
          .run();
      }
      addColumnIfMissing(database, 'tenders', 'needs_review', 'INTEGER DEFAULT 0');
      addColumnIfMissing(database, 'tenders', 'review_reason', 'TEXT');
      addColumnIfMissing(database, 'tenders', 'attachment_urls', "TEXT DEFAULT '[]'");

      database.prepare('CREATE INDEX IF NOT EXISTS idx_tenders_ingestion ON tenders(ingestion_status)').run();
      backfillExistingTenderDocumentJobs(database);
    }
  },
  {
    version: 4,
    name: 'audit_fix_columns_and_reference_index',
    up: database => {
      /**
       * Columns added by the docs/16 audit fixes:
       *   tenders.reference_norm         one normalisation of reference_no for exact matching (C1)
       *   tenders.publish_date_source    'listing' | 'upload_folder' (an upload-folder date is never used for ageing, A2)
       *   deleted_tenders.reason         'user' | 'auto-expired' | 'stale' | 'no-track-match' | 'legacy' (F4)
       *   portal_health.last_success_at  last scan that completed without a connection error (B6)
       *   portal_health.pages_scanned    listing pages read in the last scan (F1)
       */
      addColumnIfMissing(database, 'tenders', 'reference_norm', 'TEXT');
      addColumnIfMissing(database, 'tenders', 'publish_date_source', 'TEXT');
      addColumnIfMissing(database, 'deleted_tenders', 'reason', "TEXT DEFAULT 'legacy'");
      addColumnIfMissing(database, 'portal_health', 'last_success_at', 'TEXT');
      addColumnIfMissing(database, 'portal_health', 'pages_scanned', 'INTEGER DEFAULT 0');
      database.prepare('CREATE INDEX IF NOT EXISTS idx_tenders_reference_norm ON tenders(reference_norm)').run();
    }
  },
  {
    version: 5,
    name: 'tenders_fts5_index_and_triggers',
    up: database => {
      /**
       * External-content SQLite FTS5 index over tenders + extracted PDF/DOCX text (`tenders_fts`).
       * Triggers keep inserts, updates, and deletes synchronized automatically regardless of write path.
       */
      database.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS tenders_fts USING fts5(
          title,
          organization,
          reference_no,
          portal_name,
          description,
          extracted_text,
          content='tenders',
          content_rowid='rowid',
          tokenize='unicode61 remove_diacritics 2'
        );

        CREATE TRIGGER IF NOT EXISTS tenders_fts_ai AFTER INSERT ON tenders BEGIN
          INSERT INTO tenders_fts(rowid, title, organization, reference_no, portal_name, description, extracted_text)
          VALUES (new.rowid, new.title, new.organization, new.reference_no, new.portal_name, new.description, new.extracted_text);
        END;

        CREATE TRIGGER IF NOT EXISTS tenders_fts_ad AFTER DELETE ON tenders BEGIN
          INSERT INTO tenders_fts(tenders_fts, rowid, title, organization, reference_no, portal_name, description, extracted_text)
          VALUES ('delete', old.rowid, old.title, old.organization, old.reference_no, old.portal_name, old.description, old.extracted_text);
        END;

        CREATE TRIGGER IF NOT EXISTS tenders_fts_au
        AFTER UPDATE OF title, organization, reference_no, portal_name, description, extracted_text ON tenders BEGIN
          INSERT INTO tenders_fts(tenders_fts, rowid, title, organization, reference_no, portal_name, description, extracted_text)
          VALUES ('delete', old.rowid, old.title, old.organization, old.reference_no, old.portal_name, old.description, old.extracted_text);
          INSERT INTO tenders_fts(rowid, title, organization, reference_no, portal_name, description, extracted_text)
          VALUES (new.rowid, new.title, new.organization, new.reference_no, new.portal_name, new.description, new.extracted_text);
        END;
      `);

      const KEY = 'migration_tenders_fts_v1_2026_11';
      const done = database.prepare('SELECT value FROM app_settings WHERE key = ?').get(KEY) as
        { value: string } | undefined;
      if (!done) {
        database.exec(`INSERT INTO tenders_fts(tenders_fts) VALUES('rebuild');`);
        database
          .prepare('INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)')
          .run(KEY, new Date().toISOString());
      }
    }
  },
  {
    version: 6,
    name: 'retire_epads_and_audit_data_cleanup',
    up: database => {
      // One-time migration: retire legacy Federal EPADS source in favor of open Federal PPRA (EPMS)
      // while preserving historical saved tenders in the tenders table.
      const EPMS_MIGRATION_KEY = 'migration_epms_ppra_2026_11';
      const migrated = database.prepare('SELECT value FROM app_settings WHERE key = ?').get(EPMS_MIGRATION_KEY) as
        { value: string } | undefined;
      if (!migrated) {
        database.prepare("DELETE FROM portal_health WHERE portal_id = 'epads'").run();
        database.prepare("INSERT OR IGNORE INTO deleted_portals (portal_id) VALUES ('epads')").run();
        database.prepare("DELETE FROM deleted_portals WHERE portal_id = 'epms_ppra'").run();
        database
          .prepare('INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)')
          .run(EPMS_MIGRATION_KEY, new Date().toISOString());
      }

      runAuditCleanupOnce(database);
    }
  },
  {
    version: 7,
    name: 'sync_tender_portal_names_and_retire_epads_tenders',
    up: database => {
      database
        .prepare(
          `
        UPDATE tenders
        SET portal_id = 'epms_ppra',
            portal_name = COALESCE(
              (SELECT portal_name FROM portal_health WHERE portal_id = 'epms_ppra'),
              'Federal PPRA (EPMS)'
            )
        WHERE portal_id = 'epads'
      `
        )
        .run();

      database
        .prepare(
          `
        UPDATE tenders
        SET portal_name = (
          SELECT ph.portal_name FROM portal_health ph WHERE ph.portal_id = tenders.portal_id
        )
        WHERE EXISTS (
          SELECT 1 FROM portal_health ph
          WHERE ph.portal_id = tenders.portal_id
            AND ph.portal_name IS NOT NULL
            AND ph.portal_name != ''
            AND ph.portal_name != tenders.portal_name
        )
      `
        )
        .run();
    }
  },
  {
    version: 8,
    name: 'add_watching_status_and_gap_report_columns',
    up: database => {
      addColumnIfMissing(database, 'tenders', 'gap_report', 'TEXT DEFAULT NULL');
    }
  },
  ...VAULT_AND_PROPOSAL_MIGRATIONS,
  {
    version: 11,
    name: 'filtered_out_tenders_list',
    up: database => {
      // Every scanned listing the keyword rules keep out of the Inbox, with the reason (docs/13 MATCH-7).
      database.exec(`
        CREATE TABLE IF NOT EXISTS filtered_tenders (
          id TEXT PRIMARY KEY,
          canonical_id TEXT NOT NULL,
          reference_no TEXT,
          title TEXT NOT NULL,
          organization TEXT,
          portal_id TEXT NOT NULL,
          portal_name TEXT,
          direct_url TEXT,
          description TEXT,
          publish_date TEXT,
          closing_date TEXT,
          estimated_value TEXT,
          location TEXT,
          attachment_urls TEXT NOT NULL DEFAULT '[]',
          reason TEXT NOT NULL,                -- no_keyword | ignore_word | documents_no_match | documents_unread | keywords_changed
          reason_detail TEXT,
          had_wanted_word INTEGER NOT NULL DEFAULT 0,
          filtered_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          last_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_filtered_tenders_order ON filtered_tenders(had_wanted_word, filtered_at);
        CREATE INDEX IF NOT EXISTS idx_filtered_tenders_closing ON filtered_tenders(closing_date);
      `);
      // Set when the operator brings a tender back from the Filtered out list; it then counts as engaged (MATCH-6).
      addColumnIfMissing(database, 'tenders', 'restored_at', 'TEXT DEFAULT NULL');
      // Tenders already hidden for want of a keyword match appear on the list from the first start.
      database
        .prepare(
          `
        INSERT OR IGNORE INTO filtered_tenders (
          id, canonical_id, reference_no, title, organization, portal_id, portal_name, direct_url, description,
          publish_date, closing_date, estimated_value, location, attachment_urls, reason
        )
        SELECT id, COALESCE(canonical_id, id), reference_no, title, organization, portal_id, portal_name, direct_url,
               substr(description, 1, 2000), publish_date, closing_date, estimated_value, location,
               COALESCE(attachment_urls, '[]'), 'no_keyword'
        FROM tenders WHERE ingestion_status = 'awaiting_scope'
      `
        )
        .run();
    }
  }
];

export const LATEST_SCHEMA_VERSION = SCHEMA_MIGRATIONS.length;

export function initDatabase(database: Database.Database = db): MigrationRunResult {
  ensureDataDirectories();
  const result = runMigrations(database, SCHEMA_MIGRATIONS);
  seedDefaultDomainTracks(database);
  seedPortalHealth(database);
  sealLegacySecrets(database);
  try {
    sealLegacySessionFiles(SESSIONS_DIR);
  } catch (err) {
    reportIgnoredError('Secrets', err);
  }
  return result;
}
