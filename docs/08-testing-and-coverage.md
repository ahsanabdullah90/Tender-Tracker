# 08. Testing Architecture & Coverage

## Test Tooling & Philosophy

Tender Tracker uses **Vitest v4** with V8 code coverage (`QA-1`–`QA-4` in [`13-north-star-quality-standard.md`](./13-north-star-quality-standard.md); `node` runner < 30s, full `npm run verify` gate < 60s, a coverage floor of 82% lines, 81% functions, 80% statements and 71% branches across `src/`, set about 2 points below the measured baseline and enforced in CI through `npm run test:coverage`) organized into two isolated execution projects:

1. **`node` Project**: Tests pure TypeScript utilities, network health monitoring & transient-error gating (`networkMonitor.ts`), Pakistani & DST-aware `America/New_York` date parsing & deadline reconciliation, local PDF/DOCX extraction (`documentExtractor.ts`), offline `tesseract.js` fallback (`localOcrService.ts`), external URL & SMTP host SSRF safety (`urlSafety.ts`), native TLS/STARTTLS SMTP daily digest formatting & handshake delivery (`smtpDigest.ts`, `tests/unit/smtp-digest.test.ts`), PKZIP backup bundling & RFC 5545 `.ics` calendar generation (`zipArchive.ts`, `calendarExport.ts`, `tests/unit/backup-and-calendar.test.ts`), versioned `PRAGMA user_version` SQLite migrations & legacy DB upgrades (`tests/db/migrations.test.ts`), durable document queue & worker (`ingestJobsRepo.ts`, `ingestWorker.ts`), 3-tier + post-document deduplication & 384-D `all-MiniLM-L6-v2` tagged vector spaces, strict reference validation (`referenceNo.ts`), token-boundary matching (`trackMatcher.ts`), Firm Vault card extraction & post-award draft promotion (`vaultCardExtractor.ts`, `tests/unit/vault-card-extractor.test.ts`), modular scrapers (`htmlFetcher.ts`, `parserHelpers.ts`, `portalParsers.ts`, `sppraApi.ts`, `kpApi.ts`, `bppraScraper.ts`, `undpAdapter.ts`, `worldbankAdapter.ts`, `tenderAnalysis.ts`, `ingestPipeline.ts`, and orchestrator `crawlerEngine.ts`), portal contract tests (`portal-contracts.test.ts`), `portal-adapters.test.ts`, `undp-adapter.test.ts`, `worldbank-adapter.test.ts`, `adb-adapter.test.ts`, `kp-api.test.ts`, `ajk-ppra.test.ts`, `bppra-scraper.test.ts`, 7-rule guarded URL healer (`healer.ts`), 4-model Google Gemini failover & JSON repair logic, Express API routes, zero-dependency route schema validation & uniform `AppHttpError` envelopes (`tests/unit/route-validation.test.ts`), encapsulated `ScanStateStore`, `CrawlerPorts`, `PlaywrightManager`, `NetworkMonitor`, `SchedulerController`, and isolated `RuntimeContext` DI (`tests/unit/runtime-context.test.ts`), retention/reconciliation, automated doc-to-code sync (`docs-consistency.test.ts`: cited source paths, modules, tables and columns, scripts, endpoints, portal IDs, the baseline version including `package.json`, every environment variable the server reads against `docs/11`, and every `app_settings` key against `docs/03`), `GOV-8` zero-circular-import (Tarjan strongly-connected components, linear in the import graph) and `GOV-9` unidirectional layer-boundary governance (`system-governance.test.ts`), the `GOV-10` module size budget (`file-size-governance.test.ts`: 500 lines per `src/` module, a reasoned per-file allowlist whose ceilings may only ratchet down, and an 850-line hard cap), and schedulers.
2. **`jsdom` Project**: Tests React 19 UI components (`AppShell` and its sidebar Activity popover (`activity-popover.test.tsx`), `InboxScreen`, `Detail`, `AddTenderModal`, `TenderRow`, `InboxFilterBar` (filter toggles, portal menu, removable chips, shortcuts dialog and `?` key in `inbox-filter-bar.test.tsx`), `DeadlineRunway`, `MenuButton` and the detail action bar (`detail-actions.test.tsx`: keyboard menu pattern, primary row, More items, review-banner Pass), `PipelineScreen`, `SourcesScreen`, `AiSettingsPanel`, `AlertsExportPanel`, `App`), sidebar network status indicator & scan gating, centralized polite/assertive live regions (`role="status"` / `role="alert"`), `aria-describedby` associations, ≥24px target sizing, `motion-safe` reduced-motion guards, Forced Colors Mode borders, deadline provenance badges, Go/No-Go `BidBrief` panels, review banners (`Confirm` / `Pass as cancelled`), ingest budget & digest controls, modal dialogs (`aria-modal`, `aria-labelledby`), inline previews, and slide-overs using `@testing-library/react`.

