# Tender-Search Project Rules & Codebase Governance

## 1. File Placement & Root Hygiene Rules
- **Root Directory**: The repository root must contain ONLY top-level build configuration files (`package.json`, `tsconfig.json`, `vite.config.ts`, etc.), `index.html`, tooling configs (`.oxlintrc.json`, `.prettierrc.json`, `.git-blame-ignore-revs`), the project guides (`README.md`, `AGENTS.md`, `CLAUDE.md`, `.env.example`), the thin launcher `server.ts`, and authorized Windows desktop launchers (`start-tender-tracker.bat`, `Launch Tender Tracker.lnk`). NEVER place loose image files, media, test dumps, or scratch files in the root directory.
- **Brand Assets**: All branding logos live strictly under `public/brand/` (`logo-square.png`, `logo-landscape.png`, `logo-mark.svg`). Favicons live in `public/`.
- **Server Routes**: All REST endpoints and SSE streams belong in domain route controllers under `src/server/routes/` (`tenders.routes.ts`, `portals.routes.ts`, `tracks.routes.ts`, `scan.routes.ts`, `firmVault.routes.ts`, `proposals.routes.ts`, `system.routes.ts`; large controllers register part of their endpoints from helper modules such as `tenderDocumentRoutes.ts`, `tenderBidFolderRoutes.ts`, `systemBackupRoutes.ts`, `systemDigestRoutes.ts` and `systemExportRoutes.ts`), backed by zero-dependency runtime schema validation (`validation.ts`), uniform HTTP error envelopes/middleware (`httpErrors.ts`), the same-origin loopback guard (`localOriginGuard.ts`, mounted first in `createApp()`), and shared route utilities (`routeUtils.ts`), and must be registered via `src/server/routes/index.ts`. Never put route handlers directly into `server.ts`.
- **Database Layer**: Database connection belongs in `src/server/db/connection.ts`, the `PRAGMA user_version` migration engine in `src/server/db/migrations.ts`, versioned schema DDL in `src/server/db/schema.ts` (idempotent seeders in `seeders.ts`, startup data repairs in `auditCleanup.ts`), domain queries in `src/server/db/repositories/` (tenders: `tendersRepo.ts`, `tenderQueriesRepo.ts`, `tenderIngestRepo.ts`, `tenderDedupRepo.ts`, `tenderLifecycleRepo.ts`, `agencyHistoryRepo.ts`; portals and tracks: `portalsRepo.ts`, `tracksRepo.ts`; system: `systemRepo.ts`, `appSettingsRepo.ts`, `digestRepo.ts`, `backupRepo.ts`; document queue: `ingestJobsRepo.ts`, `ingestJobStatusRepo.ts`; Firm Vault and proposals: `firmVaultRepo.ts`, `vaultCardMergeRepo.ts`, `proposalsRepo.ts`), and barrel exports in `src/server/db/index.ts`. Never write ad-hoc SQL queries outside these repositories.
- **Domain Layer (`src/server/domain/`)**: Pure business rules, path resolution, TLS transport policies, portal catalog definitions, Pakistani date parsing, reference validation, track matching, detail-URL discovery predicates, and embedding helpers (`paths.ts`, `portalList.ts`, `dateParser.ts`, `dateTimeResolvers.ts`, `referenceNo.ts`, `fileUtils.ts`, `zipArchive.ts`, `tlsTransport.ts`, `detailDiscovery.ts`, `embeddingService.ts`, `embeddingVocabulary.ts`, `trackMatcher.ts`) live only in `src/server/domain/`; the legacy re-export shims under `scrapers/` and `services/` were removed on 2026-12-01, so always import from `domain/`.
- **Backend Services (`src/server/services/`)**: Core domain services (deduplication, dossiers, SPPRA DMS client `sppraClient.ts`, document extraction, OCR/AI, budget, retention, logging, URL safety, network monitor) live in `src/server/services/`.
- **Scrapers & Parsers (`src/server/scrapers/`)**: Pluggable portal connectors live behind the `PortalAdapter` registry in `src/server/scrapers/adapters/` (`registry.ts`, `types.ts`, `guards.ts`, `genericAdapter.ts`, and dedicated portal/agency adapters). Supporting scraper modules cover transport & charset decoding (`htmlFetcher.ts`), typed transport/dossier ports (`crawlerDeps.ts`), encapsulated scan & queue progress state (`scanState.ts`), Playwright/HITL session management (`playwrightEngine.ts`), deterministic DOM extraction helpers (`portalParsers.ts`, `parserHelpers.ts`, `scraperUtils.ts`), self-healing discovery (`healer.ts`), tender detail analysis (`tenderAnalysis.ts`), ingestion/dedup/rescan pipelining (`ingestPipeline.ts`), and orchestrator/public facade (`crawlerEngine.ts`).
- **Runtime Orchestration (`src/server/runtime/`)**: Runtime dependency wiring (`context.ts` providing `RuntimeContext`, `createRuntimeContext`, and `getDefaultRuntimeContext`), background workers (`ingestWorker.ts`), and startup cron orchestration (`scheduler.ts`) live above `scrapers/` so server imports remain strictly unidirectional (`shared -> domain -> db -> services -> scrapers -> runtime -> routes`, enforced by `GOV-9`).
- **Frontend Client (`src/client/`) & Shared Types (`src/shared/`)**: React entry, styling, primitives, and screens live under `src/client/` (`src/client/ui/`, `src/client/utils/`, `src/client/components/`). Shared interfaces live in `src/shared/types.ts`. Decompose large screens into focused submodules under `src/client/components/<domain>/` (`app/`, `shell/`, `today/`, `inbox/`, `pipeline/`, `sources/`; e.g. `src/client/components/inbox/Detail.tsx`, `DossierSection.tsx`, `detailHelpers.ts`, `AddTenderModal.tsx`, `TenderRow.tsx`, `index.ts`, and `src/client/components/sources/`), keeping top-level screens clean while preserving re-export compatibility.
- **Tests**: Every new backend endpoint, database function, or scraper parser must have corresponding tests under `tests/` mirroring the `src/` directory layout.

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

