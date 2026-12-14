# Phase 0: Hygiene Cleanup, SMTP Retirement & OneDrive Machine Sync (2026-12-13, approved plan)

**Status:** Part 0A implemented on `feat/phase-0a-cleanup` (2026-12-14, awaiting merge); Part 0B (OneDrive Machine-to-Machine Snapshot Sync) ready to build next.

## Owner Decisions & Retained Modules

- **Keep intact:**
  - **Proposal Studio** (`proposalGenerator.ts`, `ProposalStudioSection.tsx`) — target replacement for manual Claude drafting workflows once Stage 1 discovery/decision-making is complete.
  - **Firm Vault** (`firmVaultRepo.ts`, `VaultTab.tsx`, `ragService.ts`) — activating in Phase 1.
  - **MiniLM embeddings** (`embeddingService.ts`, `embeddingBackfill.ts`) — used by deduplication, search fallback, RAG, and long-document chat.
  - **Pipeline Gantt** (`PipelineGantt.tsx`, accessible via the **Gantt** tab next to **Board** on the Pipeline screen).
- **Retire:**
  - **SMTP email & webhook digest** (desktop tray notifications and in-app Alerts remain active).
  - **Finished one-off database/file repairs** that already ran on live data.
  - **Duplicate `Go / No-Go Bid Brief` (`auto_brief`)** overlap — fold its structured fields into `Structured Summary` (`SUM-1`).

---

## Part 0A — Cleanup & Consolidation

1. **Retire SMTP & Webhook Digest**
   - Remove `src/server/services/smtpDigest.ts`, `src/server/db/repositories/digestRepo.ts`, and `src/server/routes/systemDigestRoutes.ts` (unregister from `src/server/routes/index.ts`).
   - Remove the scheduled digest task from `src/server/runtime/scheduler.ts` / `schedulerTasks.ts`, and remove SMTP/webhook schemas and settings from `systemSchemas.ts`, `systemRepo.ts`, `AlertsExportPanel.tsx`, and `AlertSettingsSections.tsx`.
   - Remove digest unit/API tests (`tests/unit/smtp-digest*`) and update `docs/02`, `docs/03`, `docs/04`, `docs/10`, `docs/11`, `docs/12`, `docs/14`.
   - Keep `tray` / desktop toast alerts and the **Alerts** screen untouched.

2. **Retire Finished One-Off Repairs**
   - Remove `src/server/services/epadsFileCleanup.ts`, `src/server/db/repositories/epadsFileCleanupRepo.ts`, and `scripts/cleanup-epads-foreign-files.ts` (ran 2026-12-11).
   - Remove `src/server/db/auditCleanup.ts` (`migration_audit_fixes_2026_11`, Nov 2026) and `src/server/db/repositories/sppraTemplateLinksRepo.ts` (`purgeSppraTemplateNoticeLinks`, since SPPRA no longer emits template links).

3. **Consolidate `Go / No-Go Bid Brief` (`auto_brief`) into `Structured Summary` (`SUM-1`)**
   - Extend `TenderSummary` (`src/shared/tenderSummary.ts` and `src/server/services/tenderSummary.ts`) to capture the 4 structured fields previously extracted separately by `auto_brief`: `bidSecurityAmount`, `tenderFee`, `bidMethod`, and `requiredRegistrations`.
   - Render them cleanly inside `StructuredSummary.tsx` and remove the duplicate `Go / No-Go Bid Brief` block from `DetailSummarySection.tsx` and the separate `auto_brief` AI tool slot in `src/shared/aiTools.ts` (with a clean `PRAGMA user_version` migration mapping any legacy `auto_brief` routing/settings).

4. **Optional Trim (if settled on Claude Haiku)**
   - Review whether DeepSeek off-peak scheduling (`src/shared/aiSchedule.ts`, `AiProcessingWindowsSection.tsx`) is still needed; keep or remove based on whether DeepSeek remains a configured backup.

---

## Part 0B — OneDrive Machine-to-Machine Snapshot Sync