**Upgrade Waves 4 & 5 suites:**

- **4.1 Backup restore**: `tests/unit/zip-restore.test.ts` (PKZIP reader round-trip, CRC-32 corruption, SHA-256 manifest tamper, Zip-Slip `../../etc/passwd` rejection), `tests/api/backup-restore.test.ts` (`400`/`404` guards, full DB + Vault + Proposal restore after mutation, `pre_restore` safety copy, `restore-upload`, one SSE `data_restored` event per successful restore and none for a rejected one), and `tests/ui/storage-restore.test.tsx` (typed `RESTORE` guard, API call, reload banner, server error kept in dialog).
- **4.2 Bid values**: `tests/unit/currency.test.ts` (PKR/Rs./Crore/Lac/Million/Billion/USD parsing, ranges/percentages/mixed currencies → `null`, compact formatting), `tests/api/waves45-settings.test.ts` (`usd_to_pkr_rate` read/update/`400` range guard, exposure in `/api/storage` and `/api/kpis`), and `tests/ui/pipeline-screen.test.tsx` (aggregated PKR totals across Under Review, Preparing Bid, Submitted and Won).
- **4.3 Desktop toasts**: `tests/api/waves45-settings.test.ts` (`toast_alerts_enabled` / `toast_min_match_score` `400` range guards, `alerts` counts and items on `GET /api/scan/status`, and the `scan_progress` SSE payload contract), `tests/unit/tray-toast.test.ts` (runs `Get-ToastAlertInfo` from `scripts/tray-app.ps1` under Windows PowerShell: once-per-tender dedupe, corrigenda increase, disabled state), and `tests/ui/sources-screen.test.tsx` (toggle + threshold persistence with out-of-range rejection).
- **4.4 Vault card merge**: `tests/db/vault-card-merge.test.ts` (Dice similarity, same-title / similar-title / same-person pairing within a company only, transactional field merge with later `valid_until`, rollback when the delete fails, cross-company / cross-type / self-merge `400`, and the `/api/vault/cards/duplicates` + `/api/vault/cards/merge` routes) and `tests/ui/vault-and-proposal-studio.test.tsx` (side-by-side duplicate banner and `POST /api/vault/cards/merge`).
- **5.1 Auto-filled RFP forms**: `tests/unit/proposal-studio.test.ts` (form-code/title template classification, Pack 3 `TECH-1` / `TECH-2` / `TECH-6` tables filled only from verified cards with `[ACTION REQUIRED: <field>]` gap cells and unverified cards absent, Pack 4 statutory table, skipped forms left out, `-WORKING.docx` bytes and mtime untouched, and defensive filtering of unverified / non-team cards).
- **5.2 Agency history**: `tests/api/routes.test.ts` (`GET /api/tenders/:id/agency-history` aggregation across normalised agency names — counts, corrigendum rate, average lead time, outcomes, newest-first prior tenders excluding the current one — plus the empty summary and `404`) and `tests/ui/agency-history.test.tsx` (collapsed until expanded with no request, stats and outcome chips, clickable prior tenders, empty and failure states).
- **F2 Stand-alone tender detail and restore notice**: `tests/ui/standalone-tender-detail.test.tsx` (a Passed tender loaded by id with _Show in Pipeline_, an Inbox tender with _Show in Inbox_, the not-found state; from `App`, a command palette result missing from the loaded Inbox opens on its own panel without leaving the Inbox; the SSE `data_restored` event shows a _Reload_ toast in other tabs but not in the tab that ran the restore) and `tests/api/backup-restore.test.ts` (`GET /api/tenders/:id` returns a Passed, long-closed tender).
- **5.3 Claude Vision OCR**: `tests/unit/claude-vision.test.ts` (mocked `/v1/messages`: `image` / `document` block payloads with `x-api-key` and `anthropic-version`, unsupported media types and non-Anthropic engines skipped without a request, JSON `BidBrief` extraction through `extractFromDocument` as `claude_vision` with a single Vision unit spent, routing when every Gemini model is cooling down, daily Vision budget enforcement, and `local_ocr` fallback plus cooldown on HTTP `429` / `500`) and `tests/ui/subcomponents.test.tsx` (Vision OCR card indicator: off, active instead of Gemini, active behind Gemini, cooling down).

