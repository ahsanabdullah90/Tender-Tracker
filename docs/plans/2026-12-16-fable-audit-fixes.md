# Fable audit fixes, 16 Dec 2026 (plan)

**Status:** Planned, not started. Nothing is built until Ahsan approves a batch. Updated 16 Dec with the deep audits D1-D6 (23 more findings; summary in [`2026-12-16-deep-audits.md`](2026-12-16-deep-audits.md#results)).
**Source:** the 16 Dec Fable audit of `main` at `1f1d13b` (v1.9.0), findings F-1 to F-12, kept in the project files as `audit/2026-12-16-fable-audit.md`. Deeper audits that may add batches: [`2026-12-16-deep-audits.md`](2026-12-16-deep-audits.md).

## Until batch B is merged (operator)

- Do not **Restore** a backup unless there is no other way, and copy `data/dossiers/` aside first (D2-1).
- Keep **Auto-push after scans** off in **Settings → Data → OneDrive**, and do not **Pull latest** on a second PC. A Pull does not bring tender documents, and the five-minute clean-up then empties the pulled document lists (F-3); a Push can replace a newer snapshot from the other PC (F-4). `docs/10` says this too.

## How the work runs

- One worker thread per chunk (Sonnet High), each in its own worktree under `.worktrees\` on a new branch off `main`, claimed on the agent board first (`AGENTS.md` §0). Workers get this file, not the chat history.
- Chunks that share files run one after another (order below). Targeted tests while building, one `npm run verify` at the end of each chunk; fix a failing check at most twice, then stop and report.
- Each chunk updates `STATUS.md`, `docs/12`, `docs/14` §0 and the docs its files map to (`AGENTS.md` §4) in the same commit.

| Chunk | Findings               | Main files                                                                                                                                                       | Runs                                                                           |
| ----- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| A     | F-1, F-2               | `tests/**`, `tests/setup/`, `package-lock.json`                                                                                                                  | first, alone                                                                   |
| B1    | F-3, F-6, F-4          | `services/onedriveSync.ts`, `db/repositories/machineSecretsRepo.ts`, `services/dossierMaintenance.ts`, `runtime/scheduler.ts`, `sources/OneDriveSyncSection.tsx` | after A                                                                        |
| B2    | F-5                    | `services/ragService.ts`, `services/proposalGenerator.ts`, `db/schema*.ts`, `db/repositories/backupRepo.ts`                                                      | after B1; migration on live data needs Ahsan's go and a safety copy            |
| C1    | F-7                    | `runtime/scheduler.ts`, `services/dossierMaintenance.ts`, `services/onedriveSync.ts`                                                                             | after B1                                                                       |
| C2    | F-8                    | `services/vaultBulkImport.ts`, `routes/firmVault.routes.ts`, `sources/VaultTab.tsx`, `BackgroundTasksScreen.tsx`                                                 | after A, beside B1                                                             |
| C3    | F-10, F-11             | `services/bidChecklistService.ts`, `package.json`, `scripts/`, unused exports                                                                                    | after A                                                                        |
| D-1   | D1-1, D1-2, D1-3, D1-5 | `domain/dateTimeResolvers.ts`, `domain/dateParser.ts`, `services/documentFieldExtractor.ts`, `formatClosingDate` callers                                         | after A; D1-1 first                                                            |
| D-2   | D2-1, D2-4, D2-6       | `services/dossierMaintenance.ts`, `domain/fileUtils.ts`, `db/repositories/backupCompactRepo.ts`, `db/repositories/backupRepo.ts`                                 | with or right before B1 (same files)                                           |
| D-3   | D3-1, D3-2, D3-3       | `domain/referenceNo.ts`, `services/deduplicator.ts`, `findEstimatedValue`, `domain/tenderExclusions.ts`                                                          | after D-1 (shares `documentFieldExtractor.ts`); D3-3 needs Ahsan's M&R wording |
| D-4   | D4-1, D4-4             | `db/repositories/tenderQueriesRepo.ts`, `app/useTendersList.ts`, `app/useScanStream.ts`, Inbox detail pane                                                       | independent; visual and a11y checks                                            |
| D-5   | D5-1, D5-2, D5-3       | `db/repositories/aiConfigRepo.ts`, `src/shared/aiTools.ts`, `services/textAiClient.ts`, `sources/ToolModelRoutingPanel.tsx`                                      | independent; D5-2 needs Ahsan's number                                         |
| D-6   | D6-2                   | `TodayScreen.tsx`, `today/`                                                                                                                                      | independent                                                                    |

Folded into existing chunks: D1-4 into A; D2-2, D2-3, D2-5, D2-8 and D6-1 into B1; D2-7 into B2; D4-2 and D4-3 into C1; D6-3 into C2.

## Batch A: tests and CI green again

**F-1 (expired test dates).** A pinned JavaScript clock alone does not fix this: the app also compares dates in SQL with SQLite's own `'now'` (47 places in `src/server`), which a Vitest fake clock never touches. Do this instead:

1. Add a small helper in `tests/setup/` (for example `daysFromNow(n)` returning a PKT `YYYY-MM-DD` and the ISO form) and use it wherever a test needs a date that must still be in the future. Leave literals that are passed as an explicit "now" to a parser (most of the ~200 hits in `crawler-date`, `deduplicator`, `kp-api` and similar) alone.
2. Find every test that depends on the real date by running the suite once with the clock moved forward (deep audit D1 does this with `libfaketime`, +90 days) and fix the list it gives, not only the 3 that fail today.
3. Add a cheap guard to `tests/unit/` that fails when a test file adds a closing or deadline date literal within the next year without going through the helper (or an explicit-now marker comment), so new time bombs cannot land. Docs: `docs/08`.

**F-2 (CI audit step).** `npm audit fix` on the lockfile only (no `package.json` range changes); check `npm audit --audit-level=moderate` is clean and the `css-what` override note in `docs/14` still holds. Docs: `docs/12` line.

## Batch B: make two-PC sync safe

**F-3 (Pull empties document lists).** Documents do not travel in the bundle. On Pull, mark pulled document rows whose file is missing as "on the other PC" (or re-queue them for the document worker to download again) instead of letting `dossierMaintenance` delete the rows; skip moving local dossier folders to trash for tenders absent from the pulled data until the operator confirms. Say on the Sync card and in `docs/10` that documents are re-downloaded, not copied. Test: Pull into a temp data dir with no dossier files, run the retention cycle, document rows survive.

**F-6 (timestamps travel).** Add `sync_last_push_at` and `sync_last_pull_at` to `MACHINE_LOCAL_SETTING_KEYS` in `machineSecretsRepo.ts`. Test beside the existing keep-local test. Docs: `docs/03` setting list wording.

**F-4 (Push overwrites a newer snapshot).** Before writing, read the remote manifest: if it was pushed by another machine after this PC's last Pull, refuse the automatic push (log it, show it on the Sync card) and ask for confirmation on a manual push (same 409 pattern as Pull's `SYNC_LOCAL_CHANGES`). Tests: auto-push refused, manual push needs confirm, own newer push goes through. Docs: `docs/04` (new error code), `docs/10`.

**F-5 (absolute stored paths).** Store Firm Vault `local_path` and proposal `docx_path` / `working_docx_path` / `xlsx_path` relative to the data folder, with a `PRAGMA user_version` migration that rewrites existing rows, and resolve them through one helper. Before the migration runs on live data: Ahsan's go and `npm run backup:safety -- before-relative-paths`. Docs: `docs/03`, `docs/07` (restore on a new PC).

## Batch C: when convenient

- **F-7 (UI freezes).** Move the post-scan auto-push off the scan-finished callback onto its own queued tick with a busy guard; run the dossier file-existence check hourly (or only after a purge) instead of every 5 minutes. Measure before and after (deep audit D4 gives the baseline).
- **F-8 (Vault folder import).** Run the import as a background task on the existing Tasks screen with a per-run file cap, show the file count and an AI cost estimate before starting, and let Cancel stop it. Docs: `docs/04`, `docs/10`.
- **F-10 (checklist wording).** Anchor the "none / n/a / free" patterns in `bidChecklistService.ts` to the whole value, with tests for "PKR 5,000, free download on EPADS".
- **F-11 (tidy-ups).** Wire or delete `scripts/capture-portal-fixture.ts`; declare `jszip` as a devDependency (new declared dependency: ask Ahsan first); remove the unused exports knip lists; read the app version in `onedriveSync.ts` from `package.json` instead of the `1.9.0` literal. The five files within 10 lines of the 500-line limit need no change now; split each only when a feature next touches it.

## Decisions for Ahsan

- **F-9:** bid folder sync on one PC only (recommended: enforce it with a machine-local "bid folders run here" switch) or test it on both PCs.
- **F-12:** make the GitHub repo private (recommended: yes, it costs nothing at current CI use).
- Which batches to build now. Recommended order: A; then D-1, D-2 with B1, and D-3 (they touch tender capture and data loss); then B2, D-5, D-4, C1-C3, D-6.
- **D3-3:** which titles count as M&R (recommended: only when repair or renovation is the main work, never consultancy, monitoring, study or training), or let an AI fit of 60+ override it.
- **D5-2:** a default daily AI spend ceiling (recommended $3 a day, about 10 times normal use).