### Problem & Goal
Allow two PCs running Tender Tracker to share scraped and triaged state via OneDrive (tenders, fit scores, structured summaries, alerts, triage decisions, keyword groups, pipeline stages, Firm Vault, and proposal drafts) so the second machine never has to scrape or re-triage from scratch.

### Design (Reusing `backupCompactRepo.ts` + `backupOffsite.ts`)
Never place a live WAL-mode SQLite database directly inside OneDrive (which risks corruption from partial syncs and `-wal`/`-shm` locks). Instead, exchange atomic compact backup bundles:

1. **Sync Folder & Manifest**
   - Folder: `<OneDrive>\DNK Work\Tender Tracker Sync\` (resolved via `oneDriveRoot()` in `bidFolderSettings.ts`).
   - Files:
     - `tender_tracker_sync_<timestamp>_bundle.zip` — created via `VACUUM INTO` (~3.3 MB, `tenders_fts` dropped and rebuilt on restore; includes DB + Firm Vault + proposals).
     - `sync-manifest.json` — `{ machineId, hostname, publishedAt, schemaVersion, appVersion, bundleFile, tenderCount, activePipelineCount, vaultCardCount }`.
   - Retention: keep latest snapshot + 3 rollback copies in `Tender Tracker Sync\`.

2. **Per-Machine Secret Isolation (DPAPI Guard)**
   - `data/secret.key` is DPAPI-wrapped to the local Windows user and PC, so encrypted `SECRET_SETTING_KEYS` (AI API keys, portal passwords/cookies) cannot be decrypted across machines.
   - Before restoring an incoming bundle on Machine B, snapshot Machine B's local `SECRET_SETTING_KEYS` and `portal_credentials` rows, restore the bundle, rebuild `tenders_fts`, and re-apply Machine B's local secrets.

3. **Push Flow (Machine A → OneDrive)**
   - 1-click **Push snapshot to OneDrive** in **Settings & data → OneDrive sync** (plus optional auto-push after scheduled scans or clean shutdown).
   - Writes `.part` files and atomically renames both the bundle and `sync-manifest.json`.
   - Records `sync_last_push_at` and local `sync_machine_id` in `app_settings`.

4. **Pull Flow (OneDrive → Machine B)**
   - On startup and via manual check, compare `sync-manifest.json` against `sync_machine_id` and `sync_last_pull_at`.
   - When another PC has published a newer snapshot, surface an in-app notice with **Pull latest from OneDrive**.
   - Warn before pulling if the local database has newer local triage/pipeline writes since `sync_last_pull_at` / `sync_last_push_at` (single-active-writer handoff model).
   - Always take `createSafetyBackup('pre-sync')` before restoring, then rebuild `tenders_fts` and notify open UI tabs (`data_restored`).

5. **Tender Documents**
   - Pipeline bid dossiers already sync via OneDrive Bid Folders (`bidFolderSync.ts`).
   - Non-pipeline `data/dossiers/` remain local per machine and are fetched on demand if opened on the second PC.

### Planned Touchpoints
- **Server:** `src/server/services/onedriveSync.ts`, `src/server/routes/systemSyncRoutes.ts` (`GET /api/sync/onedrive/status`, `POST /api/sync/onedrive/push`, `POST /api/sync/onedrive/pull`), `src/server/db/repositories/backupCompactRepo.ts` (secret-preserving restore hook).
- **Settings (`app_settings`):** `sync_machine_id`, `sync_last_push_at`, `sync_last_pull_at`, `sync_auto_push_on_scan`.
- **Client:** OneDrive Sync card in **Settings & data** (`StorageLogsPanel.tsx` or dedicated `OneDriveSyncSection.tsx`) + startup/header notice when a newer remote snapshot is available.
- **Tests:** unit tests for manifest comparison, atomic rotation, and DPAPI secret preservation on restore; API route tests for status/push/pull.
- **Docs:** `docs/02`, `docs/03`, `docs/04`, `docs/10`, `docs/11`, `docs/12`, `docs/14`.
