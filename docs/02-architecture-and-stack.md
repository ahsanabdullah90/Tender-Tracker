# 02. Architecture & Technology Stack

## High-Level System Architecture

Tender Tracker is architected as an integrated single-process Node.js application pairing an Express REST/SSE backend with a React 19 single-page application (SPA) bundled via Vite. The server orchestrates self-healing crawling routines, database transactions, background schedulers, document retrieval, multi-model AI extraction, and Playwright automation, while the client renders a responsive operational cockpit.

```mermaid
graph TD
    subgraph Client [Browser Client: React 19 + Tailwind v4]
        AppShell[App.tsx & AppShell.tsx: Root State, Sidebar Network Status & SSE]
        Today[TodayScreen.tsx & src/client/components/today/: Start page with KPI cards, deadlines, amendments, portals, vault warnings]
        Notify[NotificationCentre.tsx: Header bell popover for amendments, outages & HITL, plus the one HITL banner]
        Palette[CommandPalette.tsx: Ctrl+K palette - go to sections, search and open tenders, scan, theme and display size]
        Inbox[InboxScreen.tsx & src/client/components/inbox/: Detail, AddTenderModal, TenderRow, DeadlineRunway]
        Pipeline[PipelineScreen.tsx: Kanban Board & 5/8/12-Week Gantt]
        Sources[SourcesScreen.tsx: Keywords, Portals & Data Mgmt]
    end

    subgraph Server [Backend Engine: Express on Node 22+]
        API["src/server/routes/*.routes.ts: Validated REST, Auth, Digest & Uniform Errors (validation.ts, httpErrors.ts)"]
        SSEHub[SSE Stream /api/scan/stream & /api/scan/progress]
        Scheduler[context.ts, scheduler.ts & retention.ts: RuntimeContext, Cron, Digest & Worker Trigger]
        NetworkMonitor[networkMonitor.ts: Connectivity Health & Task Gating]
        Crawler[crawlerEngine.ts, scanState.ts & baseScraper.ts: Scan Orchestrator & ScanStateStore]
        IngestPipeline[ingestPipeline.ts: Dedup, Staging, Rescan & Ingestion Decisions]
        PortalParsers[portalParsers.ts, dateParser.ts, trackMatcher.ts & portalList.ts]
        HTMLFetcher[htmlFetcher.ts & crawlerDeps.ts: Redirect-Aware HTTP & Typed CrawlerPorts]
        TenderAnalysis[tenderAnalysis.ts: Detail Page & On-Demand Analysis]
        Healer[healer.ts: 7-Rule Guarded URL Healer & Link Scorer]
        DocExtractor[documentExtractor.ts & documentApply.ts: Local PDF/DOCX + Vision/OCR]
        IngestWorker[ingestWorker.ts & ingestBudget.ts: Durable Retry Queue & Budgets]
        Deduplicator[deduplicator.ts & referenceNo.ts: 3-Tier Ref, Bigram & MiniLM Matcher]
        Embedding[embeddingService.ts & embeddingBackfill.ts: 384-D MiniLM Vector Spaces]
        DossierMgr[dossierManager.ts & dossierStore.ts: Abortable Cache & Reconciler]
        Repos[src/server/db/repositories/*.ts, migrations.ts & schema.ts: Versioned SQLite Layer]
        OCR[ocrService.ts & localOcrService.ts: 4-Model Gemini Pool + Offline Tesseract OCR]
        URLSafety[urlSafety.ts & logger.ts: SEC-5 SSRF Guard & Secret-Redacting Logs]
        BrowserEngine[playwrightEngine.ts & portalAuth.ts]
    end

    subgraph Storage [Local Persistence Layer]
        DB[(SQLite WAL: data/tender_tracker.db)]
        DossierStorage[data/dossiers/]
        SessionStorage[data/sessions/]
        BackupStorage[data/backups/]
        RuntimeCaches[data/logs/, data/models/, data/tessdata/ & data/app-profile/]
    end

    subgraph External [External Web & AI Services]
        GovPortals[23 Canonical Procurement Portals]
        GeminiAPI[Google AI Studio: 4-Model Failover Pool]
    end

    AppShell -->|REST Fetch & Network Check| API
    AppShell -->|EventSource| SSEHub
    Inbox -->|Trigger AI / Upload / Triage| API
    Pipeline -->|Stage Transition / Notes| API
    Sources -->|Edit Portal / Retry Scan / Backup| API

    API --> DB
    API --> Crawler
    API --> NetworkMonitor
    API --> OCR
    API --> BrowserEngine
    Scheduler --> Crawler
    Scheduler --> NetworkMonitor
    Crawler --> NetworkMonitor
    Crawler -->|Broadcast Progress| SSEHub
    Crawler -->|Fetch & Parse| GovPortals
    Crawler -->|On HTTP 404/410/500 only| Healer
    Healer -->|Root Probe & Nav Scoring| GovPortals
    Healer <-->|Link Discovery & DOM Extraction| OCR
    Healer -->|Save Healed URL| DB
    Crawler --> BrowserEngine
    BrowserEngine --> GovPortals
    BrowserEngine --> SessionStorage
    Crawler --> Deduplicator
    Deduplicator --> DB
    Crawler --> DossierMgr
    DossierMgr --> DossierStorage
    DossierMgr --> OCR
    OCR --> GeminiAPI
    API --> BackupStorage
    API -.-> RuntimeCaches
```

