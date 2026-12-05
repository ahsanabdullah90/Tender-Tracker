import { type Migration, addColumnIfMissing } from './migrations.js';

/** Schema migrations v11 onwards: the keyword filter redesign (Filtered out list, change history, group rules). */
export const KEYWORD_MIGRATIONS: readonly Migration[] = [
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
  },
  {
    version: 12,
    name: 'keyword_change_history',
    up: database => {
      // One row per keyword change (a save, a delete, an undo or an imported set), so it can be reviewed and undone.
      database.exec(`
        CREATE TABLE IF NOT EXISTS keyword_changes (
          id TEXT PRIMARY KEY,
          changed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          source TEXT NOT NULL DEFAULT 'operator',   -- operator | undo | import
          summary TEXT NOT NULL,
          changes_json TEXT NOT NULL,                -- [{ action, trackId, trackName, before, after }]
          hidden_count INTEGER NOT NULL DEFAULT 0,
          returned_count INTEGER NOT NULL DEFAULT 0,
          undone_at TEXT DEFAULT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_keyword_changes_time ON keyword_changes(changed_at);
      `);
    }
  },
  {
    version: 13,
    name: 'keyword_group_rules_and_worth_a_look',
    up: database => {
      // Smarter group rules (docs/13 MATCH-9): a buyers list, an "only together with" list, starred
      // "always keep" words and a switch for the shared common ignore list (app setting `common_ignore_keywords`).
      addColumnIfMissing(database, 'domain_tracks', 'buyer_keywords', "TEXT NOT NULL DEFAULT '[]'");
      addColumnIfMissing(database, 'domain_tracks', 'required_keywords', "TEXT NOT NULL DEFAULT '[]'");
      addColumnIfMissing(database, 'domain_tracks', 'always_keep_keywords', "TEXT NOT NULL DEFAULT '[]'");
      addColumnIfMissing(database, 'domain_tracks', 'use_common_ignore', 'INTEGER NOT NULL DEFAULT 0');
      // The daily "worth a look" check over the Filtered out list (MATCH-10): each title is checked once.
      addColumnIfMissing(database, 'filtered_tenders', 'similarity', 'REAL DEFAULT NULL');
      addColumnIfMissing(database, 'filtered_tenders', 'worth_a_look', 'INTEGER NOT NULL DEFAULT 0');
      addColumnIfMissing(database, 'filtered_tenders', 'worth_checked_at', 'TEXT DEFAULT NULL');
    }
  }
];