---

## Directory Layout

```
tests/
  setup/
    test-env.ts           # Test environment initialization
    node-setup.ts         # Temp directory database isolation & safety assertions
    jsdom-setup.ts        # JSDOM matchMedia mock & automatic afterEach(cleanup)
  unit/                   # Pure function & encapsulation tests (dates, shared-utils, networkMonitor, document extractor, deduplication, embeddings, keywords, theme, urlSafety, route-validation, runtime-context, docs-consistency)
  db/                     # SQLite repositories, versioned migrations (migrations.test.ts), durable document_ingest_jobs queue, triggers, and audit logging
  scraper/                # Offline crawler engine, portal-contracts, ingest-queue, URL healer, Playwright, auth, and Gemini OCR tests
  api/                    # Supertest HTTP integration tests against createApp()
  ui/                     # React Testing Library component & helper tests (including ui-primitives, client-utils)
  visual/                 # Playwright browser specs (resolution, settings, documents, a11y), fixtures.ts + config (npm run test:visual / test:a11y; not part of npm test)
  fixtures/
    portals/              # Sanitized static HTML fixtures (<= 50 KB each) + expected.json contracts
    documents/            # Programmatic synthetic PDF and .docx builders (buildFixtures.ts)
    calibration/          # Labeled evaluation datasets (trackMatchPairs.ts, duplicatePairs.ts)
```

---

## Safety & Isolation Guards

1. **`TENDER_DATA_DIR` Isolation**:
   Every database integration test generates an ephemeral temporary directory (e.g., `AppData/Local/Temp/tt-suite-temp-*`).
2. **Production Guard**:
   `tests/setup/node-setup.ts` validates that `TENDER_DATA_DIR` is set and does **not** resolve to the repository's production `data/` directory. If a test accidentally references `data/`, an immediate exception is thrown before any SQLite connection opens.
3. **Hermetic Offline Testing & 50 KB Fixture Cap**:
   Scraper and contract tests run against local static HTML fixtures in `tests/fixtures/portals/` (each verified $\le 50\text{ KB}$ and scrubbed of personal contact details) or programmatic PDF/DOCX buffers in `tests/fixtures/documents/buildFixtures.ts`. No live internet connections are required in automated test runs.

---

## Running Tests & Coverage