---

## How Application Segments Communicate With Each Other

### 1. Frontend UI $\leftrightarrow$ Express REST & SSE Backend (`src/client/App.tsx` & `src/client/components/AppShell.tsx` $\leftrightarrow$ `src/server/routes/*.routes.ts`)

- **Initial Hydration & Network Health Polling**:
  When `App.tsx` mounts, it fetches `/api/tenders`, `/api/tracks`, `/api/portals`, `/api/corrigenda`, and `/api/kpis`, polls `/api/system/network` every 60 seconds (plus on window focus, `online`/`offline` browser transitions, and manual **Recheck** via `POST /api/system/network/check`), and opens a persistent `EventSource` connection to `/api/scan/stream` (alias `/api/scan/progress`).
- **Runtime Schema Validation & Uniform Error Envelopes (`validation.ts` & `httpErrors.ts`)**:
  Request bodies and query parameters are parsed by the zero-dependency schema engine (`v.*`, `validateBody`, `validateQuery`, `getValidatedBody`, `getValidatedQuery` in `src/server/routes/validation.ts`), enforcing plain-object checking, unknown-key stripping, strict boolean/numeric bounds, and `SEC-5` external HTTP(S) URL safety. Route failures and Express body-parser faults flow through `AppHttpError`, `sendError`, and the centralized `errorHandler` middleware (`src/server/routes/httpErrors.ts`) into a uniform `{ success: false, error, message, code, details? }` payload.
- **Sidebar Network Indicator & Accessible Announcements (`AppShell.tsx`)**:
  The sidebar footer keeps one status line, **Scan now** + **Deep** and the theme switch. The status line (`data-testid="activity-status"`, a `Flyout` trigger named "Activity: …") shows the scan or sync state, "Offline · scans paused" or "Slow network", and small icons for processing documents, network trouble, a stale full scan or a paused scan. Its **Activity** popover (`keepMounted`, so the existing `network-status-indicator`, `network-status-detail`, `last-full-scan-indicator`, `active-workers`, `scan-deferred`, `doc-queue-indicator` and `scan-paused-reason` test ids stay in the DOM) holds live network health (`Healthy`, `Slow`, `Offline`) with shape-distinct icons and **Recheck**, full-scan age, workers, deferred documents, the document queue card and the paused reason. `aria-describedby` scan-button context, `forced-colors` borders, `motion-safe` animations and the centralized off-control `role="status"` / `role="alert"` live regions (outside the popover) are unchanged.
- **Real-Time Scan & Document Queue Telemetry (`scanState.ts`)**:
  `ScanStateStore` (`src/server/scrapers/scanState.ts`, process default `scanState`) encapsulates scan status, start-lock exclusivity, per-tender document-fetch ref-counting, and immutable cloned snapshots (`getSnapshot()`). Whenever `crawlerEngine.ts` or `ingestWorker.ts` updates scan or `docQueue` state, `ScanStateStore` pushes a typed JSON frame (`scan_progress`, `doc_queue_progress`, or `documents_updated`) over SSE to subscribed listeners (`subscribe` / `addProgressListener`). When a scan finishes (`isScanning` transitions to `false`) or when `documents_updated` arrives from `drainDocumentQueue()`, `App.tsx` automatically refreshes tenders, KPIs, and corrigenda so newly cached documents appear live without a manual reload.
- **Portals Management & Error Diagnostics (`SourcesScreen.tsx`)**:
  - Displays each portal's live status badge (`Online`, `Action needed`, `Selector broken`, `Connection error`) and surfaces the exact failure cause (`Reason: <last_error_message>`) directly below the website address.
  - Provides a simplified two-field Edit Dialog (**Portal name** and **Website address**). Saving sends `PUT /api/portals/:portalId`, which updates both `tenders_url` and derived `base_url` in SQLite and clears stale error states.

### 2. Crawler Engine, Runtime Context & Scraper Submodules (`src/server/scrapers/` & `src/server/runtime/`)

`src/server/runtime/context.ts` exposes `RuntimeContext` (`createRuntimeContext` / `getDefaultRuntimeContext`), composing isolated or process-default instances of `ScanStateStore` (`scanState.ts`), `NetworkMonitor` (`networkMonitor.ts`), `PlaywrightManager` (`playwrightEngine.ts`), `SchedulerController` (`scheduler.ts`), and queue/scan runners instead of mutable global `*Deps` bags. Within `src/server/scrapers/`, `crawlerDeps.ts` defines typed `CrawlerPorts` (`configureCrawlerPorts`, `getCrawlerPorts`, `isUsingRealFetchTransport`, `fetchHtmlSmart`, `postFormSmart`) for transport and dossier injection. When `startCrawlerScan()` in `crawlerEngine.ts` runs a multi-portal scan, it enforces **Two-Phase Scan Execution** (`isStatutoryPortal`): Phase 1 completes all 7 statutory boards (`epms_ppra`, `punjab_eproc`, `sppra`, `bppra`, `kppra`, `gilgit`, `ajk_ppra`) before Phase 2 scans individual agency boards (`psdf`, `pseb`, `fde`, `mofept`, `peef`, etc.). Each portal is processed via `scrapePortal(portal)` across four coordinated stages:

