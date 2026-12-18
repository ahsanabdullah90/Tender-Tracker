import { addColumnIfMissing, type Migration } from './migrations.js';

/** Schema migrations v9–v10 for Firm Vault (WS5a) and Proposal Studio (WS5b–5d). */
export const VAULT_AND_PROPOSAL_MIGRATIONS: readonly Migration[] = [
  {
    version: 9,
    name: 'firm_vault_companies_rag_cards_and_bid_teams',
    up: database => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS companies (
          id TEXT PRIMARY KEY,
          legal_name TEXT NOT NULL,
          short_name TEXT NOT NULL,
          ntn TEXT DEFAULT NULL,
          sales_tax_regs TEXT DEFAULT NULL,
          secp_no TEXT DEFAULT NULL,
          pec_pseb_regs TEXT DEFAULT NULL,
          annual_turnover_pkr TEXT DEFAULT NULL,
          authorized_signatory_name TEXT DEFAULT NULL,
          authorized_signatory_designation TEXT DEFAULT NULL,
          registered_address TEXT DEFAULT NULL,
          letterhead_path TEXT DEFAULT NULL,
          logo_path TEXT DEFAULT NULL,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS knowledge_base_items (
          id TEXT PRIMARY KEY,
          company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          doc_kind TEXT NOT NULL DEFAULT 'other',
          filename TEXT NOT NULL,
          local_path TEXT NOT NULL,
          mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
          size_bytes INTEGER NOT NULL DEFAULT 0,
          extracted_text TEXT DEFAULT '',
          chunk_count INTEGER NOT NULL DEFAULT 0,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE INDEX IF NOT EXISTS idx_kb_items_company ON knowledge_base_items(company_id);

        CREATE TABLE IF NOT EXISTS knowledge_base_chunks (
          id TEXT PRIMARY KEY,
          item_id TEXT NOT NULL REFERENCES knowledge_base_items(id) ON DELETE CASCADE,
          company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
          chunk_index INTEGER NOT NULL,
          content TEXT NOT NULL,
          embedding BLOB DEFAULT NULL,
          embedding_model TEXT DEFAULT NULL,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE INDEX IF NOT EXISTS idx_kb_chunks_item ON knowledge_base_chunks(item_id);
        CREATE INDEX IF NOT EXISTS idx_kb_chunks_company ON knowledge_base_chunks(company_id);

        CREATE TABLE IF NOT EXISTS knowledge_cards (
          id TEXT PRIMARY KEY,
          company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
          card_type TEXT NOT NULL,
          title TEXT NOT NULL,
          source_item_id TEXT DEFAULT NULL REFERENCES knowledge_base_items(id) ON DELETE SET NULL,
          verified INTEGER NOT NULL DEFAULT 0,
          valid_until TEXT DEFAULT NULL,
          fields TEXT NOT NULL DEFAULT '{}',
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE INDEX IF NOT EXISTS idx_kb_cards_company_type ON knowledge_cards(company_id, card_type);

        CREATE TABLE IF NOT EXISTS tender_bid_teams (
          tender_id TEXT NOT NULL REFERENCES tenders(id) ON DELETE CASCADE,
          company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
          role TEXT NOT NULL CHECK(role IN ('lead', 'jv_partner')),
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (tender_id, company_id)
        );
      `);
    }
  },
  {
    version: 10,
    name: 'proposal_studio_forms_drafts_and_snapshots',
    up: database => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS rfp_forms (
          id TEXT PRIMARY KEY,
          tender_id TEXT NOT NULL REFERENCES tenders(id) ON DELETE CASCADE,
          form_code TEXT NOT NULL,
          title TEXT NOT NULL,
          source_doc TEXT NOT NULL DEFAULT 'RFP',
          page_range TEXT NOT NULL DEFAULT 'Unknown',
          target_pack TEXT NOT NULL DEFAULT 'pack3_technical',
          fidelity TEXT NOT NULL DEFAULT 'rebuilt',
          status TEXT NOT NULL DEFAULT 'include',
          raw_excerpt TEXT DEFAULT NULL,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE INDEX IF NOT EXISTS idx_rfp_forms_tender ON rfp_forms(tender_id);

        CREATE TABLE IF NOT EXISTS proposal_drafts (
          id TEXT PRIMARY KEY,
          tender_id TEXT NOT NULL REFERENCES tenders(id) ON DELETE CASCADE,
          pack_type TEXT NOT NULL,
          title TEXT NOT NULL,
          version INTEGER NOT NULL DEFAULT 1,
          status TEXT NOT NULL DEFAULT 'draft',
          content_markdown TEXT NOT NULL DEFAULT '',
          outline_json TEXT DEFAULT NULL,
          outline_approved INTEGER NOT NULL DEFAULT 1,
          docx_path TEXT DEFAULT NULL,
          working_docx_path TEXT DEFAULT NULL,
          xlsx_path TEXT DEFAULT NULL,
          sha256 TEXT DEFAULT NULL,
          is_stale INTEGER NOT NULL DEFAULT 0,
          stale_reason TEXT DEFAULT NULL,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE INDEX IF NOT EXISTS idx_proposal_drafts_tender ON proposal_drafts(tender_id, pack_type);

        CREATE TABLE IF NOT EXISTS proposal_snapshots (
          id TEXT PRIMARY KEY,
          tender_id TEXT NOT NULL REFERENCES tenders(id) ON DELETE CASCADE,
          submitted_at TEXT DEFAULT CURRENT_TIMESTAMP,
          files_json TEXT NOT NULL DEFAULT '[]'
        );

        CREATE INDEX IF NOT EXISTS idx_proposal_snapshots_tender ON proposal_snapshots(tender_id);
      `);
    }
  }
];

/** Schema migration v27: Company roles, entity types, and dynamic registrations on `companies`. */
export const COMPANY_ROLE_MIGRATIONS: readonly Migration[] = [
  {
    version: 27,
    name: 'company_roles_and_registrations',
    up: database => {
      addColumnIfMissing(database, 'companies', 'firm_role', "TEXT DEFAULT 'own_primary'");
      addColumnIfMissing(database, 'companies', 'entity_type', 'TEXT DEFAULT NULL');
      addColumnIfMissing(database, 'companies', 'registrations_json', "TEXT NOT NULL DEFAULT '[]'");
    }
  }
];