- **Toasts & Action Feedback**: `tests/ui/toast.test.tsx` covers live-region roles, auto-dismiss timing, hover pause, manual dismiss, id de-duplication, the visible-toast cap, reduced-motion entrance and the provider-less no-op; `tests/ui/app-feedback.test.tsx` drives `App` with a mocked API to prove failed actions raise toasts and that the Keywords dialogs stay open with inline errors when saving or deleting a domain fails. The same suite proves the Inbox/Pipeline first-load lifecycle: skeletons while loading (never the empty state), an error state with a working **Retry** on failure, and toasts (not skeletons) when an SSE-triggered background refresh fails.
- **Colour Contrast (`UI-5`)**: `tests/unit/contrast-tokens.test.ts` parses the light and dark token blocks in `src/client/index.css` and asserts WCAG AA (≥ 4.5:1) for every rendered text/background pair, including the `*-ink` tokens on solid status fills, and bans `text-white` / `text-amber-*` in client components.
- **Display Size & Type Scale**: `tests/ui/display-size.test.tsx` covers the `tt_display_size` preference (defaults, validation, blocked storage, `<html>` attribute), the Settings → Appearance control, the 13 / 14 / 16px body mapping and 11px floor read from `index.css`, and bans fixed `text-[Npx]` sizes in client code.
- **Resolution Smoke (Playwright)**: `tests/visual/resolution.spec.ts` (config `tests/visual/playwright.config.ts`, run with `npm run test:visual`) builds the client to a temp folder, serves it with `vite preview` on port 4317 (`TT_VISUAL_PORT`), and answers every `/api` call with deterministic `page.route` mocks (60 Inbox tenders, 12 Pipeline tenders, an amendment and a portal outage, both counted on the notification bell), so no database, scheduler, scan or network is involved. At 1366x768, 1536x864, 1920x1080, 2560x1440 and 3840x2160, with the Inbox measured at both Default and Compact display size, it asserts no horizontal or vertical window scroll, a non-scrolling main column on the Inbox, the list pane ending inside the viewport a minimum number of fully visible tender rows per viewport and display size (for example at least 8 at 1536x864 and 15 at 2560x1440 in Default), the three-column Inbox only at ≥1920px (list 420–640px, detail reading column ≤900px, Documents/Notes column beside it), plus no sideways scroll on the Pipeline and Pipeline columns no wider than 420px. A dark-mode run at 1366x768 opens the deadline strip and the sidebar Activity popover, checks that runway day labels stay inside their cells and that the window still does not scroll. Screenshots and `summary.json` (measured row counts) are written to the gitignored `tests/visual/screenshots/`. It uses the full Chromium build in headless mode (`TT_VISUAL_CHANNEL=msedge` or `chrome` switches to an installed browser). Vitest never picks these files up.
- **Settings Pages and Dark Mode (Playwright)**: `tests/visual/settings.spec.ts` opens every Settings section in light and dark at 1366, 1920 and 2560 px wide, checks there is no sideways scroll and that the section cards are one column below 1920px and two columns from 1920px, and blocks the app bundle to prove the inline boot script in `index.html` applies a saved (or system) dark theme and display size before first paint. `tests/ui/theme-boot-script.test.ts` runs that same script in jsdom for every stored theme, display size and system setting and checks it reaches the same result as `theme.ts` and `displaySize.ts`.
- **Saved Documents Rows (Playwright + Vitest)**: `tests/visual/documents.spec.ts` gives one Inbox tender three saved PDFs (a long label with a `BIDDING-DOCUMENT` chip, a `NOTICE` whose chip repeats its name, and one without a chip), opens it at 1366, 1536, 1920 and 2560 px wide, and checks that nothing in the name link spills past it, that **Preview** and **Download** keep their full labels, never intersect the name and stay inside the row. The same spec opens the document viewer at 1366 and 1920 px on a generated two-page PDF and checks that real pdf.js pages draw, fill the viewer's width, zoom out and back to **Fit width**, and page forward. `tests/ui/dossier-section.test.tsx` pins the row's wrap/truncate classes, the full-name tooltip, the hidden duplicate chip and the viewer's controls (with pdf.js replaced by a fake), including the fallback to the browser's own viewer; `tests/ui/document-viewer-model.test.ts` covers the URL, zoom-step and page helpers.
- **Speed and CI**: `vitest.config.ts` no longer pins `maxWorkers: 2`; plain runs use Vitest's CPU-based default, and only `test:coverage` pins `--maxWorkers=1` for deterministic V8 coverage. `.github/workflows/ci.yml` runs on `main` (push and pull request) with two parallel parts: the `test` job (lint, format check, `npm audit`, build, `test:coverage` with the `QA-2` floor) and a `browser` matrix that installs Playwright Chromium and runs `npm run test:visual -- resolution settings documents` and `npm run test:a11y`, uploading screenshots as artifacts.
- **Fit-to-window Shell**: `tests/ui/app-shell-layout.test.tsx` pins the layout contract (viewport-locked shell, scrolling main column, Inbox split panes filling the remaining height with no `100vh` calc); real geometry is measured by the Playwright resolution spec.
- **Inbox Bulk Actions**: `tests/ui/inbox-bulk-actions.test.tsx` proves **Delete now** and **Archive expired** open a confirmation (danger variant for delete), that Cancel changes nothing, and that the result toast reports full success or partial failures.
- **Today Page**: `tests/ui/today-screen.test.tsx` unit-tests the pure `todayData.ts` selectors (7-day closing window, 24-hour new matches, portal attention split, vault warning labels), renders `TodayScreen` (KPI cards, every card's empty state, opening tenders, Acknowledge, Launch browser, loading/error states) and drives `App` to prove new users start on Today with an unfiltered tender load while a saved section is kept.
- **Notification Centre**: `tests/ui/notification-centre.test.tsx` proves the bell count and label, `aria-expanded`/`aria-controls`, focus moving into the popover, Escape closing it and returning focus to the bell, outside-click close, every group's actions (open tender, Acknowledge, Launch browser, Review portals), the all-clear state, and the `HitlBanner` session dismissal that reappears when a different portal is blocked. `app.test.tsx` opens amendments and outages through the bell.
- **Pipeline outcomes & moves**: `tests/ui/pipeline-screen.test.tsx` covers the Lost outcome and win rate (`winRate`), the Lost confirmation, drag and drop between columns and onto _Passed and archived_, the **Move to…** menu, Alt+Arrow moves with Undo toasts, the Gantt range switcher and the inline result date; DB, retention and route suites prove Lost round-trips, stays out of closing-soon KPIs and is never purged.
- **Portals, Keywords, Firm Vault & Settings screens**: `tests/ui/portal-errors.test.ts` (plain-language portal problems), `tests/ui/keywords-tab.test.tsx` (word preview, search, `TokenInput`, and AI suggestion chips with fetch mocked), `tests/ui/vault-tab.test.tsx` (guided empty state, dialog forms, expiry chips) and `tests/ui/settings-nav.test.tsx` (section order with Danger zone last, arrow/Home/End keys, saved and unsaved state).
- **Command palette**: `tests/ui/command-palette.test.tsx` covers the command list and word filter, the combobox/listbox roles with `aria-activedescendant` and groups, arrow keys, Enter and Escape, scan/theme/display-size commands, and debounced tender search (two-character minimum, 8-result cap, opening the chosen tender); `tests/ui/app.test.tsx` opens and closes it with Ctrl+K from `App`.
- **Accessibility**: `tests/ui/accessibility.test.tsx` checks the skip link and focusable `<main>` landmark, the decorative logo, the row's _Unread_ text and `aria-current`, and Popover/Flyout trigger ARIA. `tests/visual/a11y.spec.ts` (`npm run test:a11y`, also part of `npm run test:visual`) runs axe-core with WCAG 2.x A/AA tags on Today, Inbox, Pipeline, Portals and Settings in light and dark, fails on serious or critical findings and writes every finding to `tests/visual/screenshots/a11y-summary.json`. Both Playwright specs share deterministic API mocks from `tests/visual/fixtures.ts`.
- **Render counts and smoothness**: `tests/ui/render-counts.test.tsx` counts Inbox row and Pipeline card renders through a spy on `getTenderDocProcessingState` (each row and card calls it once per render) and checks that selecting a row re-renders at most two rows, that quiet 30 s / 60 s clock ticks re-render no rows or cards, and that a passed deadline still hides the tender. It also covers long-list windowing with a mocked layout (only nearby rows rendered, `aria-setsize`/`aria-posinset`, scrolling, j/k past the rendered rows), the self-updating `DeadlineChip`, `deadlineBoundaryCrossed` and `createCoalescer`.
- **Inbox List Logic**: `tests/ui/inbox-filters.test.ts` unit-tests the pure `inboxFilters.ts` rules (closed-tender protection, 48-hour window, portal summary ordering, filters, three sort orders, review-first triage and the CSV export URL) without rendering React.
- **Local Origin Guard (`SEC-6`)**: `tests/api/local-origin-guard.test.ts` proves loopback-only `Host`, exact same-origin `Origin`, `Sec-Fetch-Site` gating, `TT_ALLOWED_HOSTS`, and the `403 FORBIDDEN` envelope on a cross-site backup download.
- **Secrets at Rest (`SEC-8`)**: `tests/db/secret-cipher.test.ts` proves seal/open round-trips, tamper and wrong-key rejection, legacy plaintext migration, transparent repository sealing, and (on Windows) DPAPI key-file creation. `tests/setup/node-setup.ts` pins `TT_SECRET_KEY` so other suites never call DPAPI.
- **Dossier Serving (`SEC-9`)**: `tests/api/routes.test.ts` proves every dossier response carries `nosniff`, PDFs render inline, and HTML/SVG dossiers are forced to download.
- **Session Cookie Files (`SEC-10`)**: `tests/scraper/portalAuth.test.ts` proves a successful login writes `cookies.txt` sealed, and `tests/db/secret-cipher.test.ts` proves `sealLegacySessionFiles` seals plaintext files in place exactly once. `tests/scraper/hitlSessionStore.test.ts` proves the HITL browser state round-trips sealed (no plaintext cookie or local-storage value on disk), that plaintext or corrupt state files are ignored, and that a legacy Chromium profile is converted and deleted (or deleted when unreadable) while the sealed files stay; `tests/scraper/playwright.test.ts` proves the window is seeded from and saved to that state on load, last-tab close, verify, relaunch and shutdown.
- **AI keyword suggestions**: `tests/unit/keyword-assistant.test.ts` (Gemini mocked: Flash-Lite-only model list, no Urdu in prompts, local match counts, plural/duplicate filtering, `missed` semantic-only tender discovery, `starter` sentence-to-domain drafting, Passed-tender ignore words with the "also hides" count, 30-day cache and pruning, daily cap, `no_key`/`disabled`/`unavailable`/`no_missed`) and `tests/api/keyword-assist-routes.test.ts` (`POST /api/tracks/suggest` validation across all 4 modes and `no_key`, the switch and cap through `GET`/`POST /api/system/ingest-budgets` and `/api/storage`).
- **Routes, Contracts & PDF Benchmark**: `tests/api/routes.test.ts` covers `/api/tenders/*`, `/api/portals/*`, `/api/tracks/*`, `/api/scan/*`, `/api/system/*`, `/api/vault/*`, `/api/proposals/*`, CSV formula neutralization, and dossier path-safety; `tests/unit/pdf-benchmark.test.ts` benchmarks deterministic local vs. Vision PDF extraction fixtures in isolation.

```powershell
# Run full quality gate (scripts/verify.ts): the three type checks, oxlint, the Prettier check and both production
# builds run in parallel; the Vitest suites run once those pass. Prints each step's time; exits non-zero on any failure.
npm run verify

# Run all unit, db, scraper, API, and UI tests
npm test

# Run tests in watch mode during development
npm run test:watch

# Browser specs (Playwright, separate from Vitest): resolution, Settings/dark mode and axe a11y specs
npm run test:visual
# Only the axe accessibility spec
npm run test:a11y

# Run tests with V8 coverage; fails below the QA-2 floor (CI runs this instead of npm test)
npm run test:coverage

# Run TypeScript type check only
npm run typecheck

# Run type check plus oxlint static analysis (.oxlintrc.json; no-empty, rules-of-hooks, Vitest rules are errors)
npm run lint

# Apply oxlint auto-fixes / Prettier formatting, or only check formatting
npm run lint:fix
npm run format
npm run format:check

# Build production client and server bundles
npm run build

# Probe live connectivity against all 23 canonical procurement portals
npm run probe:portals
```
