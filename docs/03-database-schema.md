# 03. Database Schema

**Contents**

- [Storage Architecture](#storage-architecture)
  - [Performance Pragmas](#performance-pragmas)
  - [Versioned SQLite Migration Engine (`src/server/db/migrations.ts` & `src/server/db/schema.ts`)](#versioned-sqlite-migration-engine-srcserverdbmigrationsts--srcserverdbschemats)
- [Entity-Relationship Diagram](#entity-relationship-diagram)
- [Table Definitions](#table-definitions)
  - [1. `tenders`](#1-tenders)
  - [`document_ingest_jobs`](#document_ingest_jobs)
  - [2. `corrigendum_logs`](#2-corrigendum_logs)
  - [3. `pipeline_audit_logs`](#3-pipeline_audit_logs)
  - [4. `domain_tracks`](#4-domain_tracks)
  - [4b. `keyword_changes` (`v12`, keyword history)](#4b-keyword_changes-v12-keyword-history)
  - [4c. `triage_decisions` (`v14`, Inbox decision log)](#4c-triage_decisions-v14-inbox-decision-log)
  - [4d. `ai_usage_logs` (`v15`, AI token & spend telemetry)](#4d-ai_usage_logs-v15-ai-token--spend-telemetry)
  - [4e. Tender chat tables (`v18`)](#4e-tender-chat-tables-v18-srcserverdbrepositoriestenderchatrepots)
  - [5. `portal_health`](#5-portal_health)
  - [6. `app_settings`](#6-app_settings)
  - [7. `deleted_portals`, `deleted_tenders` & `pending_file_purges`](#7-deleted_portals-deleted_tenders--pending_file_purges)
  - [7b. `filtered_tenders` (`v11`, the Filtered out list)](#7b-filtered_tenders-v11-the-filtered-out-list)
  - [8. `tenders_fts` (SQLite FTS5 Virtual Table)](#8-tenders_fts-sqlite-fts5-virtual-table)
  - [9. Firm Vault & Bid Team Tables (`v9`, `src/server/db/repositories/firmVaultRepo.ts`)](#9-firm-vault--bid-team-tables-v9-srcserverdbrepositoriesfirmvaultrepots)
  - [10. Proposal Studio Tables (`v10`, `src/server/db/repositories/proposalsRepo.ts`)](#10-proposal-studio-tables-v10-srcserverdbrepositoriesproposalsrepots)

## Storage Architecture

Tender Tracker uses embedded **SQLite 3** managed via `better-sqlite3`. SQLite was selected for zero-configuration, atomic transactions, blazing read performance, and portable backup capability.

The database file resides at `<DATA_DIR>/tender_tracker.db` alongside its WAL write buffer (`-wal`) and shared memory index (`-shm`).

### Performance Pragmas

Upon connection, `src/server/db/connection.ts` applies:

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
```

### Versioned SQLite Migration Engine (`src/server/db/migrations.ts` & `src/server/db/schema.ts`)

Database initialization runs through `initDatabase(database = db)` in `src/server/db/schema.ts`, powered by the sequential `PRAGMA user_version` migration runner in `src/server/db/migrations.ts`:

- **Core Migration Primitives (`src/server/db/migrations.ts`)**:
  - `getSchemaVersion` / `setSchemaVersion`: Reads and validates SQLite's built-in `PRAGMA user_version` integer.
  - `hasTable` / `hasColumn` / `addColumnIfMissing`: Safe SQLite schema introspection (`sqlite_master` and `PRAGMA table_info`) with strict SQL identifier validation; SQL errors in `addColumnIfMissing` propagate instead of being swallowed so failed migrations roll back cleanly.
  - `runMigrations(database, SCHEMA_MIGRATIONS)`: Validates strictly sequential migration versions (`1..N` with non-empty names and no duplicates) and returns a `MigrationRunResult` (`{ fromVersion, toVersion, applied, skipped }`).
- **Ordered Transactional Migrations (`SCHEMA_MIGRATIONS`, `LATEST_SCHEMA_VERSION = 15`)**:
  Each pending migration executes inside a `database.transaction(...)` alongside `setSchemaVersion(database, version)`. If any DDL/DML step fails, both the schema change and `PRAGMA user_version` roll back atomically:
  1. `v1` (`baseline_core_tables`): Core tables (`tenders`, `corrigendum_logs`, `pipeline_audit_logs`, `domain_tracks`, `portal_health`, `app_settings`, `pending_file_purges`, `deleted_tenders`, `document_ingest_jobs`, `deleted_portals`) and core indexes (`idx_tenders_canonical`, `idx_tenders_status`, `idx_tenders_closing`, `idx_deleted_tenders_canonical`, `idx_ingest_jobs_due`, `idx_ingest_jobs_tender`).
  2. `v2` (`tenders_embeddings_bid_brief_and_portal_error_code`): Adds `result_expected_date`, `embedding`, `semantic_score`, `extracted_text`, `bid_brief` on `tenders`; `embedding` on `domain_tracks`; and `last_error_code` on `portal_health`.
  3. `v3` (`ingestion_provenance_columns_and_backfills`): Adds `ingestion_status`, `deadline_source`, `deadline_confidence`, `doc_fetch_status`, `needs_review`, `review_reason`, `attachment_urls` on `tenders`, creates `idx_tenders_ingestion`, conditionally backfills `deadline_source` / `doc_fetch_status` only when `addColumnIfMissing` actually added the column, and calls `backfillExistingTenderDocumentJobs(database)`.
  4. `v4` (`audit_fix_columns_and_reference_index`): Adds `tenders.reference_norm`, `tenders.publish_date_source`, `deleted_tenders.reason`, `portal_health.last_success_at`, `portal_health.pages_scanned`, and `idx_tenders_reference_norm`.
  5. `v5` (`tenders_fts5_index_and_triggers`): Creates external-content `tenders_fts` virtual table and synchronization triggers (`tenders_fts_ai`, `tenders_fts_ad`, `tenders_fts_au`), running the initial rebuild once under `app_settings` sentinel `migration_tenders_fts_v1_2026_11`.
  6. `v6` (`retire_epads_and_audit_data_cleanup`): Retires the legacy Federal EPADS source in favor of `epms_ppra` (recording the retired ID in `deleted_portals` while preserving historical `tenders` rows, gated by `migration_epms_ppra_2026_11`).
  7. `v7` (`sync_tender_portal_names_and_retire_epads_tenders`): Synchronizes denormalized `tenders.portal_name` labels with current `portal_health.portal_name` values and re-associates remaining legacy Federal EPADS tender rows to `epms_ppra` (`Federal PPRA (EPMS)`).
  8. `v8` (`add_watching_status_and_gap_report_columns`): Adds `gap_report TEXT DEFAULT NULL` on `tenders` and supports `'Watching'` pipeline status.
  9. `v9` (`firm_vault_companies_rag_cards_and_bid_teams`): Creates `companies`, `knowledge_base_items`, `knowledge_base_chunks`, `knowledge_cards`, and `tender_bid_teams` (`src/server/db/repositories/firmVaultRepo.ts`).
  10. `v10` (`proposal_studio_forms_drafts_and_snapshots`): Creates `rfp_forms`, `proposal_drafts`, and `proposal_snapshots` (`src/server/db/repositories/proposalsRepo.ts`).
  11. `v11` (`filtered_out_tenders_list`): Creates `filtered_tenders` with `idx_filtered_tenders_order` and `idx_filtered_tenders_closing`, adds `tenders.restored_at`, and copies tenders already held as `awaiting_scope` onto the list (`src/server/db/repositories/filteredTendersRepo.ts`).
  12. `v12` (`keyword_change_history`): Creates `keyword_changes` with `idx_keyword_changes_time` (`src/server/db/repositories/trackChangesRepo.ts`).
  13. `v13` (`keyword_group_rules_and_worth_a_look`): Adds `buyer_keywords`, `required_keywords`, `always_keep_keywords` and `use_common_ignore` on `domain_tracks`, and `similarity`, `worth_a_look` and `worth_checked_at` on `filtered_tenders` (unused since `v16`). Migrations `v11`-`v13` live in `src/server/db/schemaKeywordMigrations.ts`.
  14. `v14` (`triage_decision_log`): Creates `triage_decisions` with `idx_triage_decisions_time` and `idx_triage_decisions_tender` (`src/server/db/schemaTriageMigrations.ts`, `src/server/db/repositories/triageDecisionsRepo.ts`).
  15. `v15` (`ai_usage_telemetry_log`): Creates `ai_usage_logs` with `idx_ai_usage_logs_pkt_date` and `idx_ai_usage_logs_created_at` (`src/server/db/schemaAiUsageMigrations.ts`, `src/server/db/repositories/aiUsageRepo.ts`).
  16. `v16` (`tender_fit_check`): Adds `fit_score`, `fit_reason`, `fit_sector`, `fit_work_type` and `fit_checked_at` on `tenders` and `filtered_tenders`, plus `fit_review` and `fit_rescued` on `tenders` (`src/server/db/schemaFitMigrations.ts`, `src/server/db/repositories/tenderFitRepo.ts`).
  17. `v17` (`audit_indexes_agency_names_defer_reason`): Adds `idx_pipeline_audit_logs_tender`, `idx_corrigendum_logs_tender` (cascade deletes and retention lookups), `idx_tenders_portal` and `idx_tenders_organization`; creates `agency_names` (`organization` primary key, `norm` = `normalizeAgencyName`, `idx_agency_names_norm`), which `getAgencyHistorySummary` fills lazily for names it has not seen and queries by equality; and adds `defer_reason` on `document_ingest_jobs` (`vision` or `auto_brief`, why a job was deferred, so the worker no longer matches error text; pending jobs deferred for those reasons are backfilled from `last_error`; `src/server/db/schemaPerfMigrations.ts`).
  18. `v18` (`tender_document_chat`): Creates `tender_chat_corpus`, `tender_chat_chunks` and `tender_chat_messages` (see 4e), and moves a saved `text_ai_tool_models` entry for `auto_brief` or `scraper_heal` that still equals the old DeepSeek-first recommendation to Claude Haiku with a DeepSeek Flash backup; hand-made choices are kept (`src/server/db/schemaChatMigrations.ts`).
  19. `v19` (`portal_pages_available`): Adds `portal_health.pages_available` (`src/server/db/schemaPortalMigrations.ts`).
  20. `v20` (`alerts_proposed_changes`): Adds `status`, `proposed_changes`, `applied_at_detection`, `decided_at` and `decision_note` to `corrigendum_logs` and `idx_corrigendum_logs_status`; unacknowledged logs become pending alerts, acknowledged ones accepted, a logged deadline extension gets its proposed deadline change, and a tender flagged `deadline_moved_earlier` gets a pending alert (`src/server/db/schemaAlertMigrations.ts`).
  21. `v21` (`portal_scan_runs`): Creates `portal_scan_runs` (see 5b) and adds `portal_health.quiet_after_days` (`src/server/db/schemaPortalMigrations.ts`).
  22. `v22` (`tender_structured_summary`): Adds `structured_summary` (the tender's Summary as JSON, `SUM-1`) and `summary_source_chars` (how much document or notice text it was built from, so it is rebuilt when new text arrives) on `tenders` (`src/server/db/schemaSummaryMigrations.ts`).

23. `v23` (`triage_fit_snapshot_and_undo`): Adds nullable `fit_score`, `fit_reason`, `fit_checked_at` and `undone_at` on `triage_decisions` (`src/server/db/schemaFitSnapshotMigrations.ts`); older rows stay NULL.
  24. `v24` (`bid_checklist_and_milestones`): Creates `tender_checklist_items` and `tender_milestones` (see 5c, `src/server/db/schemaBidControlMigrations.ts`).
  25. `v25` (`tender_eligibility_report`): Adds nullable `eligibility_report`, `eligibility_status` and `eligibility_checked_at` on `tenders` for the Phase 1B RFP eligibility gate (`src/server/db/schemaEligibilityMigrations.ts`); existing tenders start unchecked.
  26. `v26` (`relative_file_paths`, B2): Rewrites `companies.logo_path` and `letterhead_path`, `knowledge_base_items.local_path` and `proposal_drafts.docx_path`, `working_docx_path` and `xlsx_path` from absolute to relative to the data folder (`firm-vault/...`, `proposals/...`, forward slashes). A path saved by another PC whose file is not here is rewritten to this PC's `firm-vault/` or `proposals/` folder; a path outside the data folder is left alone. The repositories save relative and return full paths, so a Pull, or a restore on a PC with a different folder, finds the files (`src/server/db/schemaRelativePathMigrations.ts`).
  27. `v27` (`company_roles_and_registrations`, V-1): Adds `firm_role` (`'own_primary' | 'own_sister' | 'jv_partner'`, default `'own_primary'`), `entity_type` (nullable), and `registrations_json` (`NOT NULL DEFAULT '[]'`) on `companies` (`src/server/db/schemaVaultMigrations.ts`).
  28. `v28` (`tender_document_state`, DR-1): Adds nullable `doc_state`, `doc_state_detail`, `doc_state_at` and `doc_next_try_at` on `tenders`, then fills every existing tender from its saved files, download jobs and last job error (`src/server/db/schemaDocStateMigrations.ts`, `repositories/docStateRepo.ts`). `initDatabase` also recomputes the state of every open, not-passed tender (and any with none) at each start, so slimming, duplicate merges, restores, OneDrive Pulls and relabels cannot leave it stale.
  29. `v29` (`triage_decision_pass_reason`, T-1): Adds nullable `pass_reason` on `triage_decisions` (`src/server/db/schemaPassReasonMigrations.ts`); older rows stay NULL.
  30. `v30` (`profiles_tables_and_profile_id_columns`, P-1a): Creates the empty `profiles`, `tender_profile_state` and `company_profiles` tables, adds a nullable `profile_id` to the eleven tables in [section 11](#11-profile-tables-v30-p-1a), and inserts the one Profile 1 row (`src/server/db/schemaProfileMigrations.ts`). It copies no data.
  32. `v32` (`firm_personnel_roles_and_tender_key_positions`, V2): Creates `firm_personnel`, `firm_personnel_roles` and `tender_key_positions` (`src/server/db/schemaPersonnelMigrations.ts`, repositories `firmPersonnelRepo.ts` and `tenderKeyPositionsRepo.ts`); additive, no existing row changes.
  33. `v33` (`firm_projects_register`, V1): Creates `firm_projects` (confirmed past projects per Vault company, with a unique index so one project card becomes at most one record) in `src/server/db/schemaFirmProjectsMigrations.ts`. It copies nothing from the existing project cards; the operator confirms each record by hand.
  34. `v34` (`tender_requirements`, S1): Creates `tender_requirements`, `tender_requirement_marks` and `tender_requirement_runs` (`src/server/db/schemaRequirementsMigrations.ts`, repository `tenderRequirementsRepo.ts`); additive, no existing row changes.
  35. `v35` (`content_blocks_library`, S4): Creates `content_blocks` (the approved text library: reusable proposal wording with section, sector and buyer tags) in `src/server/db/schemaContentBlocksMigrations.ts`. It copies nothing from the existing Vault cards; text is offered to the drafting only after the operator approves it.
  36. `v36` (`proposal_marking_reviews`, S2): Creates `proposal_marking_reviews` (`src/server/db/schemaMarkingReviewMigrations.ts`, repository `markingReviewRepo.ts`); additive, no existing row changes.
  37. `v37` (`fit_check_per_profile`, P-2c): Creates `filtered_listing_fit` (each profile's AI fit verdict for a listing on the shared Filtered out list) and adds `ai_usage_logs.profile_id`, in `src/server/db/schemaFitProfileMigrations.ts`. Listings already scored and fit-check calls already logged are given to the default profile. The `filtered_tenders.fit_*` columns keep their values and are no longer written.
38. `v38` (`domain_tracks_unique_per_profile`, P-4m): Rebuilds `domain_tracks` (create, copy, drop, rename, foreign-key check, one transaction, every id kept) so the unique name is per profile, `UNIQUE (profile_id, name)`, instead of for the whole table; a group with no profile yet is given the default profile first. In `src/server/db/schemaDomainTrackMigrations.ts`.
39. `v39` (`portal_layout_drift`, UP-3): Adds `portal_scan_runs.with_date_count`, `with_ref_count`, `with_doc_count` and `portal_health.layout_changed_at`, `layout_note`, `layout_snapshot`, `layout_baseline_from`, all nullable (`src/server/db/schemaPortalMigrations.ts`).
40. `v40` (`bid_outcomes`, EX-1b): Creates `bid_outcomes` (`src/server/db/schemaBidOutcomeMigrations.ts`, repository `bidOutcomesRepo.ts`); additive, no existing row changes.
41. `v41` (`client_list`, EX-4a): Creates `clients` (one row per client, per profile), `client_sources` (where a client is found: a portal or its own site) and `tender_found_via` (the "where did you find it?" answers), in `src/server/db/schemaClientMigrations.ts`. New tables only; nothing existing is changed.
42. `v42` (`fact_register_and_marking_bands`, EX-1a): Creates `firm_facts` and adds the scoring columns to `tender_requirements` (`src/server/db/schemaFactMigrations.ts`); additive, no existing row changes.
43. `v43` (`tender_date_readings`, UP-6): Creates `tender_date_readings` (`src/server/db/schemaDateMigrations.ts`).

- **Safety & Startup Guarantees**:
  - **Safe Legacy `user_version = 0` Upgrade Path**: Pre-versioned production databases and legacy backups start with `PRAGMA user_version = 0`. Every `v1`–`v41` migration uses `IF NOT EXISTS`, `addColumnIfMissing`, conditional backfills (never overwriting existing `deadline_source` or `doc_fetch_status` values), and `app_settings` sentinel keys to upgrade cleanly to `LATEST_SCHEMA_VERSION` (`41`).
  - **Forward-Version Guard**: If `PRAGMA user_version > LATEST_SCHEMA_VERSION`, `runMigrations` refuses to start and throws immediately to prevent older application code from corrupting a newer database schema.
  - **Steady-State Fast Path**: When `PRAGMA user_version === LATEST_SCHEMA_VERSION`, `runMigrations` skips all DDL and returns `{ fromVersion: 16, toVersion: 16, applied: [], skipped: true }`.
  - **Always-Run Idempotent Catalog & Portal Syncs**: After migrations complete, `initDatabase()` always executes `seedDefaultDomainTracks(database)` (seeds default tracks only when `domain_tracks` is empty) and `seedPortalHealth(database)` (runs `INSERT OR IGNORE` respecting `deleted_portals`, repairs TLS-legacy `offline_broken` flags, enforces clean `base_url` origins, and upgrades known dead portal domains to `PORTAL_DEFINITIONS` defaults).

---

## Entity-Relationship Diagram

```mermaid
erDiagram
    TENDERS ||--o{ CORRIGENDUM_LOGS : "has"
    TENDERS ||--o{ PIPELINE_AUDIT_LOGS : "logs"
    TENDERS ||--o{ DOCUMENT_INGEST_JOBS : "queues"
    PORTAL_HEALTH ||--o{ TENDERS : "discovers"

    TENDERS {
        text id PK
        text canonical_id
        text reference_no
        text reference_norm
        text title
        text organization
        text portal_id FK
        text portal_name
        text direct_url
        text secondary_sources
        text domain_tracks
        text matched_keywords
        integer match_score
        real semantic_score
        blob embedding
        text publish_date
        text publish_date_source
        text closing_date
        text closing_date_formatted
        text estimated_value
        text location
        text description
        text bid_brief
        text gap_report
        text cached_dossiers
        text attachment_urls
        text extracted_text
        integer has_corrigendum
        text pipeline_status
        text status_notes
        text result_expected_date
        text passed_at
        text slimmed_at
        integer is_bookmarked
        integer viewed
        text ingestion_status
        text deadline_source
        text deadline_confidence
        text doc_fetch_status
        text doc_state
        text doc_state_detail
        text doc_state_at
        text doc_next_try_at
        integer needs_review
        text review_reason
        text restored_at
        integer fit_score
        text fit_reason
        text fit_sector
        text fit_work_type
        text fit_checked_at
        integer fit_review
        integer fit_rescued
        text structured_summary
        integer summary_source_chars
        text eligibility_report
        text eligibility_status
        text eligibility_checked_at
        text created_at
        text updated_at
    }

    DOCUMENT_INGEST_JOBS {
        text id PK
        text tender_id FK
        text url
        text label
        integer priority
        integer attempts
        integer max_attempts
        text status
        text lease_until
        text last_error
        text defer_reason
        text next_retry_at
        text created_at
    }

    CORRIGENDUM_LOGS {
        text id PK
        text tender_id FK
        text change_type
        text previous_value
        text new_value
        integer is_acknowledged
        text detected_at
    }

    PIPELINE_AUDIT_LOGS {
        text id PK
        text tender_id FK
        text previous_status
        text new_status
        text notes
        text created_at
    }

    DOMAIN_TRACKS {
        text id PK
        text name
        text positive_keywords
        text negative_keywords
        text buyer_keywords
        text required_keywords
        text always_keep_keywords
        integer use_common_ignore
        blob embedding
        integer is_active
    }

    PORTAL_HEALTH {
        text portal_id PK
        text portal_name
        text category
        text tier
        text base_url
        text tenders_url
        text login_url
        text auth_username
        text auth_password
        text session_cookies
        text status
        text last_scan_at
        text last_success_at
        integer last_items_found
        integer consecutive_zero_yields
        integer pages_scanned
        integer pages_available
        text last_error_message
        text last_error_code
        text access_mode
        text verified_status
    }

    PORTAL_HEALTH ||--o| DELETED_PORTALS : "retired_to"

    DELETED_PORTALS {
        text portal_id PK
        text deleted_at
    }

    DELETED_TENDERS {
        text id PK
        text canonical_id
        text closing_date
        text reason
        text deleted_at
    }

    FILTERED_TENDERS {
        text id PK
        text canonical_id
        text title
        text portal_id
        text closing_date
        text reason
        text reason_detail
        integer had_wanted_word
        real similarity
        integer worth_a_look
        integer fit_score
        text fit_reason
        text fit_sector
        text fit_work_type
        text fit_checked_at
        text filtered_at
        text last_seen_at
    }

    PENDING_FILE_PURGES {
        text id PK
        text folder_path
        integer attempts
        text last_error
        text created_at
    }

    KEYWORD_CHANGES {
        text id PK
        text changed_at
        text source
        text summary
        text changes_json
        text undone_at
    }

    APP_SETTINGS {
        text key PK
        text value
    }
```

---

## Table Definitions

### 1. `tenders`

The primary entity representing scraped, matched, and tracked procurement opportunities.

| Column                                                   | Type             | Constraints                 | Description                                                                                                                                                                                                                                                                                                                                               |
| -------------------------------------------------------- | ---------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                                     | `TEXT`           | `PRIMARY KEY`               | Unique identifier (e.g., `punjab_eproc-12345` or UUID).                                                                                                                                                                                                                                                                                                   |
| `canonical_id`                                           | `TEXT`           | `NOT NULL`                  | Identifies duplicate grouping. Points to the parent tender ID.                                                                                                                                                                                                                                                                                            |
| `reference_no`                                           | `TEXT`           | `NULL`                      | Formal tender reference/tender inquiry number.                                                                                                                                                                                                                                                                                                            |
| `reference_norm`                                         | `TEXT`           | `NULL`                      | Canonical normalized alphanumeric reference (uppercase, stripped dates/prefixes) for strict Tier-1 deduplication.                                                                                                                                                                                                                                         |
| `title`                                                  | `TEXT`           | `NOT NULL`                  | Official tender title / procurement subject.                                                                                                                                                                                                                                                                                                              |
| `organization`                                           | `TEXT`           | `NOT NULL`                  | Procuring entity or government department.                                                                                                                                                                                                                                                                                                                |
| `portal_id`                                              | `TEXT`           | `NOT NULL`                  | Originating portal identifier.                                                                                                                                                                                                                                                                                                                            |
| `portal_name`                                            | `TEXT`           | `NOT NULL`                  | Display name of the portal.                                                                                                                                                                                                                                                                                                                               |
| `direct_url`                                             | `TEXT`           | `NOT NULL`                  | Direct link to the notice on the official website.                                                                                                                                                                                                                                                                                                        |
| `secondary_sources`                                      | `TEXT`           | `DEFAULT '[]'`              | JSON array of `{portalName, directUrl, discoveredAt}`. Excludes tender's own portal.                                                                                                                                                                                                                                                                      |
| `domain_tracks`                                          | `TEXT`           | `NOT NULL DEFAULT '[]'`     | JSON array of matched track names.                                                                                                                                                                                                                                                                                                                        |
| `matched_keywords`                                       | `TEXT`           | `NOT NULL DEFAULT '[]'`     | JSON array of matched keyword strings.                                                                                                                                                                                                                                                                                                                    |
| `match_score`                                            | `INTEGER`        | `DEFAULT 0`                 | Relevance score (0 to 100).                                                                                                                                                                                                                                                                                                                               |
| `publish_date`                                           | `TEXT`           | `NULL`                      | Notice publication date (ISO string or YYYY-MM-DD).                                                                                                                                                                                                                                                                                                       |
| `publish_date_source`                                    | `TEXT`           | `NULL`                      | Provenance of publish date: `listing` (shown by the portal) or `upload_folder` (inferred from a document URL's upload folder; excluded from 90-day ageing calculations). `NULL` when no publish date is known.                                                                                                                                            |
| `closing_date`                                           | `TEXT`           | `NULL`                      | Submission deadline (ISO string with PKT offset `+05:00`).                                                                                                                                                                                                                                                                                                |
| `closing_date_formatted`                                 | `TEXT`           | `NULL`                      | Human-friendly display date in PKT format.                                                                                                                                                                                                                                                                                                                |
| `estimated_value`                                        | `TEXT`           | `NULL`                      | Estimated tender budget (e.g., `"PKR 45,000,000"`).                                                                                                                                                                                                                                                                                                       |
| `location`                                               | `TEXT`           | `NULL`                      | Work/delivery station (e.g., `"Islamabad"`).                                                                                                                                                                                                                                                                                                              |
| `description`                                            | `TEXT`           | `NULL`                      | Detailed scope or AI First-Look brief extracted from notice.                                                                                                                                                                                                                                                                                              |
| `bid_brief`                                              | `TEXT`           | `NULL`                      | Optional JSON `BidBrief` (`bidSecurityAmount`, `tenderFee`, `requiredRegistrations`, `requiredExperience`, `deliverablesSummary`, `bidMethod`).                                                                                                                                                                                                           |
| `structured_summary`                                     | `TEXT`           | `NULL`                      | JSON `TenderSummary` (`SUM-1`): scope, buyer, location, key dates, who can bid, money, how to bid, documents, `source` (`documents`, `notice` or `listing`), an optional `sourceNote` (files left out as not tender documents; a listing Summary with one waits for new text) and `generatedAt`; at most 500 words. Built by `services/tenderSummary.ts`. |
| `summary_source_chars`                                   | `INTEGER`        | `NULL`                      | Length of `extracted_text` when the Summary was built; the Summary is rebuilt once the text grows by more than a fifth.                                                                                                                                                                                                                                   |
| `cached_dossiers`                                        | `TEXT`           | `DEFAULT '[]'`              | JSON array of downloaded bidding document metadata `{label, localPath, originalUrl, mimeType, sha256, sizeBytes, downloadedAt}`; a manual upload may add `clientDocument: false` (never copied to OneDrive).                                                                                                                                              |
| `attachment_urls`                                        | `TEXT`           | `DEFAULT '[]'`              | JSON array of discovered document URLs persisted at ingest so attachments can be backfilled or re-queued (`P1-1`).                                                                                                                                                                                                                                        |
| `extracted_text`                                         | `TEXT`           | `DEFAULT ''`                | Aggregated local PDF/DOCX and OCR document text synchronized into `tenders_fts`.                                                                                                                                                                                                                                                                          |
| `embedding`                                              | `BLOB`           | `NULL`                      | Tagged 384-dimensional float32 vector (`model`-tagged `all-MiniLM-L6-v2` or `fast`-tagged fallback).                                                                                                                                                                                                                                                      |
| `semantic_score`                                         | `REAL`           | `DEFAULT 0`                 | Cosine similarity score against the best-matching active domain track.                                                                                                                                                                                                                                                                                    |
| `has_corrigendum`                                        | `INTEGER`        | `DEFAULT 0`                 | Flag (0 or 1) indicating active amendment notice.                                                                                                                                                                                                                                                                                                         |
| `pipeline_status`                                        | `TEXT`           | `DEFAULT 'New Opportunity'` | Status constrained to `TENDER_STATUSES` (`New Opportunity`, `Watching`, `Under Review`, `Planned`, `Preparing Bid`, `Submitted`, `Won`, `Lost`, `Passed`). The column has no SQL `CHECK` constraint, so adding `Lost` (UI/UX Phase 3.1) and `Planned` (2026-12-10) needed no migration and changed no existing row.                                       |
| `status_notes`                                           | `TEXT`           | `DEFAULT ''`                | Operator private notes and reminders.                                                                                                                                                                                                                                                                                                                     |
| `gap_report`                                             | `TEXT`           | `NULL`                      | Optional JSON report from Compliance Gap Analysis containing area, missing requirements, risk level, and recommendations.                                                                                                                                                                                                                                 |
| `eligibility_report`                                     | `TEXT`           | `NULL`                      | JSON `EligibilityReport` from the Phase 1B RFP eligibility gate: verdict, the RFP clauses with their pages and the Vault records matched, and the clauses kept for a re-check (`v25`). |
| `eligibility_status`                                     | `TEXT`           | `NULL`                      | Verdict for the Inbox badge: `eligible_solo`, `eligible_jv`, `knockout_gap` or `unclear` (`v25`). |
| `eligibility_checked_at`                                 | `TEXT`           | `NULL`                      | When the eligibility check last ran (`v25`). |
| `result_expected_date`                                   | `TEXT`           | `NULL`                      | Target date when bid award results are expected (YYYY-MM-DD).                                                                                                                                                                                                                                                                                             |
| `passed_at`                                              | `TEXT`           | `NULL`                      | Timestamp when the tender was marked `Passed` (drives 2-minute delayed dossier slimming).                                                                                                                                                                                                                                                                 |
| `slimmed_at`                                             | `TEXT`           | `NULL`                      | Timestamp when cached dossier files for a `Passed` tender were purged from disk.                                                                                                                                                                                                                                                                          |
| `is_bookmarked`                                          | `INTEGER`        | `DEFAULT 0`                 | Starred tender flag (0 or 1).                                                                                                                                                                                                                                                                                                                             |
| `viewed`                                                 | `INTEGER`        | `DEFAULT 0`                 | Read indicator (0 or 1).                                                                                                                                                                                                                                                                                                                                  |
| `created_at`                                             | `TEXT`           | `DEFAULT CURRENT_TIMESTAMP` | Discovery timestamp. Also the ageing fallback for undated tenders with no `publish_date`.                                                                                                                                                                                                                                                                 |
| `updated_at`                                             | `TEXT`           | `DEFAULT CURRENT_TIMESTAMP` | Last update or rescrape timestamp.                                                                                                                                                                                                                                                                                                                        |
| `ingestion_status`                                       | `TEXT`           | `DEFAULT 'ready'`           | `staging` (mid-ingest; hidden from listings, KPIs and retention), `awaiting_scope` (held generic/unmatched listing awaiting document reading), `ready`, or `failed_verification`. Staging rows older than 60 minutes are released to `ready` by retention; `awaiting_scope` rows older than 3 days are purged.                                            |
| `deadline_source`                                        | `TEXT`           | `NULL`                      | Where `closing_date` came from: `corrigendum_doc`, `primary_doc`, `html_detail`, `html_row`, `manual`.                                                                                                                                                                                                                                                    |
| `deadline_confidence`                                    | `TEXT`           | `NULL`                      | `high`, `medium` or `low`.                                                                                                                                                                                                                                                                                                                                |
| `doc_fetch_status`                                       | `TEXT`           | `DEFAULT 'none'`            | Derived from `document_ingest_jobs`: `none`, `pending`, `partial`, `complete`, `failed`.                                                                                                                                                                                                                                                                  |
| `doc_state` | `TEXT` | `DEFAULT NULL` | One stored document state (DR-1): `downloaded`, `no_files_published` (only after a finished fetch that saved notice text), `not_checked` (never fetched, or fetched with no notice text; self-repair queues it again), `needs_sign_in` (401, sign-in wording), `portal_blocked` (403, forbidden, access denied), `fetching`, `retrying`, `failed`. Set by `refreshTenderDocState` whenever files or download jobs change; rules in `src/shared/docState.ts`. `NULL` until first filled. |
| `doc_state_detail` | `TEXT` | `DEFAULT NULL` | One plain sentence: the reason (last job error) or what is happening. |
| `doc_state_at` | `TEXT` | `DEFAULT NULL` | When `doc_state` last changed (UTC ISO); unchanged while the state stays the same. |
| `doc_next_try_at` | `TEXT` | `DEFAULT NULL` | ISO time of the next retry, only while `doc_state = retrying`. |
| `needs_review`                                           | `INTEGER`        | `DEFAULT 0`                 | `1` when the operator must confirm something, e.g. a corrigendum or re-scan moved the deadline earlier, or a notice was cancelled.                                                                                                                                                                                                                        |
| `review_reason`                                          | `TEXT`           | `NULL`                      | Machine/human-readable reason (`deadline_moved_earlier: ...`, `corrigendum_cancelled`, `uncertain_past_deadline: ...`; older rows may still hold `excluded_terms_in_documents: ...`, no longer written since ignore words became title-only).                                                                                                             |
| `restored_at`                                            | `TEXT`           | `NULL`                      | Set when the operator brings the tender back from the Filtered out list. Such a tender counts as engaged (`MATCH-6`) and is never filtered out again.                                                                                                                                                                                                     |
| `fit_score`, `fit_reason`, `fit_sector`, `fit_work_type` | `INTEGER`/`TEXT` | `NULL`                      | AI fit check (`MATCH-10`): score `0`-`100` against the operator's line of work, a one-line reason, and the sector and kind of work.                                                                                                                                                                                                                       |
| `fit_checked_at`                                         | `TEXT`           | `NULL`                      | When the score was saved. `NULL` means the tender is still waiting; **Re-check open tenders** clears it.                                                                                                                                                                                                                                                  |
| `fit_review`                                             | `INTEGER`        | `NOT NULL DEFAULT 0`        | `1` while a `New Opportunity` tender sits in the Inbox's Review list instead of the Inbox.                                                                                                                                                                                                                                                                |
| `fit_rescued`                                            | `INTEGER`        | `NOT NULL DEFAULT 0`        | `1` when the fit check brought the tender back from Filtered out; keyword rules then do not remove it again.                                                                                                                                                                                                                                              |

### `document_ingest_jobs`

Durable retry queue for tender document downloads and extraction. Rows are deleted with their tender (`ON DELETE CASCADE`). All access goes through `src/server/db/repositories/ingestJobsRepo.ts` and its status queries in `ingestJobStatusRepo.ts`.

| Column                      | Type                     | Notes                                                                 |
| --------------------------- | ------------------------ | --------------------------------------------------------------------- |
| `id`                        | `TEXT PRIMARY KEY`       | `job-<uuid>`                                                          |
| `tender_id`                 | `TEXT NOT NULL`          | `REFERENCES tenders(id) ON DELETE CASCADE`                            |
| `url`                       | `TEXT NOT NULL`          | `UNIQUE (tender_id, url)`, so queueing the same file twice is a no-op |
| `label`                     | `TEXT`                   | Display label                                                         |
| `priority`                  | `INTEGER DEFAULT 50`     | Lower runs first: corrigendum 10, RFP/notice 20, other 50             |
| `attempts` / `max_attempts` | `INTEGER`                | Attempt counted when a job is claimed; default max 3                  |
| `status`                    | `TEXT DEFAULT 'pending'` | `pending`, `processing`, `done`, `failed`                             |
| `lease_until`               | `TEXT`                   | Expired leases return to `pending` (or `failed` if out of attempts)   |
| `last_error`                | `TEXT`                   | Last failure message                                                  |
| `next_retry_at`             | `TEXT`                   | Backoff 2 → 10 → 30 minutes, then daily for up to 5 days on an open tender                |
| `created_at`                | `TEXT`                   |                                                                       |

Indexes on `document_ingest_jobs`: `idx_ingest_jobs_due` (`status, next_retry_at`) and `idx_ingest_jobs_tender` (`tender_id`).

Indexes on `tenders`:

- `idx_tenders_canonical`: `ON tenders(canonical_id)`
- `idx_tenders_status`: `ON tenders(pipeline_status)`
- `idx_tenders_closing`: `ON tenders(closing_date)`
- `idx_tenders_ingestion`: `ON tenders(ingestion_status)` (`v3`)
- `idx_tenders_reference_norm`: `ON tenders(reference_norm)` (`v4`)

Other indexes: `idx_deleted_tenders_canonical`, `idx_filtered_tenders_order` and `idx_filtered_tenders_closing`, and for the Firm Vault and Proposal Studio tables `idx_kb_items_company`, `idx_kb_chunks_item`, `idx_kb_chunks_company`, `idx_kb_cards_company_type`, `idx_rfp_forms_tender`, `idx_proposal_drafts_tender` and `idx_proposal_snapshots_tender`.

---

### 2. `corrigendum_logs`

One row per detected change: the **Alerts** screen (`src/server/db/repositories/alertsRepo.ts`, decisions in `alertDecisionsRepo.ts`). Accepting writes the proposed changes into the tender; the decided row stays as the tender's change history.

| Column                 | Type      | Constraints                 | Description                                                                                                                                                                 |
| ---------------------- | --------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                   | `TEXT`    | `PRIMARY KEY`               | Unique log identifier.                                                                                                                                                      |
| `tender_id`            | `TEXT`    | `NOT NULL`                  | Foreign key referencing `tenders(id)`.                                                                                                                                      |
| `change_type`          | `TEXT`    | `NOT NULL`                  | `'deadline_extension'`, `'deadline_moved_earlier'`, `'scope_revision'`, or `'attachment_update'`.                                                                           |
| `previous_value`       | `TEXT`    | `NULL`                      | Previous deadline date or scope value.                                                                                                                                      |
| `new_value`            | `TEXT`    | `NULL`                      | Newly detected value.                                                                                                                                                       |
| `is_acknowledged`      | `INTEGER` | `DEFAULT 0`                 | 0 while pending, 1 once decided (kept for the digest and KPI counts).                                                                                                       |
| `detected_at`          | `TEXT`    | `DEFAULT CURRENT_TIMESTAMP` | Detection timestamp.                                                                                                                                                        |
| `status`               | `TEXT`    | `DEFAULT 'pending'`         | `v20`: `pending`, `accepted` or `rejected`.                                                                                                                                 |
| `proposed_changes`     | `TEXT`    | `DEFAULT '[]'`              | `v20`: JSON `AlertFieldChange[]` (`field`, `label`, `old_value`, `new_value`, `old_iso`/`new_iso` for the deadline; `applied`, `accepted_value` once decided).              |
| `applied_at_detection` | `INTEGER` | `DEFAULT 0`                 | `v20`: 1 when the change was already written at scan time (a later deadline before step 2, or a primary document's later date); Reject then restores the previous deadline. |
| `decided_at`           | `TEXT`    | `NULL`                      | `v20`: when the operator accepted or rejected it.                                                                                                                           |
| `decision_note`        | `TEXT`    | `NULL`                      | `v20`: the history line shown on the tender ("Accepted by you. Submission deadline: A → B.").                                                                               |

Index `idx_corrigendum_logs_status (status, detected_at)`. A rejected deadline is never written back by a later scan or document reading.

---

### 3. `pipeline_audit_logs`

Provides an immutable audit trail whenever a tender changes status in the pipeline.

| Column            | Type   | Constraints                 | Description                            |
| ----------------- | ------ | --------------------------- | -------------------------------------- |
| `id`              | `TEXT` | `PRIMARY KEY`               | Unique audit log ID.                   |
| `tender_id`       | `TEXT` | `NOT NULL`                  | Foreign key referencing `tenders(id)`. |
| `previous_status` | `TEXT` | `NULL`                      | Status before transition.              |
| `new_status`      | `TEXT` | `NOT NULL`                  | New status after transition.           |
| `notes`           | `TEXT` | `NULL`                      | Optional operator commentary.          |
| `created_at`      | `TEXT` | `DEFAULT CURRENT_TIMESTAMP` | Transition timestamp.                  |

---

### 4. `domain_tracks`

Keyword groups. Matching rules (`MATCH-9` in `docs/13`) live in `src/server/domain/keywordRules.ts`; rows are read through `tracksRepo.ts` and `trackRulesRepo.ts`.

| Column                                                        | Type      | Constraints                     | Description                                                                                                         |
| ------------------------------------------------------------- | --------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `id`                                                          | `TEXT`    | `PRIMARY KEY`                   | Identifier (e.g., `track-solar`).                                                                                   |
| `name`                                                        | `TEXT`    | `NOT NULL`, `UNIQUE (profile_id, name)` since `v38` | Track title (e.g., `"Solar & Clean Energy"`); the same name may exist once in each profile.                         |
| `positive_keywords`                                           | `TEXT`    | `NOT NULL`                      | JSON array of wanted words, matched in the title, description, reference and documents (never the buyer name).      |
| `negative_keywords`                                           | `TEXT`    | `NOT NULL`                      | JSON array of ignore words, matched in the title only as exact phrases.                                             |
| `buyer_keywords`, `required_keywords`, `always_keep_keywords` | `TEXT`    | `NOT NULL DEFAULT '[]'` (`v13`) | Buyers (matched in the buyer name only), "only together with" words, and starred words that beat every ignore word. |
| `use_common_ignore`                                           | `INTEGER` | `NOT NULL DEFAULT 0` (`v13`)    | `1` when the shared `common_ignore_keywords` list also applies.                                                     |
| `embedding`                                                   | `BLOB`    | `NULL`                          | Cached 384-D `all-MiniLM-L6-v2` embedding of track name + positive keywords.                                        |
| `is_active`                                                   | `INTEGER` | `DEFAULT 1`                     | 1 if actively evaluated during scraping. Saving a group keeps its stored value unless the request sets it.          |

### 4b. `keyword_changes` (`v12`, keyword history)

One row per keyword change (save, delete, undo or import), written by `trackChangesRepo.ts` so it can be previewed, reviewed and undone (`MATCH-8`): `id`, `changed_at`, `source` (`operator`/`undo`/`import`), `summary`, `changes_json` (`[{action, trackId, trackName, before, after}]`; a common ignore list change uses `trackId` `common-ignore`), `hidden_count`, `returned_count` and `undone_at`.

### 4c. `triage_decisions` (`v14`, Inbox decision log)

One row per Inbox Track, Pass, Watch or restore, written by `triageDecisionsRepo.ts` from `PATCH /api/tenders/:id/status` (and `keep` for **Move to Inbox** on a Review tender, from `POST /api/tenders/:id/fit-keep`) as learning data for the Inbox priority score: `id`, `tender_id` (no foreign key, so rows outlive retention deletes), `decision` (`track`/`pass`/`watch`/`restore`/`keep`/`drop`), `previous_status`, `new_status`, `decided_at`, `source` (`inbox`/`dashboard`/`top_picks`/`bulk`), and a snapshot taken before the change: `title`, `match_score`, `priority_score` (from the client), `domain_tracks` and `matched_keywords` (JSON), `portal_id`, `organization`, `days_to_deadline`, `estimated_value` and `was_top_pick` (0/1). Since `v23` each row also keeps the tender's AI fit as it was at decision time (`fit_score`, `fit_reason`, `fit_checked_at`; NULL for older rows, never back-filled) and `undone_at`, set on the decision when an Undo (a `restore` of the same tender) follows within 7 seconds (the 6 s Undo toast plus a second for the round trip); undone decisions are ignored by the disagreements list and the priority learner. Since `v29` (`T-1`) each `pass` row also keeps the sanitized operator `pass_reason` (max 240 chars; NULL for non-pass decisions or older rows); operational passes (`Deadline too tight`, `No JV partner`, `Duplicate / closed`) are excluded from Priority Learner penalties, AI Fit `passed` examples, Fit Disagreements, and weekly Profile Tune-up prompts. A `drop` row (EX-1b) is a tracked tender passed or deleted (`new_status` `Deleted`) before a bid was sent, with its reason in `pass_reason`; putting it back in the Pipeline sets `undone_at`, and drops are left out of the priority learner, the AI Fit examples and the disagreements list. Rows are kept indefinitely (they are small), are untouched by retention and tender clean-up, and travel in every database backup.

### 4e. Tender chat tables (`v18`, `src/server/db/repositories/tenderChatRepo.ts`)

All three reference `tenders(id)` with `ON DELETE CASCADE`; slimming a tender drops its corpus and pieces (and, for an Inbox-only tender, its messages too).

- `tender_chat_corpus`: `tender_id` (primary key), `fingerprint` (hash of the document `sha256` list and the OCR-text length; a new file or corrigendum changes it and triggers a rebuild), `text` (every page tagged like `[RFP.pdf p.12]`), `token_estimate`, `built_at`.
- `tender_chat_chunks`: pieces of a corpus above about 90,000 tokens, embedded once for retrieval: `tender_id`, `chunk_index` (primary key together), `page_tag`, `content`, `embedding` (tagged BLOB, as in `knowledge_base_chunks`). Replaced whenever the corpus is rebuilt.
- `tender_chat_messages`: saved questions: `id`, `tender_id`, `question`, `answer`, `citations` (JSON `[{file, page}]`), `model`, `prompt_tokens`, `cache_hit_tokens`, `completion_tokens`, `mode` (`full`/`retrieval`), `created_at`; index `idx_tender_chat_messages_tender`.

### 4d. `ai_usage_logs` (`v15`, AI token & spend telemetry)

Tracks token consumption, prompt-cache hit ratios, and estimated USD spend across Text AI and Vision OCR calls via `aiUsageRepo.ts` (pruned after 90 days by `pruneOldAiUsageLogs`, called from step 4 of the retention cycle in `retention.ts`):

| Column               | Type      | Constraints                          | Description                                                                     |
| -------------------- | --------- | ------------------------------------ | ------------------------------------------------------------------------------- |
| `id`                 | `TEXT`    | `PRIMARY KEY`                        | UUID row identifier.                                                            |
| `created_at`         | `TEXT`    | `NOT NULL DEFAULT CURRENT_TIMESTAMP` | UTC insertion timestamp.                                                        |
| `pkt_date`           | `TEXT`    | `NOT NULL`                           | Pakistan calendar date (`YYYY-MM-DD`, indexed).                                 |
| `tool_id`            | `TEXT`    | `NOT NULL`                           | Originating `AiToolId` (`proposal_studio`, `gap_analysis`, `auto_brief`, etc.). |
| `provider`           | `TEXT`    | `NOT NULL`                           | Protocol provider (`openai` or `anthropic`).                                    |
| `model`              | `TEXT`    | `NOT NULL`                           | Executed model ID (`deepseek-flash`, `deepseek-v4-pro`, etc.).                  |
| `prompt_tokens`      | `INTEGER` | `NOT NULL DEFAULT 0`                 | Total input tokens (cached + uncached).                                         |
| `cache_hit_tokens`   | `INTEGER` | `NOT NULL DEFAULT 0`                 | Prefix-cache hit input tokens.                                                  |
| `cache_miss_tokens`  | `INTEGER` | `NOT NULL DEFAULT 0`                 | Uncached input tokens.                                                          |
| `completion_tokens`  | `INTEGER` | `NOT NULL DEFAULT 0`                 | Generated output tokens.                                                        |
| `estimated_cost_usd` | `REAL`    | `NOT NULL DEFAULT 0`                 | Estimated USD cost (including DeepSeek off-peak 50% discount).                  |
| `profile_id`         | `TEXT`    | `DEFAULT NULL`                       | `v37`: the profile a `tender_fit` call was for (the fit spend is counted per profile); `NULL` for other tools. |

---

### 5. `portal_health`

Maintains operational health, credentials, and scan metrics for each of the 22 canonical portals plus any operator-added custom portals.

| Column                    | Type      | Constraints        | Description                                                                                                                                                                    |
| ------------------------- | --------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `portal_id`               | `TEXT`    | `PRIMARY KEY`      | Identifier (e.g., `epms_ppra`, `punjab_eproc`).                                                                                                                                |
| `portal_name`             | `TEXT`    | `NOT NULL`         | Human-friendly name.                                                                                                                                                           |
| `category`                | `TEXT`    | `NOT NULL`         | `'Regulatory'`, `'Federal/Regional'`, `'Tech & Skills'`, `'Multilateral'`, `'Aggregator'`.                                                                                     |
| `tier`                    | `TEXT`    | `NOT NULL`         | `'http'` (Cheerio) or `'playwright'` (Browser).                                                                                                                                |
| `base_url`                | `TEXT`    | `NOT NULL`         | Primary portal homepage URL.                                                                                                                                                   |
| `tenders_url`             | `TEXT`    | `NOT NULL`         | Active tenders page URL.                                                                                                                                                       |
| `login_url`               | `TEXT`    | `NULL`             | Login page URL (for portals requiring authentication).                                                                                                                         |
| `auth_username`           | `TEXT`    | `NULL`             | Operator account username / email.                                                                                                                                             |
| `auth_password`           | `TEXT`    | `NULL`             | Password for portal authentication, sealed at rest as `enc:v1:` AES-256-GCM by `secretCipher.ts` (`SEC-8`).                                                                    |
| `session_cookies`         | `TEXT`    | `NULL`             | Serialized session cookie storage, sealed at rest like `auth_password` (`SEC-8`).                                                                                              |
| `status`                  | `TEXT`    | `DEFAULT 'online'` | `'online'`, `'scanning'`, `'hitl_required'`, `'selector_broken'`, `'error'`.                                                                                                   |
| `last_scan_at`            | `TEXT`    | `NULL`             | Timestamp of last scan completion.                                                                                                                                             |
| `last_success_at`         | `TEXT`    | `NULL`             | Timestamp of the last scan of this portal that finished without a connection error, verification challenge or login wall, whatever the number of items (`HLT-5` in `docs/13`). |
| `last_items_found`        | `INTEGER` | `DEFAULT 0`        | Count of tenders discovered on latest crawl.                                                                                                                                   |
| `pages_scanned`           | `INTEGER` | `DEFAULT 0`        | Number of pagination pages crawled during latest run.                                                                                                                          |
| `pages_available`         | `INTEGER` | `DEFAULT NULL`     | Listing pages that hold open tenders on the latest run (equal to `pages_scanned` when the scan read them all; `NULL` when the site shows no count).                            |
| `consecutive_zero_yields` | `INTEGER` | `DEFAULT 0`        | Counter for consecutive runs yielding 0 items.                                                                                                                                 |
| `layout_changed_at`       | `TEXT`    | `DEFAULT NULL`     | UP-3: when the drift alarm raised "Layout changed?" (`NULL` = no alarm). `layout_note` says what fell (e.g. closing date 95% to 5%), `layout_snapshot` is the saved page (`layout-snapshots/<portal id>.html` in the data folder) and `layout_baseline_from` ignores older scans when the baseline is built (set when the operator accepts a new layout). |
| `quiet_after_days`        | `INTEGER` | `DEFAULT NULL`     | Operator override for the Quiet warning: days without a new listing (`NULL` = learned from the last 60 days, see `src/shared/portalHealth.ts`).                                |
| `last_error_message`      | `TEXT`    | `NULL`             | Error details or failure diagnostics.                                                                                                                                          |
| `last_error_code`         | `TEXT`    | `NULL`             | Structured `ScraperErrorCode` (`TIMEOUT`, `TLS_ERROR`, `CLOUDFLARE_HITL`, `WAF_BLOCKED`, `LOGIN_REQUIRED`, `HTTP_4XX_5XX`, `PARSE_EMPTY`, `NETWORK_UNREACHABLE`).              |
| `access_mode`             | `TEXT`    | `DEFAULT 'public'` | `'public'`, `'login_required'`, `'cloudflare'`, `'offline_broken'`.                                                                                                            |
| `verified_status`         | `TEXT`    | `NULL`             | Informational status badge for UI.                                                                                                                                             |

### 5b. `portal_scan_runs` (`v21`, scan history)

One row per portal scan, written by `scanSinglePortal` (`ScanRunLog` in `scrapers/scanRunLog.ts`, `portalScanRunsRepo.ts`) and deleted after 90 days by `runRetentionCycle`. Columns: `id`, `portal_id`, `started_at`, `finished_at`, `outcome` (`ok`, `empty`, `blocked`, `hitl`, `error`), `error_code`, `listed_count`, `new_count`, `relevant_count` (matched a keyword group), `filtered_count`, `pages_read`, `pages_available`, `duration_ms`, `used_ai_fallback`, and since `v39` the listings that carried a closing date, a reference and a document link (`with_date_count`, `with_ref_count`, `with_doc_count`; `NULL` = not measured: old scans, failed scans, AI-fallback reads); index `(portal_id, started_at)`. It feeds the portal health view (`GET /api/portals/activity`, `GET /api/portals/:portalId/runs`).

### 5b2. `clients`, `client_sources` & `tender_found_via` (`v41`, client list)

The organisations that issue the operator's tenders, per profile (EX-4a, `clientsRepo.ts`). `clients`: `id`, `profile_id`, `name`, `name_key` (the agency-name normalisation of `domain/clients.ts`, so spellings of one agency are one client; unique with `profile_id`), `newspaper_only`, `sources_reviewed` (the operator has answered, so suggestions are no longer added), `removed` (taken off the list; not added again), `created_at`, `updated_at` (the operator's last change, counted by OneDrive sync). `client_sources`: `id`, `client_id` FK `ON DELETE CASCADE`, `kind` (`portal` or `own_site`), `portal_id`, `url`, `confirmed` (`0` = pre-filled from where the client's tenders were found); unique per client, kind, portal and address. `tender_found_via`: the answer per tender and profile (`tender_id` FK `ON DELETE CASCADE`, `profile_id`, `answer` `portal` / `own_site` / `newspaper` / `other`, `portal_id`, `url`, `note`, `created_at`; primary key `tender_id` + `profile_id`). Names and addresses only, no figures.

### 5b3. `tender_date_readings` (`v43`, closing date sources)

The closing date each source gave for a tender (UP-6, `dateReadingsRepo.ts`): `tender_id` (FK `ON DELETE CASCADE`), `source` (`html_row`, `html_detail`, `primary_doc`, `corrigendum_doc`, or `manual` for the operator`s confirmation), `origin_key` (the file's content hash, else the portal name), `origin` (portal or file name, for display), `closing_date`, `seen_at` and `changed_at` (moves only when that source gives a different Pakistan day). Primary key (`tender_id`, `source`, `origin_key`). Shared by all profiles, like `tenders.closing_date`.

### 5c. `tender_checklist_items` & `tender_milestones` (`v24`, Phase 2 Bid Control Center)

- **`tender_checklist_items`**: Interactive submission deliverables per tracked tender (`id`, `tender_id` FK `ON DELETE CASCADE`, `category` [`form` | `compliance` | `financial` | `custom`], `title`, `source_ref`, `status` [`needed` | `in_progress` | `ready` | `na`], `linked_file`, `due_at`, `sort_order`, `created_at`, `updated_at`), indexed on `(tender_id, sort_order)`.
- **`tender_milestones`**: Intermediate bid dates per tender (`id`, `tender_id` FK `ON DELETE CASCADE`, `kind` [`pre_bid_meeting` | `clarification_deadline` | `bid_security_due` | `bid_opening` | `custom`], `title`, `due_at`, `location_or_note`, `source` [`auto` | `corrigendum` | `manual`], `completed_at`, `created_at`, `updated_at`), indexed on `(tender_id, due_at)` and `(due_at)`.

---

### 6. `app_settings`

Key-value storage for application configuration managed directly via the UI:

- `gemini_api_key`: Google AI Studio API key. `gemini_api_key`, `deepseek_api_key`, `anthropic_api_key` and `openai_compat_api_key` (the keys in `SECRET_SETTING_KEYS`) are stored sealed (`enc:v1:` AES-256-GCM, `SEC-8`); `getAppSetting`/`setAppSetting` open and seal them transparently, and `initDatabase` seals any legacy plaintext values once.
- `local_ocr_enabled` (`true`/`false`, default `true`): Enables/disables offline `tesseract.js` fallback (`DOC-11`).
- `retention_auto_clean` (`true`/`false`), `retention_grace_days` (default `2`), `retention_passed_days` (default `10`); both days are `1..365`, read through `resolveRetentionSettings()`.
- `ingest_upfront_time_budget_sec` (default `300`), `ingest_max_file_mb` (default `60`), `ingest_vision_calls_per_scan` (default `20`), `ingest_vision_calls_per_day` (default `100`).
- `ingest_ai_text_calls_per_day` (default `150`): Daily budget cap for Gemini text cross-checks (`C3`).
- `ingest_vision_calls_YYYY-MM-DD`, `ingest_ai_text_calls_YYYY-MM-DD`, and `ai_keyword_calls_YYYY-MM-DD`: Daily Vision, AI text, and keyword-assistant counters (PKT day). Counters older than 7 days are pruned by `pruneOldDailyVisionCounters(7)` during the retention cycle.
- `usd_to_pkr_rate` (default `278`, range `1..10000`): Operator FX rate that `parseEstimatedValueToPkr` (`src/shared/currency.ts`) uses to value USD bids in Pipeline Analytics (Upgrade 4.2).
- `bid_folders_enabled` (`true`/`false`, default off), `bid_folders_root` (default `%OneDrive%\DNK Work\Opportunities`), `bid_folders_pending` (JSON list of tender ids whose OneDrive folder is still to be made), `bid_folders_removals` (JSON list of explicit Pass/Delete removals still waiting because a file was open), `bid_folders_log_queue` (JSON list of removal-log lines not yet written), `bid_folders_stages` (JSON map of tender id to `{seen, want?}`: the stage folder each bid's folder was last seen in, and a move still to retry, for two-way stage sync) and `bid_folders_markers_cleaned` (set once the one-time marker clean has run): OneDrive bid folders (`services/bidFolderSettings.ts`). All `bid_folders_*` keys are machine-local: a OneDrive Pull keeps this PC's own values, and the sync manifest records `bidFoldersEnabled` so a second PC asks before turning bid folders on. Folder state lives on disk in each folder's `.tender-tracker.json` marker, not in a table. The old `bid_folders_inbox_subfolder` key is no longer read.
- `toast_alerts_enabled` (`true`/`false`, default `true`) and `toast_min_match_score` (integer `50..100`, default `80`): Windows tray toast alerts for high-match new tenders, 24h deadlines and new corrigenda (`getDesktopAlertSummary`, Upgrade 4.3).
- `portal_watch_states` (JSON map of portal id to its last health state) and `portal_watch_events` (JSON list of the last 30 changes into Blocked or Quiet): written after each scan by `recordPortalWatchChanges` (`services/portalWatch.ts`) so a change gives one tray toast and one digest line.
- `health_restore_drill` (JSON: the last monthly restore drill, with its time, result, the bundle tried and tender and file counts; specific to the PC, so a Pull keeps it)
- `health_quick_check` (JSON `{at, ok, detail}`: the last daily `PRAGMA quick_check`; a failure is saved only after a second run fails too, and a restore or Pull clears it) and `health_notice_day` (the Pakistan date the tray last claimed its Health notice; stays on this PC across a Pull): written by `services/healthReport.ts` (UP-2).
- AI connections, one key per service, saved by `POST /api/ai/connection` (`aiConnectionsRepo.ts`): `deepseek_api_key` (sealed) and `deepseek_model` (default `deepseek-flash`, always `https://api.deepseek.com/v1`); `anthropic_api_key` (sealed), `anthropic_model` (default `claude-sonnet-5-5`, always `https://api.anthropic.com/v1`) and `anthropic_workspace_id` (optional `wrkspc_…`, sent as the `anthropic-workspace-id` header to anthropic.com for keys not scoped to a workspace); `gemini_api_key` and `gemini_model` (blank = fastest available model first); `openai_compat_api_key` (sealed), `openai_compat_base_url` and `openai_compat_model` (OpenRouter, OpenCode Go or any OpenAI-compatible service). Each key falls back to its environment variable (`docs/11`).
- `text_ai_tool_models`: JSON map of per-feature choices `{enabled, model, fallbackModel, fallbackProvider, provider: auto|deepseek|claude|gemini|openai_compat, protocol}` across all 12 AI features, saved by `POST /api/ai/tool-models`. The four firm-private features always resolve to Claude, whatever is saved. A feature with no entry uses `RECOMMENDED_TOOL_ROUTING` once that preset's main connection has a key; it is never written here, except that `v18` moves a saved entry still equal to the old DeepSeek-first default to the Haiku-first one. The old value `text_ai` reads as `deepseek`.
- Retired: `deepseek_base_url` and `text_ai_fallback_model` (the old shared "Text AI engine"). On startup `migrateLegacyTextAiSettings` moves that engine to the connection its base URL pointed at (deepseek.com stays DeepSeek; api.anthropic.com becomes the Claude key when none is saved, and its features move to Claude; anything else becomes the OpenAI-compatible connection), copies the sealed key as it is, and then deletes both keys.
- `ai_daily_spend_cap_usd` (decimal string; unset = the $3 default ceiling, `0` = no ceiling; counts non-Claude spend only, Claude has no cap), `ai_offpeak_batch_only` (`true`/`false`, legacy mirror synced with processing window mode), `ai_processing_window_mode` (`'always' | 'deepseek_offpeak' | 'custom'`, default `'deepseek_offpeak'`), `ai_processing_windows` (JSON array of up to 6 PKT schedules `{id, label, days, startPkt, endPkt}`), and `ai_auto_prepare_on_track` (`true`/`false`, default `false` — automatically triggers `prepareBidWorkspace` when tracking an opportunity into `Under Review` / `Planned` / `Preparing Bid`): cost guardrails, DeepSeek V4 50%-off off-peak scheduling (`Mon–Fri 09:00–11:00` & `15:00–06:00 PKT`, `Sat–Sun 24h`), and bid automation toggles configured in **Settings & data → AI Tools**.
- `last_retention_run`: Timestamp of the last retention cycle (`retention.ts`).
- `dossier_text_classify_v1`, `migration_dossier_filenames_v1_2026_12` (the startup dossier rename sweep), `migration_document_backfill_v1_2026_12` (the full startup document backfill; later starts re-queue only tenders the status repair reset, DA-10), `support_desk_contact` (the Support Desk contact text shown in the "Contact the Support Desk" notice, DR-6), `doc_not_checked_queued` (JSON map of tender id to time: open tenders whose documents were "not checked yet" and were already queued once at start-up or after a scan, DR-2), `doc_self_check_revision` (the last start-up self-check revision that queued open tenders whose files failed, were blocked or not published; bumping `DOC_SELF_CHECK_REVISION` runs it once more after an update, DR-5), `migration_republished_duplicates_v1_2026_12` (the startup merge of re-published copies, `DED-8`) and the `migration_*` keys named in the migration list above: one-time sentinels that stop a backfill from running twice.
- `last_full_scan_at`: Timestamp when the last full multi-portal scan completed (`F5`).
- `last_deep_scan_at`: Timestamp when the last `deep` pagination crawl completed (`scheduler.ts`).
- `backup_offsite_status` (JSON `{lastCopyAt, lastCopyFile, lastAttemptAt, outcome, reason}`): the last weekly copy of the newest backup bundle to OneDrive, or why it was skipped (`backupOffsite.ts`); shown in Settings > Data > Backups. `backup_vacuum_last_at` (ISO time): the last monthly VACUUM of the live database (`backupMaintenance.ts`). The `tenders_fts` search index is left out of backup files and recreated by `ensureSearchIndex` (`searchIndex.ts`) on restore.
- `sync_machine_id` (UUID), `sync_dir` (optional machine-local override path for OneDrive snapshot sync; unset uses `<OneDrive>\DNK Work\Tender Tracker Sync`), `sync_auto_push_on_scan` (`'true'`/`'false'`, default `'false'`), `sync_last_push_at` (ISO time), `sync_last_pull_at` (ISO time), `sync_last_marker_sha256` (SHA-256 of last synced bundle), and `sync_local_last_changed_at` (ISO time of the operator's last change since the last Push or Pull, both of which clear it) and `sync_change_tracking` (when that tracking began on this PC): per-machine OneDrive snapshot sync identity, custom sync folder path, post-scan auto-push toggle, marker digest, and timestamps (`onedriveSync.ts`, `machineSecretsRepo.ts`). These keys are machine-local: a Pull keeps this PC's own values (clearing `sync_local_last_changed_at` after restore), and the Push guard compares `sync_last_pull_at` and `sync_last_marker_sha256` with the remote manifest and `sync-marker.json`.
- `app_auto_start_enabled` (`'true'`/`'false'`, default `'false'`), `app_auto_start_time` (`HH:MM` PKT, default `'08:30'`), `app_auto_close_enabled` (`'true'`/`'false'`, default `'false'`), and `app_auto_close_time` (`HH:MM` PKT, default `'20:00'`): per-machine Settings → General auto-start and auto-close schedules (`autoShutdown.ts`, `machineSecretsRepo.ts`). Machine-local so a OneDrive Pull never overwrites another PC's schedule.
- `ai_keyword_assist_enabled` (`true`/`false`, default on), `ai_keyword_calls_per_day` (default `30`, range `0..500`), `ai_keyword_calls_YYYY-MM-DD` (PKT daily counter, pruned after 7 days by `pruneOldDailyVisionCounters(7)`) and `ai_keyword_cache:<hash>` (JSON `{createdAt, model, suggestedName?, suggestions, ignoreSuggestions?}`, kept 30 days, at most 200 rows, pruned on write): AI keyword suggestions for the Keywords tab (`keywordAssistant.ts`). No schema change; each call also counts against `ingest_ai_text_calls_per_day`.
- `gemini_paid_tier` (`true`/`false`, default `false`): prices Gemini calls in `ai_usage_logs` at paid Flash-Lite rates; otherwise Gemini is free tier ($0). Prices live in `AI_MODEL_PRICING` (`src/shared/aiTools.ts`). The retired `allow_gemini_firm_private` key is ignored: firm-private work never goes to Gemini.
- `keyword_rescore_pending` (`true` while a keyword save's re-score is unfinished; cleared when it completes, start-up re-scores if left set). `common_ignore_keywords` (JSON array): the shared ignore list used by groups with `use_common_ignore = 1` (`trackRulesRepo.ts`). AI tender fit check (`tenderFitRepo.ts`): `ai_fit_profile` (the line-of-work text sent to the AI; unset uses the built-in text) `ai_fit_last_run:<profile id>` (JSON `{at, checked, movedToReview, broughtBack, error}`, one per profile since `v37`) and `ai_fit_profile_suggestion` (JSON `{text, reasons, created_at, based_on_decision_count}`, the weekly suggested edit; `text` is null once used or dismissed, and `created_at` gates the next one).
- `domain_tracks_user_cleared` (`'1'` when set): Set if the operator explicitly deletes every domain track via `deleteDomainTrack()`, preventing `seedDefaultDomainTracks()` from re-seeding defaults on restart (cleared when a track is saved or on factory wipe).
- `priority_ml_enabled` (`true`/`false`, default `true`) and `priority_ml_reset_at` (ISO timestamp or unset): Offline learned priority ranking toggle and learning window cutoff (`triageDecisionsRepo.ts`, `priorityModelService.ts`).
- `vault_custom_reg_types`: JSON array of `{ key, label }` custom statutory registration types added by the operator in Firm Vault (`firmVaultRepo.ts`).

| Column  | Type   | Constraints   | Description                                                                         |
| ------- | ------ | ------------- | ----------------------------------------------------------------------------------- |
| `key`   | `TEXT` | `PRIMARY KEY` | Setting key (e.g., `'gemini_api_key'`).                                             |
| `value` | `TEXT` | `NULL`        | Setting value as text. Secret keys hold an `enc:v1:` sealed value, never plaintext. |

---

### 7. `deleted_portals`, `deleted_tenders` & `pending_file_purges`

- **`deleted_portals`**: Tombstone registry (`portal_id TEXT PRIMARY KEY`, `deleted_at TEXT DEFAULT CURRENT_TIMESTAMP`) preserving operator-deleted or retired portals (`HLT-7`) across restarts.
- **`deleted_tenders`**: Suppression registry (`id`, `canonical_id`, `closing_date`, `deleted_at`, `reason`) preventing deleted, passed-and-retired, or auto-expired notices from being re-downloaded and re-inserted on subsequent crawls:
  - `reason`: Provenance of deletion (`'user'`, `'auto-expired'`, `'stale'` for undated listings already too old at ingest, `'no-track-match'`, `'legacy'`). Passed tenders removed after `retention_passed_days` are deleted without a suppression row.
  - Suppression expiry & unblocking: Undated suppressions expire after 120 days. Auto-expired suppressions are automatically lifted if a re-scan finds a new future closing date (`F4`), and prior `'no-track-match'` suppressions are lifted (`liftNoTrackMatch: true` in `ingestPipeline.ts`) when updated domain keywords match a listing. User-initiated deletions (`'user'`) are never unblocked.
- **`pending_file_purges`**: Retry queue (`id`, `folder_path`, `attempts`, `last_error`, `created_at`) for dossier folders locked by Windows file handles at deletion time (`dossierStore.ts`).

---

### 7b. `filtered_tenders` (`v11`, the Filtered out list)

One lean row for every scanned listing the keyword rules keep out of the Inbox (`MATCH-7`), so nothing is discarded without a record. All access goes through `src/server/db/repositories/filteredTendersRepo.ts` and `filteredRestoreRepo.ts`. A row is removed when its tender becomes visible, when the operator brings it back or deletes the tender, 7 days after `closing_date`, or 90 days after `filtered_at` when undated and no longer listed. The AI fit check can also bring a row back (`MATCH-10`).

| Column                                                                                           | Type                    | Notes                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------ | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                                                                             | `TEXT`                  | `PRIMARY KEY`; the tender id the listing has, or would have, in `tenders`.                                                                                                                                                                      |
| `canonical_id`                                                                                   | `TEXT`                  | `NOT NULL`; duplicate-group id, used to check suppression.                                                                                                                                                                                      |
| `title`, `organization`, `reference_no`, `portal_id`, `portal_name`, `direct_url`, `description` | `TEXT`                  | The listing as scanned (`title` and `portal_id` are `NOT NULL`; `description` is cut to 2,000 characters).                                                                                                                                      |
| `publish_date`, `closing_date`, `estimated_value`, `location`                                    | `TEXT`                  | Listing dates and details, kept so a restored tender is complete.                                                                                                                                                                               |
| `attachment_urls`                                                                                | `TEXT`                  | `NOT NULL DEFAULT '[]'`; JSON array of document links, queued for download on restore.                                                                                                                                                          |
| `reason`                                                                                         | `TEXT`                  | `NOT NULL`: `no_keyword`, `ignore_word`, `documents_no_match`, `documents_unread`, `keywords_changed`, `repair_maintenance` or `under_value` (the last two are the `MATCH-12` exclusions; `FILTERED_REASONS` in `src/shared/filteredTypes.ts`). |
| `reason_detail`                                                                                  | `TEXT`                  | Plain-language detail, e.g. which ignore word stopped which group.                                                                                                                                                                              |
| `had_wanted_word`                                                                                | `INTEGER`               | `NOT NULL DEFAULT 0`; `1` when a wanted word matched but an ignore word stopped it. These rows are listed first.                                                                                                                                |
| `similarity`, `worth_a_look`, `worth_checked_at`                                                 | `REAL`/`INTEGER`/`TEXT` | `v13`: left from the retired daily title check; no longer read or written.                                                                                                                                                                      |
| `fit_score`, `fit_reason`, `fit_sector`, `fit_work_type`, `fit_checked_at`                       | `INTEGER`/`TEXT`        | `v16`: the first profile's verdict, frozen since `v37` (PR-7); each profile's own verdict is in `filtered_listing_fit`. |
| `filtered_at`, `last_seen_at`                                                                    | `TEXT`                  | `DEFAULT CURRENT_TIMESTAMP`; first time filtered, and last scan that still listed it.                                                                                                                                                           |

#### `filtered_listing_fit` (`v37`, P-2c)

One row per (listing, profile): `listing_id` (a `filtered_tenders.id`), `profile_id` (`profiles.id`, cascades), `fit_score`, `fit_reason`, `fit_sector`, `fit_work_type`, `fit_checked_at`; primary key (`listing_id`, `profile_id`). Written by that profile's fit check (`listingFitRepo.ts`). Each profile settles on its own (P-2d): a listing is brought back for a profile as soon as that profile's verdict says it fits, whatever the others have done. The listing stays on the Filtered out list for a profile that has not scored it or taken the tender; once every profile has, the listing and its rows are removed (also when the listing leaves the list).

---

### 8. `tenders_fts` (SQLite FTS5 Virtual Table)

External-content full-text search index (`content='tenders'`, `content_rowid='rowid'`, `tokenize='unicode61 remove_diacritics 2'`) indexing `title`, `organization`, `reference_no`, `portal_name`, `description`, and `extracted_text` (text extracted from downloaded digital PDFs, DOCX files, and OCR summaries).

- Maintained automatically on all inserts, deletes, and updates via SQLite triggers (`tenders_fts_ai`, `tenders_fts_ad`, `tenders_fts_au`).
- Queried safely through `buildFts5PrefixQuery` in `src/server/db/repositories/tenderQueriesRepo.ts`, with substring and MiniLM semantic similarity fallbacks so punctuation-heavy queries (`C++`, `2026-27`) never fail.

---

### 9. Firm Vault & Bid Team Tables (`v9`, `src/server/db/repositories/firmVaultRepo.ts`)

- **`companies`**: Multi-company registry for Own companies (Primary / Sister) and JV Partners.
  - Columns: `id` (`PRIMARY KEY`), `legal_name`, `short_name`, `firm_role` (`'own_primary' | 'own_sister' | 'jv_partner'`), `entity_type`, `registrations_json` (JSON array of structured `CompanyRegistration` rows, synced bidirectionally with the legacy columns), `ntn`, `sales_tax_regs`, `secp_no`, `pec_pseb_regs`, `annual_turnover_pkr`, `authorized_signatory_name`, `authorized_signatory_designation`, `registered_address`, `letterhead_path`, `logo_path`, `created_at`, `updated_at`.
- **`knowledge_base_items`**: Layer 1 Reference Documents stored under `data/firm-vault/<companyId>/`.
  - Columns: `id` (`PRIMARY KEY`), `company_id`, `title`, `doc_kind`, `filename`, `local_path` (relative to the data folder since `v26`), `mime_type`, `size_bytes`, `extracted_text`, `chunk_count`, `created_at`.
- **`knowledge_base_chunks`**: Layer 2B 1,500-char overlapping RAG chunks with 384-D `all-MiniLM-L6-v2` embeddings.
  - Columns: `id` (`PRIMARY KEY`), `item_id`, `company_id`, `chunk_index`, `content`, `embedding`, `embedding_model`, `created_at`.
- **`knowledge_cards`**: Layer 2A Verified facts (`project_credential`, `personnel_cv`, `statutory_proof`, `methodology_block`, `boilerplate_block`) with operator verification gate (`verified`) and 30-day statutory expiry tracking (`valid_until`).
  - Columns: `id` (`PRIMARY KEY`), `company_id`, `card_type`, `title`, `source_item_id`, `verified`, `valid_until`, `fields` (JSON), `created_at`, `updated_at`.
- **`firm_projects`** (`v33`, V1): The projects register, one confirmed past project of one Vault company. Columns: `id` (`PRIMARY KEY`), `company_id` (cascades), `title`, `client`, `funder`, `sector`, `province`, `value_pkr` (whole rupees), `start_date`, `end_date`, `role` (`lead` | `jv_partner` | `subconsultant`), `jv_share_pct`, `reference_no`, `description`, `certificate_item_id` (a `knowledge_base_items` document, set null on delete), `source_card_id` (the `knowledge_cards` project card it came from, set null on delete, unique where set), `confirmed_at`, `created_at`, `updated_at`.
- **`content_blocks`** (`v35`, S4): The approved text library, one reusable piece of proposal wording. Columns: `id` (`PRIMARY KEY`), `company_id` (optional, set null when the company is deleted), `title`, `body`, `section_type` (`firm_background` | `methodology` | `work_plan` | `quality` | `team_management` | `hse` | `risk` | `declaration` | `other`), `sector`, `buyer` (a named buyer limits the text to that buyer's tenders), `approved_by`, `approved_at` (both cleared when the title, text or tags change), `last_used_at`, `use_count` (set when a draft reuses the block), `source_draft_id` (the proposal draft it was promoted from), `created_at`, `updated_at`.
- **`firm_facts`** (`v42`, EX-1a, `firmFactsRepo.ts`): The fact register, one value per company, fact and year (completed and ongoing apart for students assessed and assessment sittings), with its proof. Columns: `id` (`PRIMARY KEY`), `company_id` (`ON DELETE CASCADE`), `fact_key` (from the fixed list in `src/shared/factTypes.ts`), `value_number`, `value_text`, `unit`, `period_year`, `period_start`, `completion`, `proof_item_id` (`knowledge_base_items`, set null when the file is deleted), `proof_page`, `confirmed_at`, `created_at`, `updated_at`.
- **`tender_bid_teams`**: Per-tender Lead Bidder and JV Partner assignments.
  - Columns: `tender_id`, `company_id`, `role` (`'lead'` | `'jv_partner'`), `created_at`.
- **`firm_personnel`** (V2): People in the Vault personnel database; only confirmed people are matched to RFP positions and used in TECH-5/6.
  - Columns: `id` (`PRIMARY KEY`), `company_id` (`ON DELETE CASCADE`), `full_name`, `degrees_json` (JSON list of `{level, title, institution?, year?}`), `total_years` (REAL, nullable), `languages_json`, `availability` (`'available' | 'partly' | 'unavailable'`), `cv_item_id` (`knowledge_base_items`, `ON DELETE SET NULL`), `source_card_id` (`knowledge_cards`, `ON DELETE SET NULL`), `confirmed` (0 draft, 1 confirmed by the operator), `notes`, `created_at`, `updated_at`.
- **`firm_personnel_roles`** (V2): Positions a person held. Columns: `id`, `personnel_id` (`ON DELETE CASCADE`), `title`, `organization`, `project`, `start_date`, `end_date` (empty means current), `sort_order`.
- **`tender_key_positions`** (V2): The key positions an RFP asks for, one row per tender. Columns: `tender_id` (`PRIMARY KEY`, `ON DELETE CASCADE`), `positions_json` (JSON list of `{id, title, min_years, min_degree, field, similar_roles}`), `source` (`'ai' | 'manual'`), `updated_at`.
- **`tender_requirements`** (S1): Requirements and evaluation criteria read from an RFP, or typed by the operator. The lines are shared by every profile; the compliance matrix itself is computed, not stored.
  - Columns: `id` (`PRIMARY KEY`), `tender_id` (`ON DELETE CASCADE`), `kind` (`'requirement' | 'criterion'`), `category` (`eligibility | technical | financial | submission | other`), `text`, `mandatory` (0/1), `points` (REAL, nullable), `source` (the RFP page, e.g. `RFP.pdf p.12`; empty for a line the operator typed), `sort_order`, `from_earlier` (1 when a later reading no longer lists a line that carries the operator's status or note), `created_at`, `updated_at`. Since `v42` (EX-1a) also `scoring` (`counted`/`judged`), `bands_json`, `score_unit`, `per_item_marks`, `per_item_cap`, `bands_unread_json` (bands the reading could not parse) and `scoring_by_hand` (what the operator typed: 1 the scoring, 2 the rules, 3 both; a later reading keeps those).
- **`tender_requirement_marks`** (S1): The operator's own status and note for a line, one row per profile (R-0: a bid decision is per profile, the RFP line is shared). Columns: `requirement_id` (`ON DELETE CASCADE`), `profile_id` (`REFERENCES profiles`, `ON DELETE CASCADE`), `status_override` (`'covered' | 'partial' | 'missing'`, nullable), `note`, `updated_at`; `PRIMARY KEY (requirement_id, profile_id)`. A duplicate-tender merge carries the marks onto the winner's matching lines.
- **`tender_requirement_runs`** (S1): One row per tender recording the last RFP reading. Columns: `tender_id` (`PRIMARY KEY`, `ON DELETE CASCADE`), `fingerprint` (the tender-chat corpus fingerprint; empty when the reading was incomplete, so it is never cached), `model`, `extracted_at`, `complete` (0/1), `parts_read`, `parts_total`, `pages_read`, `pages_total` (how much of the RFP was read).
- **`bid_outcomes`** (EX-1b): The scores and winner recorded with a bid's result, one row per tender and profile. Columns: `tender_id` and `profile_id` (`PRIMARY KEY` together; only the profile is `ON DELETE CASCADE`), `outcome` (`Won`/`Lost`/`Cancelled`), `technical_score` with `technical_max`, `financial_score` with `financial_max`, `technical_weight_pct` (the financial share is 100 minus it), `combined_score` with `combined_max`, `winner` (always NULL for `Won`), `title` and `organization` (copied from the tender) and `recorded_at`. Every score field may be NULL; a score with no total means the total was not given. The stage decides the result: a row whose `outcome` differs from the current stage (after Undo) is ignored. A duplicate merge moves the row to the kept copy; deleting a tender keeps each profile's Won, Lost or Cancelled row and drops an undone one.
- **`proposal_marking_reviews`** (S2): Every marking-scheme review of a tender's draft proposal, per profile (the draft is that profile's work). Columns: `id` (`PRIMARY KEY`), `tender_id` (`ON DELETE CASCADE`), `profile_id` (`REFERENCES profiles`, `ON DELETE CASCADE`), `draft_signature` (the draft versions scored; a new version makes the review stale), `draft_label`, `criteria_fingerprint` (the marked criteria used), `model`, `total_score`, `total_max`, `truncated` (0/1: the draft was longer than the review reads), `results_json` (per criterion: marks, where marks are lost, what to add), `created_at`. The newest 20 per tender and profile are kept.

---

### 10. Proposal Studio Tables (`v10`, `src/server/db/repositories/proposalsRepo.ts`)

- **`rfp_forms`**: Detected prescribed RFP/EOI/PQ forms checklist (`form_code`, `title`, `source_doc`, `page_range`, `target_pack`, `fidelity`, `status`, `raw_excerpt`).
- **`proposal_drafts`**: Versioned Word/Excel proposal drafts (`pack_type`, `title`, `version`, `status`, `content_markdown`, `outline_json`, `outline_approved`, `docx_path`, `working_docx_path`, `xlsx_path` (the three paths relative to the data folder since `v26`), `sha256`, `is_stale`, `stale_reason`).
- **`proposal_snapshots`**: Immutable SHA-256 submitted file snapshots (`tender_id`, `submitted_at`, `files_json`).

### 11. Profile tables (`v30` P-1a, `v31` P-1b)

Profiles (R-0, `docs/plans/2026-12-17-profile-data-model-R0.md`) are live: every request and background job runs for one profile (P-2), and a second profile can be added in the app (P-3). `v30` shipped the empty tables and the Profile 1 row. `v31` (P-1b) copies today's per-tender state into Profile 1's `tender_profile_state` rows and the per-profile settings to `<key>:profile-1`, then compares every count between the old columns and the new rows; one mismatch aborts the whole migration. From then on the state rows are the only home of the per-profile facts and the old `tenders` columns keep their pre-migration values and are not written again (PR-7).

- **`profiles`**: `id` (Profile 1 is `profile-1`), `name` (`Profile 1`), `folder_name`, `fit_description`, `is_default` (a unique partial index allows at most one default) and `created_at`.
- **`tender_profile_state`**: one row per tender per profile that matched it, primary key (`tender_id`, `profile_id`), both cascading on delete. Columns: `stage`, `notes`, `is_starred`, `viewed`, `passed_at`, `domain_tracks`, `matched_keywords`, `match_score`, `fit_score`, `fit_reason`, `fit_sector`, `fit_work_type`, `fit_checked_at`, `fit_review`, `fit_rescued`, `needs_review`, `review_reason`, `eligibility_report`, `eligibility_status`, `eligibility_checked_at`, `gap_report` and `updated_at`. Index `idx_tender_profile_state_profile_stage` on (`profile_id`, `stage`). A profile has a tender only while it has a row here (P-2b): every listing, count, digest and expiry query adds `IN_ACTIVE_PROFILE_SQL` (through `NOT_STAGING_SQL`). A trigger on `tenders` gives every new tender a row for the active profile only; the scan then adds a row for each profile whose keyword groups matched the listing (`assignTenderToProfiles`) and removes the untouched row of one that did not. A re-score (keyword save) works the same way (P-2e): a tender that stops matching a profile drops that profile's untouched row (`dropUntouchedProfileRow`), the shared `ingestion_status` becomes `awaiting_scope` only when no profile holds the tender, and a hidden tender a profile now matches is released for it, dropping the untouched rows other profiles held for it (migrated rows); a row with a star, note or stage change is touched and stays. Keyword groups (`domain_tracks.profile_id`, empty = the default profile) decide which profiles match; a new group takes the active profile. Nothing back-fills an existing tender for a new profile (PR-8).
- **`company_profiles`**: (`company_id`, `profile_id`) links the shared JV partners to the profiles that use them.
- **`tenders_ps`** (view): every `tenders` column with the per-profile ones taken from the active profile's state row (the defaults, never another profile's values, while the profile has no row for the tender; a write without a row creates one only for a star, a note or a stage change). Repositories read it (`FROM tenders_ps AS tenders`) and update it: INSTEAD OF triggers send a per-profile column to the state row and a shared one to `tenders`. It is rebuilt at start when the `tenders` columns change. `active_profile()` is a SQL function the connection registers; it returns the profile of the running work (set per request from the `X-Profile-Id` header and per background job; Profile 1 when nothing sets one).
- **Per-profile settings** (`ai_fit_profile`, `ai_fit_profile_suggestion`, `priority_ml_enabled`, `priority_ml_reset_at`) are read and written as `<key>:<profile id>`; the old keys stay as they were. Since P-3 a new profile also gets `exclude_repair_maintenance` (`true`/`false`, unset means true), `min_tender_value_pkr` (digits, 0 turns the value rule off, unset means 25000000) and, when an opportunities folder is given, `bid_folders_root`, each as `<key>:<profile id>`; the setting `profile_backfill` (stored as `profile_backfill:<profile id>`; `pending`, `skipped` or `done`) records whether a new profile has taken up the old tenders: while `pending` or `skipped` no keyword save adds old tenders to it (PR-8). Copied keyword groups keep their names. Keyword groups, keyword history (`keyword_changes`), the Track/Pass log (`triage_decisions`) and so the learned priority are each profile's own through their `profile_id` (P-4a: every read and save of them is scoped to the active profile; a row with no profile counts as the default profile's); `ai_usage_logs.profile_id` carries each profile's fit-check spend. The rule keys are read through `profileRulesRepo.ts` only.
- **`profile_id`** (nullable, no default; `v31` sets it to `profile-1` on every existing row of these tables except JV-partner companies, which stay NULL and are linked to Profile 1 in `company_profiles`; since P-4 the keyword group, keyword history, Track/Pass log, company and bid-team repositories set and filter it; since CI-A the checklist, milestone, proposal draft, snapshot, RFP form and tender chat repositories do too (`ownRowSql()` in `repositories/profileOwnedSql.ts`: no profile means the default profile; every read, update-by-id and delete is limited to the active profile and every insert sets it), so each profile has its own checklist, dates, drafts, version numbers, submitted snapshots, RFP form choices and saved chat for the same tender, while the tender's text, `tender_chat_corpus` and its chunks stay shared; a tender change (a corrigendum) marks every profile's open drafts stale; NULL on `companies` means a shared JV partner) was added to `domain_tracks`, `keyword_changes`, `triage_decisions`, `companies`, `tender_bid_teams`, `tender_checklist_items`, `tender_milestones`, `proposal_drafts`, `proposal_snapshots`, `rfp_forms` and `tender_chat_messages`. The Vault documents and cards follow their company, and `tender_chat_corpus` stays shared, so neither gets a column.
- **Shared deletion rules** (retention slimming and purge, "Clear tenders", the M&R sweep, relevance clean-up) look at every profile: a tender goes only when it is Passed in every profile (`passedInEveryProfileSql`, `lastPassedAtSql` in `repositories/profileStateRepo.ts`) and is kept when ANY profile starred, noted, tracked, restored or AI-rescued it (`KEEP_VISIBLE_IN_ANY_PROFILE_SQL` in `domain/tenderRemoval.ts`, a Submitted/Won/Lost/Cancelled stage in any profile). Merging a duplicate adds its tracks and keywords to the winner in each profile. The document queue is shared work (a tender is read once for every profile), and each other background job runs once per profile (`runForEachProfile`) or as a shared sweep (P-2). `activeProfileStage`, `isActiveInAnyProfile` and `isPassedInEveryProfile` answer the same questions for one tender.
- **Backup, sync and the frozen columns (P-5)**: a backup bundle and a OneDrive snapshot are whole-database copies, so `profiles`, `tender_profile_state`, `company_profiles`, `filtered_listing_fit` and every `<key>:<profile id>` setting travel inside them. A restore or Pull of an older backup (`v30` or earlier, before Profiles) runs the migrations after the copy and lands as Profile 1 (`v31` copies the old state into it). A Pull keeps this PC's machine-local keys (`MACHINE_LOCAL_SETTING_KEYS` plus every profile's `bid_folders_*:<profile id>` key); only the operator's own actions count as local changes for the Pull confirmation (`operatorChangeTracker.ts`, and a bid folder the operator moves), never row times the app's own work updates (those only decide whether the close Push runs). **Dropping the frozen columns (PR-7)**: the old per-tender state columns in `tenders` (`pipeline_status`, `is_bookmarked`, `status_notes`, `viewed`, `passed_at`, `domain_tracks`, `matched_keywords`, `match_score` and the fit, eligibility and gap-report columns) are no longer read or written, but nothing is dropped yet. They can be dropped 30 days after both PCs run Profiles (the first PC started on 2026-12-23; the date is that day or 30 days after the second PC's first start, whichever is later, so no earlier than 2027-01-22), after a safety copy, in one migration that first drops the `tenders_ps` view and its triggers and rebuilds the view on the slimmer `tenders`. A backup older than that date still restores, because the migration only runs forward.