| Code Change Scope | Required Documentation Updates |
|---|---|
| `src/server/db/schema.ts` (tables, columns, FTS5, migrations) | [`docs/03-database-schema.md`](docs/03-database-schema.md) |
| `src/server/routes/*.routes.ts` (endpoints, params, validation, payloads) | [`docs/04-api-reference.md`](docs/04-api-reference.md) |
| `src/server/scrapers/` (`portalList.ts`, parsers, healer, crawler) | [`docs/05-portals-and-scraping.md`](docs/05-portals-and-scraping.md) (& `docs/13` if rules change) |
| New modules or structural changes under `src/server/` | [`docs/02-architecture-and-stack.md`](docs/02-architecture-and-stack.md) |
| `app_settings` keys, `.env` vars, directory layout, or startup scripts | [`docs/11-configuration-and-env.md`](docs/11-configuration-and-env.md) & [`docs/03-database-schema.md`](docs/03-database-schema.md) |
| Operator-facing UI screens, filters, or workflows (`src/client/`) | [`docs/10-operator-guide.md`](docs/10-operator-guide.md) |
| Test infrastructure or new unit/integration suites (`tests/`) | [`docs/08-testing-and-coverage.md`](docs/08-testing-and-coverage.md) (never hardcode brittle test/suite counts) |
| Version bump, new feature rollout, or resolved backlog work | [`docs/12-decisions-and-changelog.md`](docs/12-decisions-and-changelog.md), [`docs/14-active-backlog.md`](docs/14-active-backlog.md), and [`README.md`](README.md) |

### Keeping the docs current (every edit, commit and merge)

1. **Docs travel with the change.** The commit that changes behaviour also updates the rows above. If a change needs no doc update, the commit message says `Docs: none needed`.
2. **Fix the sentence that became wrong.** Docs `01`-`11`, `13`, `15` and `README.md` describe the app as it is now, so edit them in place. History goes only in `docs/12` (one entry per change) and open or finished work in `docs/14` §0.
3. **Search before you commit.** When you rename, move or remove a file, function, setting key, environment variable, endpoint or UI label, search `docs/`, `README.md`, `AGENTS.md` and `.env.example` for the old name and fix every hit.
4. **On merge to `main`:** change "on branch" or "awaiting merge" wording in `docs/12` and `docs/14` to merged, move finished items out of the open list in `docs/14` §0, refresh the "Last updated" dates of the docs you touched, and keep the version in `package.json` equal to the baseline in `docs/12`, `docs/13` and `docs/14`.
5. **One home per fact.** State a fact once and link to it. `docs/02` is the module inventory, `docs/03` the settings and schema list, `docs/11` the environment list; other docs name only the few modules they need.
6. **Let the tests hold the line.** `npm run verify` runs `QA-4` (`tests/unit/docs-consistency.test.ts`), which fails when a cited source path is missing, a module, table, column, script, endpoint, setting key or environment variable is undocumented, or the versions disagree. When a new kind of drift appears, add a check there instead of a longer rule here.