import type { Migration } from './migrations.js';

/** Schema migration for the Firm Vault personnel database and per-tender key positions (V2). Additive only. */
export const PERSONNEL_MIGRATIONS: readonly Migration[] = [
  {
    version: 31,
    name: 'firm_personnel_roles_and_tender_key_positions',
    up: database => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS firm_personnel (
          id TEXT PRIMARY KEY,
          company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
          full_name TEXT NOT NULL,
          degrees_json TEXT NOT NULL DEFAULT '[]',
          total_years REAL DEFAULT NULL,
          languages_json TEXT NOT NULL DEFAULT '[]',
          availability TEXT NOT NULL DEFAULT 'available' CHECK(availability IN ('available', 'partly', 'unavailable')),
          cv_item_id TEXT DEFAULT NULL REFERENCES knowledge_base_items(id) ON DELETE SET NULL,
          source_card_id TEXT DEFAULT NULL REFERENCES knowledge_cards(id) ON DELETE SET NULL,
          confirmed INTEGER NOT NULL DEFAULT 0,
          notes TEXT NOT NULL DEFAULT '',
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE INDEX IF NOT EXISTS idx_firm_personnel_company ON firm_personnel(company_id);

        CREATE TABLE IF NOT EXISTS firm_personnel_roles (
          id TEXT PRIMARY KEY,
          personnel_id TEXT NOT NULL REFERENCES firm_personnel(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          organization TEXT NOT NULL DEFAULT '',
          project TEXT NOT NULL DEFAULT '',
          start_date TEXT DEFAULT NULL,
          end_date TEXT DEFAULT NULL,
          sort_order INTEGER NOT NULL DEFAULT 0
        );

        CREATE INDEX IF NOT EXISTS idx_firm_personnel_roles_person ON firm_personnel_roles(personnel_id);

        CREATE TABLE IF NOT EXISTS tender_key_positions (
          tender_id TEXT PRIMARY KEY REFERENCES tenders(id) ON DELETE CASCADE,
          positions_json TEXT NOT NULL DEFAULT '[]',
          source TEXT NOT NULL DEFAULT 'manual' CHECK(source IN ('ai', 'manual')),
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
      `);
    }
  }
];