1. **Stage 1 — Redirect-Aware Fetch (`src/server/scrapers/htmlFetcher.ts`)**:
   - Connects using `sslTolerantAgent` and `HUMAN_CHROME_HEADERS`, following up to 5 HTTP 301/302 redirects across domains and custom ports (such as `https://bppra.gob.pk` $\rightarrow$ `https://bpptwo.vdc.services:5451/`) and returning `{ html, finalUrl }`.
   - Portals with a `pagination` setting in `PORTAL_DEFINITIONS` are read across several listing pages, up to that portal's `maxPages` bound. The number of pages read is stored in `portal_health.pages_scanned`.
2. **Stage 2 — Deterministic Multi-Pattern DOM Parsing (`src/server/scrapers/portalParsers.ts`)**:
   - Checks for Cloudflare Turnstile / CAPTCHA challenges and unauthenticated login walls first.
   - Applies specialized extractors for NDMA (`.tender-card`), FDE (`h3.package-title`), PSDF (`.inner-advertisement-listing-box`), **BPPRA ePPS Multi-Row tables** (`tr.tender-row-main` + sibling `tr.tender-row-dates`), standard Drupal/GridView tables, and WordPress PDF directories.
3. **Stage 3 — Adaptive AI HTML Layout Extraction (`src/server/scrapers/portalParsers.ts`)**:
   - If deterministic selectors return `0` items on an HTTP 200 page that has procurement signal words (`tender`, `procurement`, `rfp`, `bid`, `nit`, `deadline`) and is not an explicit empty table (`"No active tenders"`), `compactHtmlForAiExtraction()` strips scripts/styles/menus while converting `<a href="...">Label</a>` into inline `[Label](resolvedUrl)` markdown.
   - Sends the compacted digest to `extractTenderListFromHtmlWithAI()` in `ocrService.ts` to extract structured `RawScrapedItem[]` records.
4. **Stage 4 — Guarded Autonomous URL Healer (`src/server/scrapers/healer.ts`)**:
   - Governed by the **7 Anti-Corruption Rules** (`AGENTS.md §2`): triggered strictly on dead-link HTTP 404/410/500 errors or manual operator request (`POST /api/portals/:id/heal`), and **never** on HTTP 200 0-item scans, TLS resets, or network timeouts.
   - Enforces registrable domain boundaries, anti-downgrade path guards, clean origin `base_url` normalization, and quality-verified yield proof ($\ge 2$ items, or 1 item with a closing date + reference/attachment) before persisting a healed address.

### 3. Ingestion Decisions & Pipeline Ingestion (`src/server/scrapers/ingestPipeline.ts`)

**Re-scan path first.** Before anything else, `processAndSaveTender` computes the deterministic tender id (`computeTenderId`) and checks whether that tender is already stored. If it is, the item goes through `applyRescanToExistingTender`: the row is never switched back to `staging`, never deleted, and its pipeline stage and operator notes are never overwritten. Only new items continue through the steps below. On-demand AI document analysis is isolated in `src/server/scrapers/tenderAnalysis.ts`. Full rules are in [`06-pipeline-and-workflow.md`](./06-pipeline-and-workflow.md).

1. **Hybrid Track Matching (`matchTracks` & `embeddingService.ts`)**:
   - Evaluates each scraped item against active `domain_tracks` using positive/negative keywords and 384-dimensional `all-MiniLM-L6-v2` semantic embeddings (`model`-tagged vs `fast`-tagged vector spaces are never mixed).
2. **3-Tier Canonical Deduplication (`src/server/services/deduplicator.ts`)**:
   - Checks `findCanonicalMatch()` across Tier 1 (normalized `reference_no`), Tier 2 ($\ge 0.85$ bigram Dice-coefficient title similarity within 1.5 days, plus strict undated-vs-dated cross-portal matching at $\text{Dice} \ge 0.90$ with $\text{orgSim} \ge 0.50$ or $\text{Dice} \ge 0.94$ when `!titlesAreDistinguishable`), and Tier 3 (same-space semantic vector cosine similarity).
   - Tier 2 and Tier 3 similarity matching only considers tenders from other portals; a tender's own portal is excluded from the candidate search.
   - On a duplicate match: the other portal is appended to `secondary_sources` and any new document links are queued for the background worker.
   - The stored deadline may change only when the listing is known to describe the same tender: the same source, or a Tier 1 reference-number match (rule `A4`). In that case `applyRescannedDeadline` logs a `deadline_extension` corrigendum if the scanned deadline falls on a later PKT calendar day, and flags `needs_review = 1` (`deadline_moved_earlier`) if it falls on an earlier day, keeping the stored deadline. A Tier 2 or Tier 3 similarity match never changes the deadline; its date is only recorded on the secondary source.
