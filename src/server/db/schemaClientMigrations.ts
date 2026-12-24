import type { Migration } from './migrations.js';

/** Schema migration v41 (EX-4a): the per-profile client list, its sources and the "where did you find it?" log. */
export const CLIENT_MIGRATIONS: readonly Migration[] = [
  {
    version: 41,
    name: 'client_list',
    up: database => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS clients (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          profile_id TEXT NOT NULL,
          name TEXT NOT NULL,
          name_key TEXT NOT NULL,
          newspaper_only INTEGER NOT NULL DEFAULT 0,
          sources_reviewed INTEGER NOT NULL DEFAULT 0,
          removed INTEGER NOT NULL DEFAULT 0,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT,
          UNIQUE (profile_id, name_key)
        );
        CREATE TABLE IF NOT EXISTS client_sources (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          client_id INTEGER NOT NULL,
          kind TEXT NOT NULL,
          portal_id TEXT,
          url TEXT,
          confirmed INTEGER NOT NULL DEFAULT 0,
          FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_client_sources_unique
          ON client_sources(client_id, kind, COALESCE(portal_id, ''), COALESCE(url, ''));
        CREATE TABLE IF NOT EXISTS tender_found_via (
          tender_id TEXT NOT NULL,
          profile_id TEXT NOT NULL,
          answer TEXT NOT NULL,
          portal_id TEXT,
          url TEXT,
          note TEXT,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (tender_id, profile_id),
          FOREIGN KEY (tender_id) REFERENCES tenders(id) ON DELETE CASCADE
        );
      `);
    }
  }
];
