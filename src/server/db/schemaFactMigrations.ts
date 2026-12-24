import { addColumnIfMissing, type Migration } from './migrations.js';

/**
 * Schema migration for EX-1a: the fact register (`firm_facts`) and marking bands on the compliance matrix. Additive
 * only: no existing row changes. A fact belongs to a company (and so to the profiles that can see that company), and
 * one company has one row per fact key, unit and period, so a figure cannot be recorded as two numbers.
 */
export const FACT_REGISTER_MIGRATIONS: readonly Migration[] = [
  {
    version: 42,
    name: 'fact_register_and_marking_bands',
    up: database => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS firm_facts (
          id TEXT PRIMARY KEY,
          company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
          fact_key TEXT NOT NULL,
          label TEXT NOT NULL,
          value_number REAL DEFAULT NULL,
          value_text TEXT DEFAULT NULL,
          unit TEXT NOT NULL DEFAULT 'none',
          period_start TEXT DEFAULT NULL,
          period_end TEXT DEFAULT NULL,
          completion TEXT NOT NULL DEFAULT 'not_applicable' CHECK(completion IN ('completed', 'ongoing', 'not_applicable')),
          proof_item_id TEXT DEFAULT NULL REFERENCES knowledge_base_items(id) ON DELETE SET NULL,
          proof_page TEXT DEFAULT NULL,
          confirmed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_firm_facts_one_value
          ON firm_facts(company_id, fact_key, unit, COALESCE(period_start, ''), COALESCE(period_end, ''));
      `);
      addColumnIfMissing(database, 'tender_requirements', 'scoring', 'TEXT DEFAULT NULL');
      addColumnIfMissing(database, 'tender_requirements', 'bands_json', "TEXT NOT NULL DEFAULT '[]'");
      // Set when the operator typed the scoring or bands, so a later reading of the RFP never overwrites them.
      addColumnIfMissing(database, 'tender_requirements', 'scoring_by_hand', 'INTEGER NOT NULL DEFAULT 0');
    }
  }
];