3. **Staging & Upfront Document Verification (`processAndSaveTender` & `documentExtractor.ts`)**:
   - When a tender is undated (`!closingDate`) and has candidate documents while the scan has upfront time budget remaining (`ingestBudget.ts`), the row is first inserted with `ingestion_status = 'staging'` (hidden from Inbox/Pipeline/KPI queries via `NOT_STAGING_SQL`). Dated tenders (whether direct PDF or detail-page links) insert immediately as `'ready'` so scans stay fast without exhausting the upfront budget.
   - A listing that matches no active domain track but has documents attached is held as `ingestion_status = 'awaiting_scope'` (also hidden). Once the worker has read its documents it is released to `ready` if a track matches, or deleted with `reason = 'no-track-match'` if none does. Unresolved rows are purged by retention after 3 days.
   - Up to 2 priority-sorted documents (corrigenda first, then RFPs/notices) are downloaded with an `AbortSignal` timeout and streaming `maxFileBytes` cap (`dossierManager.ts`) and read locally first via `pdfjs-dist` / `mammoth` (`documentExtractor.ts`). Gemini Vision is invoked only for scanned/image documents within the scan's Vision call cap.
   - `resolveCanonicalDeadline()` reconciles listing and document deadlines (recording `deadline_source` and `deadline_confidence`), re-scores domain tracks against extracted scope text, and applies Rules `B6` (past deadline), `B6b` (>90-day undated notice), and `B6c` (prior-year-only references). Rejected staging rows are deleted via `deleteStagedTender()` and recorded in `deleted_tenders`; passing rows are promoted to `ingestion_status = 'ready'`.
4. **Durable Prioritized Background Document Queue (`ingestWorker.ts`, `ingestJobsRepo.ts` & `dossierStore.ts`)**:
   - Dated tenders' attachments, dedicated detail-page discovery jobs (`DETAIL_DISCOVER_LABEL` for `epms_ppra` and `fde`), remaining documents beyond the upfront cap, timed-out downloads, and scanned documents deferred by the per-scan Vision cap are enqueued in `document_ingest_jobs` (plus persisted in `tenders.attachment_urls`). Re-scans skip URLs already present in `cached_dossiers`.
   - All downloaded and uploaded documents are stored atomically via `saveTenderDocument` (`dossierStore.ts`) under the unified canonical naming rule `{PORTAL}_{Ref_or_Title}_{DocType}-{N}{-vK}.{ext}` (capped at 100 chars), classifying `docType` from URL path clues (`/BiddingDocuments/`, `/BOQManual/`, `/Tenders/`), headers, and extracted PDF headings (`inferDocTypeFromText`) with `renameDossierToCanonical`.
   - `claimDueJobs()` prioritizes tracked/bookmarked `ready` tenders first, then open Inbox (`ready`) tenders ordered by soonest closing deadline, and finally hidden `awaiting_scope` listings.
   - `drainDocumentQueue()` runs immediately after every scan finishes (`scanState.onScanFinished` wired in `SchedulerController`), 4 seconds after startup (following idempotent `migrateDossierFilenames`, `recheckEarlierDeadlineReviewTenders`, and local `reclassifyExistingDossiersFromText`), and every 2 minutes via `scheduler.ts` (when no scan is active and network health is `online`), processing up to 3 distinct tenders concurrently (`DEFAULT_DOC_WORKER_CONCURRENCY = 3`) while keeping jobs within a single tender sequential, broadcasting live `doc_queue_progress` / `documents_updated` SSE events, and retrying transient errors with 2 $\rightarrow$ 10 $\rightarrow$ 30 minute backoff.

---

## Technology Stack

### Runtime & Core Frameworks

- **Runtime**: Node.js v22+ (LTS).
- **Backend Framework**: Express v4 (`server.ts`, modularized via `createApp()`).
- **Frontend Framework**: React v19 with React DOM.
- **Build Tool**: Vite v8 with `@vitejs/plugin-react` and `@tailwindcss/vite`.
- **Styling**: Tailwind CSS v4 using semantic design tokens defined in `src/client/index.css` and `src/client/theme.ts`. Text on solid status fills uses the paired `--danger-ink` / `--warn-ink` / `--ok-ink` tokens (`text-danger-ink` etc.; white in light, near-black in dark) instead of hard-coded `text-white` or Tailwind palette colours, so every pair stays at or above WCAG AA in both themes (proved by `tests/unit/contrast-tokens.test.ts`).
- **Icons**: Lucide React.
- **Language**: TypeScript throughout client, server, shared types (`src/shared/types.ts`), and test suites.

### Data & Persistence

- **Database**: SQLite 3 using `better-sqlite3`.
- **Journal Mode**: Write-Ahead Logging (`PRAGMA journal_mode = WAL`) for concurrent reads and writes without blocking.
- **Schema & Versioned Migrations**: Transactional `PRAGMA user_version` migration engine in `src/server/db/migrations.ts` (`runMigrations`, `getSchemaVersion`, `setSchemaVersion`, `addColumnIfMissing`) executing ordered `v1`–`v10` `SCHEMA_MIGRATIONS` (`LATEST_SCHEMA_VERSION = 10`) in `src/server/db/schema.ts` with atomic per-migration rollback, forward-version guard, steady-state fast-path skipping, safe idempotent legacy `user_version = 0` upgrades, and always-run idempotent track/portal seeding (`seedDefaultDomainTracks`, `seedPortalHealth`), exported via `src/server/db/index.ts`.

### Full Module Inventory (Client, Shared & Server)

Every source module lives cleanly inside its designated domain directory under `src/`:

