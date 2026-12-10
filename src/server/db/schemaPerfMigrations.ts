import type { Migration } from './migrations.js';
import { addColumnIfMissing } from './migrations.js';

/**
 * Schema migration v17 (Dec 2026 audit): indexes on hot foreign keys and `portal_id` (DA-3),
 * the agency-name lookup used by agency history (DA-9) and the document-job defer reason (SCR-16).
 */
export const PERF_MIGRATIONS: readonly Migration[] = [
  {
    version: 17,
    name: 'audit_indexes_agency_names_defer_reason',
    up: database => {
      database.exec(`
        CREATE INDEX IF NOT EXISTS idx_pipeline_audit_logs_tender ON pipeline_audit_logs(tender_id);
        CREATE INDEX IF NOT EXISTS idx_corrigendum_logs_tender ON corrigendum_logs(tender_id);
        CREATE INDEX IF NOT EXISTS idx_tenders_portal ON tenders(portal_id);
        CREATE INDEX IF NOT EXISTS idx_tenders_organization ON tenders(organization);
        -- One row per distinct organization string, with its normalised agency key.
        CREATE TABLE IF NOT EXISTS agency_names (
          organization TEXT PRIMARY KEY,
          norm TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_agency_names_norm ON agency_names(norm);
      `);
      // Why a document job was deferred: 'vision' (Vision budget spent), 'auto_brief' (AI window closed).
      addColumnIfMissing(database, 'document_ingest_jobs', 'defer_reason', 'TEXT DEFAULT NULL');
      // Jobs deferred before the column existed carry the reason only in their message.
      database.exec(`
        UPDATE document_ingest_jobs SET defer_reason = 'vision'
          WHERE status = 'pending' AND defer_reason IS NULL AND last_error LIKE '%Vision budget%';
        UPDATE document_ingest_jobs SET defer_reason = 'auto_brief'
          WHERE status = 'pending' AND defer_reason IS NULL AND last_error LIKE '%(Auto-Brief)%';
      `);
    }
  }
];
