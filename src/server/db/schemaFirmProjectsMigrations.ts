import type { Migration } from './migrations.js';

/**
 * Schema migration (V1, projects register): the `firm_projects` table. One row is one past project of one
 * company, confirmed by the operator. Additive: nothing is copied from the existing project cards; the operator
 * confirms each suggested record by hand. The table hangs off `company_id` like the other Vault tables.
 */
export const FIRM_PROJECT_MIGRATIONS: readonly Migration[] = [
  {
    version: 33,
    name: 'firm_projects_register',
    up: database => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS firm_projects (
          id TEXT PRIMARY KEY,
          company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          client TEXT DEFAULT NULL,
          funder TEXT DEFAULT NULL,
          sector TEXT DEFAULT NULL,
          province TEXT DEFAULT NULL,
          value_pkr INTEGER DEFAULT NULL,
          start_date TEXT DEFAULT NULL,
          end_date TEXT DEFAULT NULL,
          role TEXT NOT NULL DEFAULT 'lead' CHECK(role IN ('lead', 'jv_partner', 'subconsultant')),
          jv_share_pct REAL DEFAULT NULL,
          reference_no TEXT DEFAULT NULL,
          description TEXT DEFAULT NULL,
          certificate_item_id TEXT DEFAULT NULL REFERENCES knowledge_base_items(id) ON DELETE SET NULL,
          source_card_id TEXT DEFAULT NULL REFERENCES knowledge_cards(id) ON DELETE SET NULL,
          confirmed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_firm_projects_company ON firm_projects(company_id);
        -- A card becomes at most one record: confirming it twice never makes a duplicate.
        CREATE UNIQUE INDEX IF NOT EXISTS idx_firm_projects_source_card
          ON firm_projects(source_card_id) WHERE source_card_id IS NOT NULL;
      `);
    }
  }
];