- **Client UI (`src/client/`)**: `main.tsx`, `App.tsx` (app shell state and screen routing; helpers in `components/app/`: `appState.ts` reads and migrates the saved section and validates network status), `theme.ts`, `displaySize.ts` (Compact / Default / Large Display size preference saved in `localStorage` key `tt_display_size`, applied as `data-display-size` on `<html>` before the first render; `index.css` also declares a `compact:` Tailwind variant keyed to that attribute, used by `TenderRow.tsx` for one-line titles and tighter padding; `index.css` scales the root font-size so all rem-based text and spacing follow), `index.css` (tokens plus the rem-based small type scale `text-2xs` (11px floor) / `text-caption` / `text-body-sm` that replaces fixed `text-[Npx]` sizes), `ui/index.tsx` (design primitives; the overlay primitives `useEscape`, `useModalFocusTrap`, `Dialog`, `SlideOver`, `Flyout`, `MenuButton` and `Popover` live in `ui/overlays.tsx` and are re-exported, including `Flyout` (non-modal anchored panel: `aria-expanded`/`aria-controls` trigger, focus moves in on open, Escape closes and returns focus, outside click or tabbing away closes, optional `keepMounted`), `MenuButton` (WAI-ARIA menu button: `aria-haspopup="menu"` trigger, `role="menu"` of `menuitem` buttons or links, Arrow/Home/End navigation that skips disabled items, Escape returns focus, Tab or outside click closes; used for the detail **More** menu), `Skeleton`, `LoadingRegion` and the `LoadState` first-load lifecycle that `App.tsx` tracks per view and passes to the Inbox and Pipeline), `ui/toast.tsx` (`ToastProvider`/`useToast`: accessible bottom-right notifications, polite `role="status"` for success/info and `role="alert"` for errors, id-deduplicated, an optional inline `action` such as **Undo**, auto-dismiss with hover/focus pause, safe no-op without a provider), shared client helpers (`utils/format.ts`, `utils/apiClient.ts`, `utils/coalesce.ts` (`createCoalescer`: leading-edge throttle that folds bursts of SSE `documents_updated` events into at most one refresh per 1.5 s window), `utils/restoreSignal.ts` (marks a restore started in this tab so the SSE `data_restored` reload notice is shown only in the other tabs), `utils/portalErrors.ts` (plain-language text for scraper error codes on the Portals page), `utils/hooks.ts` (`useLatestRef`: latest-value ref written in a layout effect so renders stay pure; `useResetOnChange`: render-phase state reset when a prop changes, replacing reset effects; `useTick`: a re-rendering clock so components never call `Date.now()` during render)), top-level screens/chrome (`components/AppShell.tsx` (viewport-locked `h-dvh` shell: the window never scrolls, the `main-column` does; the Inbox list/detail split fills the remaining height at `lg+`), `components/NotificationCentre.tsx` (`NotificationCentre`: bell button with a count in every page header (`headerActions` slot) opening a `Flyout` popover that lists unacknowledged amendments (open tender / Acknowledge), portals needing human verification (Launch browser) and portals not responding (Review portals); `HitlBanner`: the only permanent banner, for portals needing human verification, dismissible for the browser session via `sessionStorage` key `tt_hitl_banner_dismissed` until a different set of portals is blocked; `describeAmendment`), `components/TodayScreen.tsx` (default start page for new users: the five KPI cards plus Closing in the next 7 days, New matches (last 24 hours), Amendments to acknowledge, Portals needing attention and Firm Vault certificate warnings, each with an empty state; it reuses `/api/tenders` (unfiltered), `/api/kpis`, `/api/corrigenda`, `/api/portals` and `/api/vault/warnings` and opens tenders through `App`'s `handleSelectTenderById`), `components/today/todayData.ts` (pure Today selectors: `closingWithinDays`, `newMatchesSince`, `portalsNeedingAttention`, `describeVaultWarning`), `components/InboxScreen.tsx`, `components/PipelineScreen.tsx`, `components/SourcesScreen.tsx`, `components/PortalCredentialsModal.tsx`), Sources submodules (`components/sources/shared.tsx`, `AppearanceSection.tsx` (Settings & data → Appearance: Display size control), `KeywordsTab.tsx` (search, first 12 words per list with **Show all (N)**), `TokenInput.tsx` (word-list editor: Enter/comma adds, paste splits, × removes; saves the same `string[]` as before), `PortalsTab.tsx`, `VaultTab.tsx` (with the add/edit company dialog in `vault/CompanyFormDialog.tsx`, the duplicate card review in `vault/DuplicateCardsReview.tsx` and the Verified facts panel in `vault/VerifiedFactsPanel.tsx`), `DataTab.tsx` (Settings & data: one tablist shown as top tabs below 1280px and a left sub-nav at `xl`, five sections Appearance / AI & quotas / Alerts & export / Storage & logs / Danger zone, per-section unsaved-changes state from `onDirtyChange`), `DangerZonePanel.tsx` (Clear Inbox and Erase all data with confirmations), `AiSettingsPanel.tsx`, `AlertsExportPanel.tsx` (with the tray notification and USD → PKR rate sections in `AlertSettingsSections.tsx`), `StorageLogsPanel.tsx` (with the typed-confirmation `RestoreBackupDialog.tsx`)), pipeline submodules (`components/pipeline/pipelineModel.ts` (stages, board columns, win rate, move rules), `PipelineBoard.tsx` (kanban cards, drop zones, skeleton), `PipelineGantt.tsx` (5/8/12-week timeline), `PassConfirmModal.tsx`, `LostConfirmModal.tsx` (confirms a submitted bid as Lost; nothing is slimmed or deleted)), and Inbox submodules (`components/inbox/Detail.tsx` (the detail body is a CSS `@container`; when it is at least 1000px wide, as on the Inbox at ≥1920px, the Overview splits into a reading column capped at 900px and a side column with Documents and Notes, otherwise the sections stack in their usual order), `DetailHeader.tsx` (detail title block and action bar, fixed above the scrolling body: Track / Watch / Pass or Pipeline stage buttons, Bookmark and Open on portal icon buttons, and a `MenuButton` "More" with Fetch documents, Retry document fetch, Refresh info, Copy summary, Add to calendar (.ics) and Delete tender), `DetailSummarySection.tsx`, `DossierSection.tsx`, `ComplianceGapSection.tsx`, `ProposalStudioSection.tsx`, `AgencyHistoryCard.tsx` (Upgrade 5.2 collapsible agency history on the Overview sub-tab, loaded on first expand), `StandaloneTenderDetail.tsx` (follow-up F2: a slide-over that loads any tender by id from `GET /api/tenders/:id`, whatever its stage, for Agency History links and command palette results, with a _Show in Inbox / Pipeline_ action), `detailHelpers.ts`, `AddTenderModal.tsx`, `TenderRow.tsx` (memoised; one stable `onSelect(id)` serves every row), `TenderList.tsx` (the Inbox list: renders every row up to 200, and above that only the rows near the visible part of the pane, with measured-height spacers, `aria-setsize`/`aria-posinset`, and scroll-to-row when j/k selects a row that is not rendered), `DeadlineRunway.tsx` (15-day closing-dates strip: `buildRunwayDays` buckets by PKT day, `DeadlineStripToggle` "Closing in 15 days: N" control in the filter row, collapsed by default with the open state in `localStorage` `tt_deadline_strip_open`; cells have a minimum width and scroll inside the strip rather than overlap), `DeleteTenderModal.tsx`, `HighlightedDescription.tsx`, `inboxFilters.ts` (pure, unit-tested Inbox list logic: closed-tender rule, portal summary, filters, urgency/score/newest sort, triage order, CSV export URL), `InboxFilterBar.tsx` (the Inbox's single filter row: searchable Portal dropdown (a `Flyout`) with per-portal counts and unread badges, one Domain select, `aria-pressed` toggles for Closing ≤48h / Watching / Unread / Bookmarked / Amended, removable chips for portal, domain, closing date and search plus Clear all, and a "Sort:" popover holding sort order, Show closed and Manage keywords), `ShortcutsDialog.tsx` (`INBOX_SHORTCUTS` table shown in a "Keyboard shortcuts" dialog from the Inbox "?" button or the `?` key), `UndoToast.tsx`, `index.ts`).
- **Shared (`src/shared/`)**: `types.ts` (isomorphic TypeScript domain types shared between React client and Express server), `pktDate.ts` (canonical PKT calendar-day and deadline-day helpers), `currency.ts` (pure `estimated_value` parser `parseEstimatedValueToPkr` for PKR/Rs./Million/Crore/Lac/Billion/USD with conservative `null` on ranges, plus `formatPkrCompact`; Upgrade 4.2), `documentUtils.ts` (pure URL/origin normalization, text normalization, and document/corrigendum/image predicates), `errors.ts` (`describeError`, `reportIgnoredError`: the single way to record an error the caller deliberately recovers from; expected failures use `catch { /* reason */ }` instead, and empty `catch {}` blocks are banned by the `no-empty` lint rule).
- **Domain (`src/server/domain/`)**: `dateParser.ts`, `detailDiscovery.ts`, `embeddingService.ts`, `embeddingVocabulary.ts` (procurement concept clusters and stop words for the fast embedding), `fileUtils.ts`, `paths.ts`, `portalList.ts`, `referenceNo.ts`, `tlsTransport.ts`, `trackMatcher.ts`, `zipArchive.ts` (zero-dependency PKZIP full backup bundler).
- **Database (`src/server/db/`)**: `connection.ts`, `migrations.ts` (`PRAGMA user_version` migration runner & column/table introspection), `schema.ts` (ordered `SCHEMA_MIGRATIONS` v1–v10, `LATEST_SCHEMA_VERSION`, `initDatabase`, re-exporting the seeders and audit cleanup), `seeders.ts` (idempotent `seedDefaultDomainTracks` and `seedPortalHealth`), `auditCleanup.ts` (`runAuditCleanup` / `runAuditCleanupOnce` startup data repairs), `secretCipher.ts` (AES-256-GCM at-rest sealing of AI keys, SMTP password and portal passwords/cookies under a DPAPI-wrapped `data/secret.key`, plus the idempotent `sealLegacySecrets` startup pass), `rowTypes.ts` (typed raw SQLite row shapes `CountRow`, `TenderRow`, `PortalHealthRow`, `DomainTrackRow`, `KnowledgeCardRow`, `ProposalDraftRow`, and `SqlValue` bind parameters, replacing `as any` row casts), `index.ts`, and domain repositories `repositories/tendersRepo.ts`, `repositories/tenderIngestRepo.ts`, `repositories/tenderLifecycleRepo.ts`, `repositories/portalsRepo.ts`, `repositories/tracksRepo.ts`, `repositories/systemRepo.ts` (AI keys, FX rate, toast alert settings, KPIs, storage; re-exports the settings, digest and backup repositories), `repositories/appSettingsRepo.ts` (`getAppSetting` / `setAppSetting`, sealing `SECRET_SETTING_KEYS`), `repositories/digestRepo.ts` (closing alerts digest and webhook/SMTP digest settings), `repositories/backupRepo.ts` (online backup, bundle listing and one-click `restoreBackupBundle`), `repositories/agencyHistoryRepo.ts` (`normalizeAgencyName`, `getAgencyHistorySummary`), `repositories/ingestJobsRepo.ts`, `repositories/firmVaultRepo.ts`, `repositories/vaultCardMergeRepo.ts` (duplicate card detection and transactional merge), `repositories/proposalsRepo.ts`.
- **Routes (`src/server/routes/`)**: `index.ts` mounting `tenders.routes.ts`, `portals.routes.ts`, `tracks.routes.ts`, `scan.routes.ts`, `firmVault.routes.ts`, `proposals.routes.ts`, and `system.routes.ts` (with its request schemas in `systemSchemas.ts`, CSV/ICS exports in `systemExportRoutes.ts` and backup/restore endpoints in `systemBackupRoutes.ts`), plus `httpErrors.ts` (`ApiErrorCode`, `ApiErrorEnvelope`, `AppHttpError`, `sendError`, `errorHandler`), `validation.ts` (zero-dependency `v.*` schema engine, `validateBody`, `validateQuery`, `getValidatedBody`, `getValidatedQuery`), `routeUtils.ts` (re-exports, `asyncHandler`, and payload/key helpers), and `localOriginGuard.ts` (`localOriginGuard` middleware mounted first in `createApp()`: loopback-only `Host`, exact same-origin `Origin`, and `Sec-Fetch-Site` of `same-origin`/`none`, blocking DNS-rebinding, CSRF and cross-site backup downloads; extra hostnames via `TT_ALLOWED_HOSTS`).
- **Runtime (`src/server/runtime/`)**: `context.ts` (`RuntimeContext`, `createRuntimeContext`, `getDefaultRuntimeContext` for isolated dependency injection), `ingestWorker.ts` (`IngestWorker` durable document queue worker), and `scheduler.ts` (`SchedulerController` cron scans, catch-up triggers, daily digest dispatch, and startup hygiene).
- **Scrapers (`src/server/scrapers/`)**: pluggable `PortalAdapter` registry under `adapters/` (`types.ts`, `guards.ts`, `genericAdapter.ts`, `epmsPpraAdapter.ts`, `punjabEprocAdapter.ts`, `sppraAdapter.ts`, `kppraAdapter.ts`, `bppraAdapter.ts`, `gbppraAdapter.ts`, `ajkPpraAdapter.ts`, `brightspyreAdapter.ts`, `tenderServicesAdapter.ts`, `undpAdapter.ts`, `worldbankAdapter.ts`, `adbAdapter.ts`, `agencyAdapters.ts`, `registry.ts`), plus `baseScraper.ts`, `bppraScraper.ts` (BPPRA scan orchestration and `fetchBppraDetailMetadata`, re-exporting the `bppra/` helpers), `bppra/bppraUrls.ts` (endpoints, URL normalisation, report-target parsing), `bppra/bppraReportParsers.ts` (NIT, RFP and PQN `:9446` report parsers), `bppra/bppraListing.ts` (HTML listing parsing and merge), `bppra/bppraBlazor.ts` (headless Blazor pagination), `crawlerDeps.ts` (typed `CrawlerPorts`, `configureCrawlerPorts`, `fetchHtmlSmart`, `postFormSmart`, `isUsingRealFetchTransport`), `crawlerEngine.ts`, `healer.ts`, `htmlFetcher.ts`, `ingestPipeline.ts` (`processAndSaveTender` orchestration, re-exporting the `ingest/` helpers), `ingest/ingestShared.ts` (result shapes, document caps, `computeTenderId`, prior-year rule), `ingest/ingestDocuments.ts` (document candidate ordering and time-boxed upfront reading), `ingest/ingestRescan.ts` (re-scan deadline/corrigendum/secondary-source application), `ingest/ingestScope.ts` (persisted payload builder and docs/15 F2 document-scope hold), `kpApi.ts`, `parserHelpers.ts`, `playwrightEngine.ts` (`PlaywrightManager`, `defaultPlaywrightManager`, `PlaywrightPorts`, and HITL session lifecycle), `portalAuth.ts`, `portalParsers.ts`, `scanState.ts` (`ScanStateStore`, `scanState`, immutable snapshots & progress/completion listeners), `scraperUtils.ts`, `singleOpportunityExtractor.ts` (Sentinel SSRF-guarded Paste Link URL extractor), `sppraApi.ts`, `tenderAnalysis.ts`.
- **Services (`src/server/services/`)**: `calendarExport.ts` (RFC 5545 `.ics` deadline & `VALARM` exporter), `deduplicator.ts`, `documentApply.ts`, `documentExtractor.ts`, `dossierManager.ts`, `dossierNaming.ts`, `dossierMaintenance.ts`, `dossierStore.ts`, `embeddingBackfill.ts`, `gapAnalyzer.ts` (Sentinel Compliance Gap Analyzer), `ingestBudget.ts`, `localOcrService.ts`, `logger.ts`, `networkMonitor.ts`, `ocrService.ts`, `proposalGenerator.ts` (Proposal Studio orchestration: pack generation, `-WORKING.docx` hand-off, custom outlines, section re-drafts and submitted snapshots), `proposal/proposalShared.ts` (pack titles, output folders, hashing, atomic writes, bid-team context), `proposal/proposalDocx.ts` (Word `.docx` letterhead, footer, Markdown-to-docx blocks, credentials table, highlighted prescribed-form tables), `proposal/proposalFormTables.ts` (Upgrade 5.1 Fact-Locked table models for `TECH-1` / `TECH-2` / `TECH-5` / `TECH-6` / `FIN-1` and declaration forms, built only from verified unexpired bid-team cards with `[ACTION REQUIRED: <field>]` gap cells), `proposal/proposalXlsx.ts` (A4 `.xlsx` financial framework with blank rate cells), `proposal/proposalDrafting.ts` (RAG-grounded AI drafting with deterministic fallback), `ragService.ts` (Hybrid SQLite 1,500-char RAG chunker & in-memory cosine retrieval), `retention.ts`, `rfpFormsDetector.ts` (prescribed RFP forms inventory scanner and `classifyFormTemplate` form-to-vault-template mapper), `smtpDigest.ts` (zero-dependency TLS/STARTTLS SMTP daily digest emailer), `sppraClient.ts`, `ocrPrompts.ts` (tender extraction JSON schema and the vision prompt shared by Gemini and Claude Vision), `textAiClient.ts` (provider-agnostic DeepSeek, OpenAI-compatible, and native Anthropic Claude `/v1/messages` text client with privacy classification, plus the Upgrade 5.3 `callAnthropicVisionExtraction` image/PDF-document transport that `ocrService.ts` uses when Gemini Vision is unconfigured or cooling down, within the daily Vision budget and the shared Text AI cooldown), `undpSharepointClient.ts` (anonymous `Docs-Public` SharePoint resolver), `urlSafety.ts`, `vaultCardExtractor.ts` (AI/deterministic Firm Vault card extraction and post-award draft promotion).

