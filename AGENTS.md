# Tender-Search Project Rules & Codebase Governance

## 0. Working in this repository (every agent)

- **Machine**: Windows 11, PowerShell, Node 22. The app serves `http://127.0.0.1:3000` (`PORT`).
- **Branches**: work in a git worktree under `.worktrees\<branch>` on a new branch off `main`, never in the main checkout while other sessions are active. Merge to `main` only after the owner approves the plan.
- **Claim your work first (agent board)**: before the first edit, run `npm run board -- claim --agent <Claude|Antigravity|Codex|Cursor|Human|Other> --task "..." --areas "<folders or files>" --branch <branch>`. A refusal means another agent holds those files: work on something else. A merge into `main` releases the claim (else `npm run board -- release`). Run `npm run board -- beat` about hourly in long work without commits (`--state waiting` while waiting on the owner). A claim with no heartbeat for 2 hours (24 when waiting) is amber and another agent may `takeover` it. Never skip the pre-commit hook. Pushing the `agent-board` branch needs no approval; every other push does. `npm run board -- list` shows who is working; details in [`docs/11`](docs/11-configuration-and-env.md#agent-work-board).
- **Commands**: `npm run dev` (server + Vite), `npm run verify` (full gate: type checks, oxlint, Prettier, builds, Vitest), `npm run format`. Cheap tests: `npx vitest run <file>`, `npx vitest related <src file> --run` (tests that import it), `npm run test:server` (unit, db, api), `npm run test:scraper`, `npm run test:ui` (jsdom), `npm run test:e2e` (journey test against the built app). UI changes: `npm run test:visual`, `npm run test:a11y`.
- **Verify once**: while working, run only the tests you touch. Run `npm run verify` once at the end; after a failure re-run only what failed.
- **Sample data**: `npm run seed:sample` builds `data-sample/`; run with `$env:TENDER_DATA_DIR="data-sample"; $env:PORT="3001"; npm run dev`.
- **Runtime data**: `data/` is the operator's live database, secrets, logins and documents (gitignored). Never commit, delete, reset or print it, and never read `data/secret.key` or `data/sessions/`. Tests use a temporary `TENDER_DATA_DIR`. Before changing live data, take a safety copy with `npm run backup:safety -- <label>`.
- **File size (GOV-10)**: every `.ts`/`.tsx` file under `src/` stays at or below 500 lines; split a module instead of adding to the (empty) allowlist in `tests/unit/file-size-governance.test.ts`.
- **Removed on purpose**: Shortlist, RSS feeds and Telegram alerts (2026-12-05). Do not bring back them, their settings, tables, endpoints or UI unless the owner asks.
- **Folder guides**: `src/client/`, `src/server/scrapers/` and `tests/` each have an `AGENTS.md` with extra rules.

## 1. File Placement & Root Hygiene Rules

- **Root Directory**: only build and tooling configs, `index.html`, the guides (`README.md`, `STATUS.md`, `AGENTS.md`, `CLAUDE.md`, `.env.example`), the thin launcher `server.ts`, and the Windows launchers (`start-tender-tracker.bat`, `Launch Tender Tracker.lnk`). No images, dumps or scratch files.
- **Brand Assets**: logos live in `public/brand/`, favicons in `public/`.
- **Layers**: server imports run one way, `shared -> domain -> db -> services -> scrapers -> runtime -> routes` (`GOV-9`). [`docs/02-architecture-and-stack.md`](docs/02-architecture-and-stack.md) is the full module inventory.
- **Routes**: in `src/server/routes/*.routes.ts` (or helper modules they call), validated with `validation.ts`, errors via `httpErrors.ts`, registered in `src/server/routes/index.ts`. Never in `server.ts`.
- **SQL**: only in `src/server/db/repositories/`, exported through `src/server/db/index.ts`; schema changes are `PRAGMA user_version` migrations in `schema.ts`.
- **Pure logic** (dates, track matching, portal definitions, paths): import from `src/server/domain/`.
- **Client**: a screen is `src/client/components/<Name>Screen.tsx` with its parts in `src/client/components/<domain>/`; shared types in `src/shared/types.ts`.
- **Tests**: every new endpoint, repository function or parser gets a test under `tests/` (see `tests/AGENTS.md`).

### Feature map

Client paths are under `src/client/components/`, server paths under `src/server/`.

| Feature | Main code | Tests (`tests/`) |
|---|---|---|
| Today | `TodayScreen.tsx`, `today/` | `ui/today-screen*` |
| Alerts (corrigenda / addenda to accept, edit or reject) | `AlertsScreen.tsx`, `alerts/`, `src/shared/alerts.ts`, `domain/alertChanges.ts`, `db/repositories/alertsRepo.ts`, `db/repositories/alertDecisionsRepo.ts`, `runtime/alertRefresh.ts`, `runtime/alertScreenshots.ts`, `services/corrigendumAlerts.ts`, `services/corrigendumFieldExtractor.ts`, `routes/alerts.routes.ts` | `ui/alerts-screen*`, `db/alerts*`, `api/alerts-routes*`, `unit/alert-changes*`, `unit/alert-screenshots*` |
| Inbox, Top picks, Track/Pass log | `InboxScreen.tsx`, `inbox/` (`InboxDashboard.tsx`, `priority.ts`, `useInboxTriage.ts`), `db/repositories/triageDecisionsRepo.ts`, `routes/tenders.routes.ts` | `ui/inbox-*`, `db/triage-decisions*`, `api/triage-log-routes*` |
| Pipeline, drop reasons, bid results | `PipelineScreen.tsx`, `pipeline/`, `src/shared/bidOutcome.ts`, `db/repositories/bidOutcomesRepo.ts`, `routes/tenderOutcomeRoutes.ts` | `ui/pipeline-screen*`, `ui/bid-outcome*`, `api/bid-outcome-routes*` |
| Sources, portals, scraping, healer | `SourcesScreen.tsx`, `sources/PortalsTab.tsx`, `scrapers/` (`adapters/`, `crawlerEngine.ts`, `healer.ts`), `domain/portalList.ts`, `routes/portals.routes.ts`, `routes/scan.routes.ts` | `scraper/` |
| Portal health (Inbox By portal, Portals-page activity, Today Portal watch) | `src/shared/portalHealth.ts`, `services/portalWatch.ts`, `db/repositories/portalActivityRepo.ts`, `sources/portals/PortalActivityLine.tsx`, `today/PortalWatchLine.tsx` | `unit/portal-health*`, `db/portal-activity*`, `ui/portal-health*` |
| Health page, daily database check, monthly restore drill, tray health notice | `HealthScreen.tsx`, `health/`, `src/shared/healthReport.ts`, `services/healthReport.ts`, `services/restoreDrill.ts`, `db/repositories/dbCheckRepo.ts`, `db/repositories/restoreDrillRepo.ts`, `routes/health.routes.ts` | `unit/health-report*`, `unit/tray-health-notice*`, `db/health-checks*`, `db/restore-drill*`, `api/health-routes*`, `ui/health-screen*` |
| Tender Summary (`SUM-1`), M&R and PKR 25M exclusions (`MATCH-12`) | `services/tenderSummary.ts`, `domain/tenderSummary.ts`, `domain/tenderSourceFilter.ts` (non-tender files left out), `db/repositories/tenderSummaryRepo.ts`, `inbox/StructuredSummary.tsx`, `domain/tenderExclusions.ts`, `db/repositories/exclusionSweepRepo.ts` | `unit/tender-summary*`, `unit/tender-source-filter*`, `db/tender-summary*`, `ui/structured-summary*`, `unit/tender-exclusions*`, `db/exclusion-sweep*` |
| AI Tools: connections, which AI each feature uses, backups | `sources/AiSettingsPanel.tsx`, `sources/AiConnectionCard.tsx`, `sources/ToolModelRoutingPanel.tsx`, `src/shared/aiTools.ts` (`RECOMMENDED_TOOL_ROUTING`), `db/repositories/aiConnectionsRepo.ts`, `db/repositories/aiConfigRepo.ts`, `services/textAiClient.ts`, `routes/systemAiRoutes.ts` | `unit/ai-connections*`, `unit/ai-recommended-routing*`, `unit/text-ai-routing*`, `unit/claude-key*`, `ui/ai-tools-settings*` |
| AI tender fit check, Review list | `services/tenderFit.ts`, `services/fitProfileTuner.ts`, `domain/tenderFit.ts`, `db/repositories/tenderFitRepo.ts`, `routes/tenderFitRoutes.ts`, `inbox/useReviewView.ts`, `sources/TenderFitSection.tsx` | `unit/tender-fit-*`, `db/tender-fit*`, `api/tender-fit-*`, `ui/tender-fit*` |
| Tender document chat | `inbox/TenderChatSection.tsx`, `services/tenderChat.ts`, `services/tenderChatCorpus.ts`, `domain/tenderChat.ts`, `db/repositories/tenderChatRepo.ts`, `routes/tenderChatRoutes.ts` | `unit/tender-chat-*`, `db/tender-chat*`, `api/tender-chat-*`, `ui/tender-chat*` |
| Keywords and groups (tracks) | `sources/KeywordsTab.tsx`, `domain/trackMatcher.ts`, `domain/keywordRules.ts`, `db/repositories/tracksRepo.ts`, `routes/tracks.routes.ts`, `services/keywordAssistant.ts` | `unit/trackMatcher*`, `db/keyword-*`, `api/keyword-*` |
| Firm Vault | `sources/VaultTab.tsx`, `sources/vault/VaultReadinessSection.tsx`, `domain/vaultReadiness.ts`, `db/repositories/firmVaultRepo.ts`, `services/vaultBulkImport.ts`, `services/vaultCardExtractor.ts`, `routes/firmVault.routes.ts` | `ui/vault-tab*`, `ui/vault-onboarding*`, `api/vault-onboarding-routes*`, `unit/firm-vault-and-gaps*`, `unit/vault-onboarding*` |
| Qualify page: can we bid (EX-1b) | `studio/qualify/`, `src/shared/qualify.ts`, `domain/qualifyText.ts`, `domain/qualifyPassMark.ts`, `domain/qualifyRules.ts`, `domain/qualifyClaims.ts`, `domain/qualifyReport.ts`, `services/qualify/qualifyService.ts`, `routes/tenderRequirements.routes.ts` | `unit/qualify*`, `api/qualify-routes*`, `ui/qualify*` |
| Proposals / RFP studio | `inbox/ProposalStudioSection.tsx`, `services/proposalGenerator.ts`, `services/proposalOneDriveExport.ts`, `services/proposal/` (`proposalDraftFiles.ts`, `proposalDraftActions.ts`), `routes/proposals.routes.ts`, `routes/proposalDraftActionsRoutes.ts`, `inbox/ProposalDraftActions.tsx` | `unit/proposal-studio*`, `api/proposal-draft-actions*`, `ui/proposal-draft-actions*` |
| Bid checklist, milestones & OneDrive bridge | `inbox/BidChecklistSection.tsx`, `inbox/BidMilestonesSection.tsx`, `today/UpcomingMilestonesCard.tsx`, `domain/bidChecklistDomain.ts`, `db/repositories/bidChecklistRepo.ts`, `db/repositories/bidMilestonesRepo.ts`, `services/bidChecklistService.ts`, `services/bidMilestonesService.ts`, `routes/tenderBidControlRoutes.ts` | `unit/bid-control*`, `api/bid-control-routes*`, `ui/bid-control*` |
| Documents, ingest, OCR | `services/documentExtractor.ts`, `services/ocrService.ts`, `runtime/ingestWorker.ts`, `routes/tenderDocumentRoutes.ts` | `scraper/ingest-queue*`, `scraper/ocrService*` |
| Backups, settings, system | `sources/DataTab.tsx`, `db/repositories/backupRepo.ts`, `db/repositories/appSettingsRepo.ts`, `routes/system.routes.ts`, `routes/systemBackupRoutes.ts` | `api/backup-restore*` |
| Digest, export | `routes/systemDigestRoutes.ts`, `routes/systemExportRoutes.ts` | `api/routes*` |
| Scheduler, OneDrive bid folders (rules: operator's `%OneDrive%\DNK Work\Opportunities\Folder Tracking Rules for Tender Tracker App.md`, summarised in `docs/10`) | `runtime/scheduler.ts`, `runtime/schedulerTasks.ts`, `services/bidFolderSync.ts` (`bidFolderStageSync.ts`, `bidFolderListings.ts`), `inbox/BidFolderButton.tsx`, `sources/BidFoldersPanel.tsx` | `scraper/scheduler*`, `unit/bid-folder-*`, `api/bid-folder-routes*`, `ui/bid-folders*` |
| OneDrive machine sync | `services/onedriveSync.ts`, `db/repositories/machineSecretsRepo.ts`, `routes/systemSyncRoutes.ts`, `sources/OneDriveSyncSection.tsx`, `src/shared/onedriveSyncTypes.ts` | `unit/onedrive-sync*`, `api/onedrive-sync-routes*`, `ui/onedrive-sync*` |
| Tray launcher | `scripts/tray-app.ps1`, `scripts/launch.cmd` | `unit/tray-toast*`, `unit/system-governance*` |
| Agent work board (who is working on what) | `scripts/agent-board.ts`, `scripts/agent-board/`, `.githooks/`, `scripts/agent-board-notion.ts`, `.github/workflows/agent-board.yml` | `unit/agent-board*` |

- **Code Quality Gates**: `npm run lint` (type check + oxlint, `.oxlintrc.json`) and `npm run format:check` (Prettier) must pass; `lint:code` uses a `--max-warnings` ratchet that may only go down. Never write an empty `catch {}`: give expected failures a one-line `catch { /* reason */ }` and report unexpected ones with `reportIgnoredError` from `src/shared/errors.ts`; narrow caught values with `asErrorLike` instead of `catch (err: any)`. Type raw SQLite rows with `src/server/db/rowTypes.ts` instead of `as any`.
- **Secrets**: Store operator secrets only through `getAppSetting`/`setAppSetting` (keys in `SECRET_SETTING_KEYS`) or the portal credential repository, which seal them with `secretCipher.ts`. Never log or return them, and never commit `data/secret.key`.

## 2. Self-Healing Scraper Governance (The 7 Anti-Corruption Rules)

When modifying or interacting with scrapers, strictly adhere to the 7 Anti-Corruption Rules:

1. **Strict Trigger Gating**: Never trigger Auto-Heal on 200 OK 0-item scans, TLS resets, or network timeouts. Only trigger on dead-link HTTP 404/410/500 errors or manual operator request.
2. **Non-Destructive Redirects**: Only update in-memory URLs if verified with tender yield.
3. **Registrable Domain Boundary**: Candidates must share portal hostname or official parent domain.
4. **Anti-Downgrade Path Guard**: Never replace a specific listing path (e.g. `/ActiveTenders.aspx`) with a bare root `/` or static file.
5. **Quality-Verified Yield Proof**: Require >= 2 items, or 1 item with date + ref/attachment. Never accept empty table states.
6. **Strict `base_url` Normalization**: Store only clean URL origins in `base_url` (never file paths or query strings).
7. **Canonical Baseline Immutability**: Always retain canonical defaults from `PORTAL_DEFINITIONS`.

## 3. Mandatory Skill Activation & North-Star Quality Standard

For comprehensive instructions, decision trees, and checklists, consult the workspace skill:
[`.agents/skills/file-creation-and-management/SKILL.md`](.agents/skills/file-creation-and-management/SKILL.md)

For the numbered requirements register (the immutable single source of rules the app must obey), the invariant acceptance gates, and the pre-completion verification checklist, consult:
[`docs/13-north-star-quality-standard.md`](docs/13-north-star-quality-standard.md)

That register is an absolute reference—do not modify its rules or thresholds for routine runs; update §3/§6 only when a requirement or operator decision itself changes. Operational status, runtime telemetry, and open work are tracked in [`docs/14-active-backlog.md`](docs/14-active-backlog.md).

## 4. Code-to-Documentation Synchronization Matrix

Every code revision must update its matching documentation in the **same commit** (enforced automatically by `QA-4` in `tests/unit/docs-consistency.test.ts` on every `npm test` and `npm run verify`):

| Code Change Scope                                                         | Required Documentation Updates                                                                                                                                     |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/server/db/schema.ts` (tables, columns, FTS5, migrations)             | [`docs/03-database-schema.md`](docs/03-database-schema.md)                                                                                                         |
| `src/server/routes/*.routes.ts` (endpoints, params, validation, payloads) | [`docs/04-api-reference.md`](docs/04-api-reference.md)                                                                                                             |
| `src/server/scrapers/` (`portalList.ts`, parsers, healer, crawler)        | [`docs/05-portals-and-scraping.md`](docs/05-portals-and-scraping.md) (& `docs/13` if rules change)                                                                 |
| New modules or structural changes under `src/server/`                     | [`docs/02-architecture-and-stack.md`](docs/02-architecture-and-stack.md)                                                                                           |
| `app_settings` keys, `.env` vars, directory layout, or startup scripts    | [`docs/11-configuration-and-env.md`](docs/11-configuration-and-env.md) & [`docs/03-database-schema.md`](docs/03-database-schema.md)                                |
| Operator-facing UI screens, filters, or workflows (`src/client/`)         | [`docs/10-operator-guide.md`](docs/10-operator-guide.md)                                                                                                           |
| Test infrastructure or new unit/integration suites (`tests/`)             | [`docs/08-testing-and-coverage.md`](docs/08-testing-and-coverage.md) (never hardcode brittle test/suite counts)                                                    |
| Version bump, new feature rollout, or resolved backlog work               | [`docs/12-decisions-and-changelog.md`](docs/12-decisions-and-changelog.md), [`docs/14-active-backlog.md`](docs/14-active-backlog.md), and [`README.md`](README.md) |

### Keeping the docs current (every edit, commit and merge)

0. **Update `STATUS.md` every time.** Every commit or PR that builds, plans, starts or finishes work updates the root [`STATUS.md`](STATUS.md) (Built, Planned) in the same commit; live work is on the agent board (§0), not in the file. It is the shared status every agent can read; updating the Notion overview page is optional, only for agents that have the Notion connector.
1. **Docs travel with the change.** The commit that changes behaviour also updates the rows above. If a change needs no doc update, the commit message says `Docs: none needed`.
2. **Fix the sentence that became wrong.** Docs `01`-`11`, `13`, `15` and `README.md` describe the app as it is now, so edit them in place. History goes only in `docs/12` (one entry per change) and open or finished work in `docs/14` §0.
3. **Search before you commit.** When you rename, move or remove a file, function, setting key, environment variable, endpoint or UI label, search `docs/`, `README.md`, `AGENTS.md` and `.env.example` for the old name and fix every hit.
4. **On merge to `main`:** change "on branch" or "awaiting merge" wording in `docs/12` and `docs/14` to merged, move finished items out of the open list in `docs/14` §0, refresh the "Last updated" dates of the docs you touched, and keep the version in `package.json` equal to the baseline in `docs/12`, `docs/13` and `docs/14`.
5. **One home per fact.** State a fact once and link to it. `docs/02` is the module inventory, `docs/03` the settings and schema list, `docs/11` the environment list; other docs name only the few modules they need.
6. **Let the tests hold the line.** `npm run verify` runs `QA-4` (`tests/unit/docs-consistency.test.ts`), which fails when a cited source path is missing, a module, table, column, script, endpoint, setting key or environment variable is undocumented, or the versions disagree. When a new kind of drift appears, add a check there instead of a longer rule here.