### Scraping, Automation & AI

- **HTML Parsing**: `cheerio` for fast, lightweight DOM parsing and link-preserving HTML compaction.
- **HTTP Client**: Redirect-aware tolerant HTTPS/HTTP agents (`fetchHtmlWithMetadata` in `htmlFetcher.ts`) with 25s default timeouts (35s for `epms.ppra.gov.pk`), realistic Chrome header masquerading, and an unverified-TLS fallback for legacy government SSL certificates that is limited to anonymous public-page fetches; credentialed logins in `portalAuth.ts` never use it (`SEC-7`).
- **Browser Automation**: Playwright Chromium (`playwrightEngine.ts`) for rendering dynamic SPA portals and interactive HITL Cloudflare bypass.
- **AI & Offline OCR Engine**: `ocrService.ts` wraps `@google/genai` with a cached client (`45s` timeout), a **4-Model Failover Chain** (`gemini-flash-lite-latest` $\rightarrow$ `gemini-3.1-flash-lite` $\rightarrow$ `gemini-3.5-flash` $\rightarrow$ `gemini-3.8-flash`) with per-model quota (`429`) and overload (`503`/`504`) cooldowns, and `parseAndRepairTenderJson()`. When Gemini Vision is unconfigured, over budget, in cooldown, or returns `null`, `localOcrService.ts` (`tesseract.js` + `@napi-rs/canvas` with native `Path2D`/canvas globals and `CanvasElement` `drawImage` stabilization) performs serialized offline OCR capped at 3 pages/PDF (`DOC-11`).
- **SSRF & External URL Validation (`SEC-5`)**: `urlSafety.ts` (`validateExternalHttpUrl`) rejects non-HTTP(S) schemes, embedded credentials, loopback, RFC1918 private IPs, link-local metadata ranges, and private IPv6 hosts on portal and webhook configurations.

---

## Data Boundary & Security Isolation

- **Production Directory (`data/`)**: Contains live operational database `tender_tracker.db`, dossier downloads (`dossiers/`), serialized session cookies (`sessions/`), database backups (`backups/`), session logs (`logs/`), MiniLM ONNX models (`models/`), Tesseract language files (`tessdata/`), and isolated desktop browser profile (`app-profile/`).
- **Sample Directory (`data-sample/`)**: Isolated environment populated by `npm run seed:sample` for demonstration and preview.
- **Automated Test Isolation**: Tests enforce `TENDER_DATA_DIR` pointing to temporary isolated folders (`AppData/Local/Temp/tt-suite-temp-*`). The setup guard throws an immediate exception if a test attempts to bind to the root production `data/` directory.
- **Loopback Binding**: By default, `server.ts` binds strictly to `127.0.0.1` (`HOST=127.0.0.1`), preventing exposure on public network interfaces.
