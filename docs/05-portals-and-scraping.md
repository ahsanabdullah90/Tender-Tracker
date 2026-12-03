# 05. Portals Catalog & Self-Healing Scraping Architecture

## The 23 Pakistan Procurement Portals

Tender Tracker catalogs 23 official and aggregator procurement portals across Pakistan, categorized into 5 operational sectors.

These 23 are the canonical definitions in `PORTAL_DEFINITIONS` (`src/server/domain/portalList.ts`). A given installation can track fewer: a portal the operator removes on the **Portals** page is recorded in the `deleted_portals` table and is not re-seeded on restart (adding it again clears the record). The seven statutory boards form the backbone: `epms_ppra`, `punjab_eproc`, `sppra`, `kppra`, `bppra`, `gilgit`, and `ajk_ppra`. The only ID the code itself retires is the legacy `epads` source (migration `v6`); every other `deleted_portals` row is an operator choice on that installation, so this document does not list them.

| ID | Portal Name | Category | Tier | Access Mode | Default Tenders URL | Scraping Strategy & Operational Status |
|---|---|---|---|---|---|---|
| `epms_ppra` | Federal PPRA (EPMS) | Regulatory | `http` | `public` | `https://epms.ppra.gov.pk/public/tenders/active-tenders?status=1` | Federal public SSR Bootstrap tender board (`?status=1` Published filter, 50/page, `quickMaxPages: 4` / `deepMaxPages: 20`, cancelled-reason & status-column corrigendum handling, `&#38;` decoding, deterministic BidBrief & folder-aware `/pdf?file=` document labels). |
| `punjab_eproc` | Punjab PPRA | Regulatory | `http` | `public` | `https://eproc.punjab.gov.pk/ActiveTenders.aspx` | Highest volume provincial source (865+ active tenders). Scraped via Cheerio RadGrid extractor (`table.rgMasterTable`) with ASP.NET `__doPostBack` pagination, `legacyTlsHosts` caching + `Origin`/`Referer` POST headers in `src/server/scrapers/htmlFetcher.ts`, `Addendum`/`Corrigendum` flagging, `Sales/Auction/Disposal` row skipping, Punjab city/district `location` extraction (`extractPunjabLocation`), and generic title disambiguation. |
| `sppra` | Sindh SPPRA | Regulatory | `http` | `public` | `https://portalsindh.eprocure.gov.pk/#/` | Official Sindh EPADS public portal (13,500+ active listings) fetched directly via `sppraApi.ts` (`apiprd.eprocure.gov.pk` JSON API + DMS base64 PDF downloads for NIT & PA Published Documents) using TLS-tolerant dispatchers (`createSslTolerantDispatcher` / `fetchWithDispatcher` in `tlsTransport.ts`), bounded 6-attempt 5xx retry with dispatcher pool rotation to break sticky TCP affinity on WSO2 `900900` node failures, partial-page fallback on page 2+, Angular `<section class="card">` DOM fallback in `portalParsers.ts`, and fail-fast permanent error handling when listing `documentId` downloads return EPADS `responseCode: "03"` (Base-64 invalid), automatically falling back to `fetchSppraPublishedDocuments(pdid)` (`getallpublisheddocumentdetailbypdid`) in `src/server/runtime/awaitingScopeRelease.ts` (`recoverFailedSppraDocumentJobs`, run by `ingestWorker.ts` on startup) to queue the real `dmS_FileID` attachments. |
| `kppra` | Khyber Pakhtunkhwa KPPRA | Regulatory | `http` | `public` | `https://kp.gov.pk/tenders` | Official KP Government & KPPRA public tenders REST API (`mgn1.kp.gov.pk/api/tenders`) via `kpApi.ts` (`sslTolerantDispatcher` + `fetchWithDispatcher`, `quickMaxPages: 8` / `deepMaxPages: 15`), mapping `uuid` detail URLs, `media`/`bidding_document`/`corrigenda` PDFs with deadline auto-extension, auction skipping, and KP district `location` extraction (`extractKpLocation`). |
| `bppra` | Balochistan BPPRA | Regulatory | `playwright` | `public` | `https://bpptwo.vdc.services:5451/Tenders` | Balochistan ePPS Blazor portal (`bppraScraper.ts`: Blazor SignalR wait, `#spinner` neutralization & non-essential asset blocking for reliable `Active Tenders` 100/page pagination + `/RFP`, `/PreQualification`, and `/EOI` tabs; District location & Corrigendum extraction in `portalParsers.ts`; plus deterministic `:9446` JSON API enrichment in `tenderAnalysis.ts` covering NIT `GetProc_NITItemsReportDataHTML`, RFP `GetRFPReportLatest`, and PQN/EOI `PQGet` `BidBrief` / FTS5 text & automatic BOQ PDF discovery). |
| `ajk_ppra` | AJK PPRA (`ajkppra.gov.pk`) | Regulatory | `http` | `public` | `https://www.ajkppra.gov.pk/advertisements.php` | Azad Jammu & Kashmir statutory procurement board scraped via Section 3g `table.table` parser in `portalParsers.ts`, skipping `Sales/Auction/Disposal` rows, parsing `DD-MM-YYYY` dates, extracting main + inline red `Corrigendum` PDFs (`isCorrigendum`), inferring AJK district `location` (`extractAjkLocation`), and sending portal `Referer` headers in `dossierManager.ts`. |
| `ndma` | National Disaster Management Authority (NDMA) | Federal/Regional | `http` | `public` | `https://ndma.gov.pk/tenders` | Emergency procurement and disaster relief infrastructure (scraped via `.tender-card` DOM extractors). |
| `fde` | Federal Directorate of Education (FDE) | Federal/Regional | `http` | `public` | `https://fde.gov.pk/download-category/tender/` | Islamabad school solarization, furniture, and educational supplies (scraped via `h3.package-title`). |
| `mofept` | Ministry of Federal Education & Professional Training | Federal/Regional | `http` | `public` | `https://mofept.gov.pk/Tenders` | Federal education ministry active tenders with server-side search parsing. |
| `gilgit` | Gilgit-Baltistan PPRA (`gbppra.gov.pk`) | Regulatory | `http` | `public` | `https://gbppra.gov.pk/viewall` | Gilgit-Baltistan PPRA procurement board (`quickMaxPages: 4` / `deepMaxPages: 12`), scraped via Section 3c `.job-post-item` parser in `portalParsers.ts` skipping non-biddable `.badge-wrap .badge` statuses (evaluation reports, results, cancelled, postponed, auction, work/supply orders), flagging `Corrigendum`/`Addendum`, reading `.text-success` / `.text-danger` dates, and extracting GB district `location` (`extractGbLocation`). |
| `pseb` | Pakistan Software Export Board (TechDestination) | Tech & Skills | `http` | `public` | `https://techdestination.com/tenders/` | Rebranded to TechDestination; extracts tender notices and attached bidding PDFs. |
| `ignite` | Ignite National Technology Fund | Tech & Skills | `http` | `public` | `https://ignite.org.pk/procurement/` | National innovation and startup incubators procurement tab. |
| `psdf` | Punjab Skills Development Fund (PSDF) | Tech & Skills | `http` | `public` | `https://psdf.org.pk/procurement` | Apex TVET and skills training procurement listings (scraped via `.inner-advertisement-listing-box`). |
| `psda` | Punjab Skills Development Authority (PSDA) | Tech & Skills | `http` | `public` | `https://psda.punjab.gov.pk/tenders` | Regulatory vocational authority tender board. |
| `peef` | Punjab Educational Endowment Fund (PEEF) | Tech & Skills | `http` | `public` | `https://peef.org.pk/tenders` | Educational supplies and IT consumables handled via tolerant SSL HTTPS agent. |
| `ungm` | United Nations Global Marketplace (UNGM) | Multilateral | `playwright` | `public` | `https://www.ungm.org/Public/Notice` | UN agencies procurement for Pakistan operations (1,700+ live global notices). |
| `giz` | Deutsche Gesellschaft für Internationale Zusammenarbeit (GIZ) | Multilateral | `http` | `public` | `https://www.giz.de/en/workingwithgiz/bidding_procurement.html` | German international development cooperation country tenders. |
| `undp` | UNDP Procurement Notices (Pakistan) | Multilateral | `http` | `public` | `https://procurement-notices.undp.org/index.cfm` | Public ColdFusion notices board filtered to Pakistan firm-level procurement (`RFP`, `ITB`, `RFQ`, `EOI`, etc., excluding `IC` individual contractors); DST-aware `America/New_York` deadline parsing (`parseUndpDateString`), `,N`/`-N` Quantum amendment tracking, `view_negotiation.cfm`/`view_notice.cfm` `Introduction` scope & `BidBrief` enrichment, and anonymous `Docs-Public` SharePoint download resolution (`undpSharepointClient.ts`). |
| `worldbank` | World Bank Procurement Notices (Pakistan) | Multilateral | `http` | `public` | `https://projects.worldbank.org/en/projects-operations/procurement?ctrycode=PK` | Official World Bank `v2/procnotices` Pakistan REST API (`worldbankAdapter.ts`), filtering strictly to active firm-level RFBs, RFPs, RFQs, and EOIs (excluding `INDV`, Contract Awards, and GPNs) with PKT deadline normalization, HTML `notice_text` cleaning, attachment extraction, and single-notice `enrichDetail` `BidBrief` enrichment. |
| `adb` | Asian Development Bank (Pakistan) | Multilateral | `playwright` | `cloudflare` | `https://www.adb.org/projects/tenders?searchstax[query]=*&searchstax[page]=1&searchstax[order]=ds_date_closing%20desc&searchstax[facets][0]=or:sm_fct_country:Pakistan&searchstax[facets][1]=or:sm_fct_status:Active` | ADB Pakistan SearchStax procurement tenders portal (`adbAdapter.ts`), filtering strictly to active Pakistan firm-level IFBs, PQs, RFPs, and CSRNs (excluding Individual Consultants, Contract Awards, Archived notices, and GPNs) with Cloudflare Playwright rendering + sealed HITL browser-state reuse (`portalScrape.ts`) and `enrichDetail` `BidBrief` + attachment discovery. |
| `brightspyre` | BrightSpyre Tenders & Consultancies | Aggregator | `http` | `public` | `https://resume.brightspyre.com/jobs?category=604` | NGO, INGO, and donor-funded firm-level tenders & consultancies (`?category=604` + `?category=287`, Schema.org RDFa, firm-only filter, ToR `uploadtor/*.pdf` discovery). |
| `tender_services` | Tender Services Pakistan | Aggregator | `http` | `public` | `https://tenderservice.pk` | Public HTTP newspaper tender aggregator (`<font color=grey>` scope, HTML-commented agency, `publishDate` only, no `Ts<id>e` reference, 21-day undated expiry, optional authenticated clipping OCR). |
| `pid` | Press Information Department / Gazettes (PID) | Aggregator | `http` | `public` | `https://pid.gov.pk` | Federal government statutory gazette advertisements and tender releases. |

---

## Self-Healing Scraping Pipeline

```mermaid
flowchart TD
    ScanTrigger[Scan Triggered / Scheduled] --> TierBranch{Portal Tier?}

    TierBranch -->|tier: 'http'| HttpFetch["fetchHtmlWithMetadata()<br/>(src/server/scrapers/htmlFetcher.ts)"]
    TierBranch -->|tier: 'playwright'| PlaywrightFetch[Headless Chromium Context]

    HttpFetch --> RespCheck{HTTP Response?}
    PlaywrightFetch --> RespCheck

    RespCheck -->|200 OK| DOMExtract["Deterministic DOM Extractors<br/>(src/server/scrapers/portalParsers.ts)"]
    RespCheck -->|403/503 Cloudflare| ChallengeDetect[Set hitl_required & Flag Banner]
    RespCheck -->|Login Wall| LoginDetect[Set hitl_required: Login Required]
    RespCheck -->|HTTP 404/410/500 dead link| Healer["5-Step Autonomous URL Healer<br/>(healPortalConnection)"]
    RespCheck -->|Timeout, TLS reset or other error| ErrorHandler
    ManualHeal[Operator clicks Auto-Heal] --> Healer

    DOMExtract --> YieldCheck{Items Extracted?}
    YieldCheck -->|> 0 items| DateNorm[Date Parsing: PKT Offset + Ordinal + Hyphenated Months]
    YieldCheck -->|0 items, has procurement text| AiDom["Adaptive AI DOM Extractor<br/>(compactHtmlForAiExtraction -> Gemini Pool)"]
    YieldCheck -->|0 items, no procurement text or explicit empty state| ZeroYield["Keep URL, record 0-item warning<br/>(3 consecutive zeros: selector_broken)"]

    AiDom -->|Items > 0| DateNorm
    AiDom -->|0 items| ZeroYield

    Healer -->|Healed URL Verified| SaveHealed["Update portal_health<br/>(base_url, tenders_url, status='online')"]
    SaveHealed --> DateNorm
    Healer -->|Unrecoverable| ErrorHandler["Record exact last_error_message in portal_health"]

    %% Rule 1: a 0-item scan on HTTP 200 never reaches the healer.

    DateNorm --> TrackMatch[Domain Track & Negative Keyword Matching]
    TrackMatch --> Dedupe[Deduplicator: reference, Dice bigram, semantic and document-hash tiers]
    Dedupe --> DB[(SQLite tender_tracker.db)]
```

### 1. Deterministic Multi-Pattern DOM Extractors (`parsePortalHtml` in `src/server/scrapers/portalParsers.ts`)
Before invoking any AI model, `parsePortalHtml()` executes fast Cheerio-based structural extractors tailored to Pakistani procurement portals:
- **NDMA Cards (`.tender-card`)**: Extracts `.tender-card__title`, `[data-label*="Submission"]`, `[data-label*="Opening"]`, and attached PDFs.
- **WordPress Download Manager (`h3.package-title`)**: Used by FDE; strips leading date prefixes from package titles and extracts card metadata.
- **PSDF Listing Boxes (`.inner-advertisement-listing-box`)**: Extracts `h4/.listingadver-title1` and notice image attachments.
- **BPPRA ePPS Multi-Row Tables (`tr.tender-row-main` + sibling `tr.tender-row-dates`)**: Groups `rowspan="3"` rows together so the `TSE-...` reference number, title, procuring agency, budget, document links (`Bidding Document`, `NIT Document`, `BOQ Document`), and sibling `Publish:` / `Dead Line:` dates are combined into a single clean tender record.
- **Standard Tables & Elementor PDF Directories**: Parses Drupal views, ASP.NET GridViews, and direct PDF procurement links while filtering out generic button labels (`Download`, `Click to view`, `Bidding Document`, `NIT Document`, `BOQ Document`).

### 2. Adaptive AI HTML Layout Extraction (Phase 2 Zero-Yield Recovery in `src/server/scrapers/portalScrape.ts`, re-exported by `crawlerEngine.ts`)
When a portal redesigns its HTML template (e.g., switches from `<table>` to custom `<div>` grids or Blazor/React components) such that `parsePortalHtml()` returns `0` items on an HTTP 200 page:
1. **Signal Verification (`hasProcurementSignals` in `parserHelpers.ts`)**: Confirms the page contains genuine procurement vocabulary (`tender`, `procurement`, `rfp`, `bid`, `nit`, `deadline`) and is not an explicit empty state (`"No active tenders"`).
2. **Link-Preserving DOM Compaction (`compactHtmlForAiExtraction`)**: Strips `<script>`, `<style>`, `<svg>`, `<nav>`, `<footer>`, and `<header>`, converts `<a href="...">Label</a>` into inline `[Label](resolvedUrl)` markdown so download and detail links are retained, and compacts whitespace to $\le 25,000$ characters.
3. **Structured Gemini Extraction (`extractTenderListFromHtmlWithAI`)**: Sends the compacted digest to the 4-model Gemini failover chain (`gemini-flash-lite-latest` $\rightarrow$ `gemini-3.1-flash-lite` $\rightarrow$ `gemini-3.5-flash` $\rightarrow$ `gemini-3.8-flash`) and validates each returned tender item.

### 3. Five-Step Autonomous URL Discovery & The 7 Anti-Corruption Rules (`src/server/scrapers/healer.ts`)
When a configured `tenders_url` fails with a dead-link HTTP error (`404`, `410`, or `500`) or the operator manually clicks **Auto-Heal** in the UI, `healPortalConnection()` executes the 5-step discovery workflow under the **7 Self-Healing Anti-Corruption Rules** (`AGENTS.md §2`):
1. **Rule 1 — Strict Trigger Gating**: Never trigger Auto-Heal on HTTP 200 0-item scans, TLS resets, or network timeouts. Only trigger on HTTP 404/410/500 (including typed `statusCode === 500`) or manual operator request.
2. **Rule 2 — Non-Destructive Redirects**: Only update in-memory URLs if verified with genuine tender yield.
3. **Rule 3 — Registrable Domain Boundary**: Candidate links must share the portal hostname or official parent domain (excluding bare public suffixes such as `gov.pk`).
4. **Rule 4 — Anti-Downgrade Path Guard**: Never replace a specific listing path (e.g., `/ActiveTenders.aspx`) with a bare root `/` or a static `.pdf`/`.docx` file.
5. **Rule 5 — Quality-Verified Yield Proof**: Require $\ge 2$ extracted items, or $1$ item with a closing date plus reference number or attachment. Never accept empty table states (`hasEmptyTenderTableState`, including `"No active tenders"` and PSDA `"No Opening"`).
6. **Rule 6 — Strict `base_url` Normalization**: Store only clean URL origins (`https://host:port`) in `base_url`.
7. **Rule 7 — Canonical Baseline Immutability**: Always retain canonical defaults in `PORTAL_DEFINITIONS` (and clone definitions cleanly when building active portal lists) so `POST /api/portals/:portalId/reset-default` can restore any portal at any time.

---

## Portal Contract Test Suite (`tests/scraper/portal-contracts.test.ts`)

Every portal in `PORTAL_DEFINITIONS` is accounted for in `tests/scraper/portal-contracts.test.ts`:
- **Captured Live Fixtures (`<= 50 KB` each)**: `epms_ppra`, `bppra`, `ndma`, `fde` (plus `fde_detail` exercising WordPress Download Manager `?wpdmdl=` attachment discovery), `mofept`, `pseb`, `ignite`, `psdf`, `peef`, and `undp`.
- **Synthetic Fixtures**: `punjab_eproc`, `sppra`, `gilgit`, `ajk_ppra`, `tender_services`, `brightspyre`, `cloudflare_challenge`, and `login_required`.
- **Documented HTTP Zero-Yield / Non-Listing Portals**:
  - `psda`: Live page renders `<p><span><b>No Opening</b></span></p>` (recognized by `hasEmptyTenderTableState`).
  - `giz`: Overview page linking to external procurement portals (`ausschreibungen.giz.de`, `service.bund.de`, `ted.europa.eu`).
  - `pid`: Press Information Department homepage containing press releases rather than structured tender rows.
- **Explicitly Excluded (`NOT_COVERED`)**: `kppra` (JSON API-backed via `kpApi.ts`, covered in `tests/scraper/kp-api.test.ts`), `worldbank` (JSON API-backed via `worldbankAdapter.ts`, covered in `tests/scraper/worldbank-adapter.test.ts`), `adb` (Cloudflare Playwright-rendered via `adbAdapter.ts`, covered in `tests/scraper/adb-adapter.test.ts`), and `ungm` (requires Playwright JS rendering).

---

## Friction Resolution & Human-in-the-Loop (HITL)

When a portal deploys Cloudflare Turnstile, CAPTCHA bot protection, or requires manual multi-factor verification:
1. **Challenge Detection**:
   The crawler inspects HTTP response codes (403/503) and HTML content for Cloudflare markers (`cf-browser-verification`, `Turnstile`, `challenges.cloudflare.com`).
2. **Flagging & Explicit Failure Reason**:
   The portal's status in `portal_health` is set to `hitl_required`, and the exact reason (`Verification challenge detected` or `Login credentials or active session required`) is shown in plain language on the **Portals** page, in the notification bell and on Today.
3. **One-Click Resolution (`PlaywrightManager` in `src/server/scrapers/playwrightEngine.ts`)**:
   The operator clicks **Launch browser** in the UI, invoking `PlaywrightManager.launchLocalBrowserHITL()` (via process default `defaultPlaywrightManager`). A visible Chromium window opens to the target URL in a throw-away context (`activeHitlSessions`) seeded from the sealed storage state in `data/sessions/<portalId>/browser-state.sealed` (`hitlSessionStore.ts`, `SEC-10`), so the operator's earlier logins carry over without a Chromium profile on disk. The state is re-sealed after each page load, every 15 seconds, and before the window closes (closing the last tab, `verifyPortalHITL()` / `verifyAndResumePortal()`, a relaunch, or shutdown via `closeAllHitlSessions()`); verification returns the portal to `online`. A persistent profile left by an earlier version is converted once and deleted (`migrateLegacyHitlProfiles()` at startup, or on the next launch). Instance-scoped `PlaywrightPorts` (`configurePorts` / `resetPorts`) allow hermetic test injection without global `playwrightDeps` mutation.

---

## Portal Configuration & Pagination Schema (`src/server/domain/portalList.ts`)

Every canonical portal in `PORTAL_DEFINITIONS` conforms to `PortalDefinition` and optional two-speed `PaginationConfig`:

```typescript
export interface PaginationConfig {
  kind: 'query' | 'postback' | 'click' | 'api';
  param?: string;          // e.g. 'page'
  maxPages: number;        // baseline crawl page bound
  quickMaxPages?: number;  // fast periodic crawl bound (with DB early-stop on known pages)
  deepMaxPages?: number;   // 24h deep crawl bound
}

export interface PortalDefinition {
  id: string;
  name: string;
  category: 'Regulatory' | 'Federal/Regional' | 'Tech & Skills' | 'Multilateral' | 'Aggregator';
  tier: 'playwright' | 'http';
  baseUrl: string;
  tendersUrl: string;
  fileCode?: string;
  loginUrl?: string;
  description: string;
  defaultKeywords: string[];
  accessMode: 'public' | 'login_required' | 'cloudflare' | 'offline_broken';
  verifiedStatus: string;
  pagination?: PaginationConfig;
}
```

### Configuration & Parser Principles
1. **Single Source of Truth**: All 23 canonical portals are defined in `PORTAL_DEFINITIONS` adhering to `PortalDefinition`, while user edits live in SQLite `portal_health` (`HEAL-7` preserves `reset-default`).
2. **Two-Speed Pagination (`quick` vs `deep`)**: `scrapePortal` (`portalScrape.ts`, called by `crawlerEngine.ts`) selects `quickMaxPages` for routine scans (with SQLite early-stop on `page >= 2` when all items match known unchanged notices) and `deepMaxPages` for scheduled/manual deep sweeps, recording `pages_scanned` in `portal_health`.
3. **Pluggable `PortalAdapter` Registry + Deterministic Fallback**: `portalParsers.ts`, `crawlerEngine.ts`, and `tenderAnalysis.ts` delegate portal-specific listing scrapers (`sppra`, `kppra`, `bppra`, `undp`, `worldbank`, `adb`), transport/cookie settings (`epms_ppra`), detail-page discovery/enrichment (`epms_ppra`, `sppra`, `bppra`, `fde`, `brightspyre`, `tender_services`, `undp`), and ordered Cheerio extractors (`src/server/scrapers/adapters/registry.ts`) to dedicated adapter modules under `src/server/scrapers/adapters/` (`epmsPpraAdapter.ts`, `punjabEprocAdapter.ts`, `sppraAdapter.ts`, `kppraAdapter.ts`, `bppraAdapter.ts`, `gbppraAdapter.ts`, `ajkPpraAdapter.ts`, `brightspyreAdapter.ts`, `tenderServicesAdapter.ts`, `undpAdapter.ts`, `worldbankAdapter.ts`, `adbAdapter.ts`, `agencyAdapters.ts`) before falling back to `genericAdapter.ts` and Phase-2 Gemini DOM extraction.
4. **Downloadable Document Candidate Filtering**: `orderDocumentCandidates` (`src/server/scrapers/ingest/ingestDocuments.ts`, re-exported by `ingestPipeline.ts`) and the queue backfill in `src/server/db/repositories/ingestJobsRepo.ts` filter out non-downloadable `.html`/`.aspx`/`.php`/`.jsp` page links (while retaining `/pdf?file=` and `?wpdmdl=` endpoints) via `isDownloadableCandidateUrl` (`src/shared/documentUtils.ts`), preventing HTML viewer links from crowding out downloadable PDFs or creating guaranteed-fail queue jobs (`DOC-6`).
5. **Non-Blocking Scan Ingest, Detail-Page Auto-Discovery & Prioritized Post-Scan Drain**:
   - During a crawl (`ingestPipeline.ts`), only **undated** tenders (`!item.closingDate`) run blocking upfront document fetches to verify Rule `B6`; **dated** tenders (including direct-PDF portals such as `punjab_eproc` and detail-page portals such as `epms_ppra` / `fde`) insert immediately so scans finish rapidly without exhausting the 300s upfront budget.
   - Dedicated detail pages (`epms_ppra` `/tender-details/`, `fde` `/download/<slug>`, and `bppra` `:9446/Reports/...?id=<num>`) that carry attachments or structured API metadata on the detail source rather than the listing row automatically enqueue a `DETAIL_DISCOVER_LABEL` job (`isDetailPageDiscoveryUrl`), and re-scans skip URLs already saved in `cached_dossiers`.
   - Immediately upon scan completion (`scanState.onScanFinished` subscribed in `SchedulerController`), 4 seconds after startup, and every 2 minutes thereafter, `drainDocumentQueue()` (`src/server/runtime/ingestWorker.ts`) claims due jobs via `claimDueJobs()`—prioritizing tracked/bookmarked `ready` tenders, then open `ready` Inbox tenders by soonest closing deadline, ahead of hidden `awaiting_scope` listings—and fetches up to 3 tenders concurrently while keeping jobs within the same tender sequential.
   - All saved and downloaded documents (`dossierManager.ts`, `dossierStore.ts`, `tenderDocumentPipeline.ts`) share the canonical filename rule `{PORTAL}_{Ref_or_Title}_{DocType}-{N}{-vK}.{ext}`, deriving `docType` from URL paths (`/BiddingDocuments/`, `/BOQManual/`, `/Tenders/`), `Content-Disposition` headers, and extracted document headings (`inferDocTypeFromText` in `documentFieldExtractor.ts`), and automatically parsing PDF superscript-spaced ordinal dates (`Nov 20 th, 2026`) and leading submission times (`03:00 PM, on ...`) in `dateParser.ts` and `documentExtractor.ts`.
6. **Network-Aware Crawl & Anti-Corruption Guards**: `src/server/services/networkMonitor.ts` (`NetworkMonitor`, default `defaultNetworkMonitor`) classifies connectivity (`online`, `degraded`, `offline`) using cached active probes and passive multi-host slow/timeout telemetry. When `offline`, scans pause cleanly without corrupting `portal_health` or `last_full_scan_at`; when `degraded`, full `deep` archive sweeps and upfront PDF downloads (`ingestPipeline.ts`) are held while `quick` and single-portal scans run serially with extended transport timeouts and strict `res.complete`/Content-Length truncation + atomic `.tmp` rename guards (`htmlFetcher.ts`, `dossierManager.ts`, `crawlerEngine.ts`).
7. **Two-Phase Scan Priority & Post-Document Deduplication (`isStatutoryPortal`, `reconcilePostDocumentDuplicate`)**: Full multi-portal scans run Phase 1 (all 7 statutory boards: `epms_ppra`, `punjab_eproc`, `sppra`, `bppra`, `kppra`, `gilgit`, `ajk_ppra`) to completion before Phase 2 (individual agency websites) so statutory cards with authoritative dates and references are indexed first and agency listings merge cleanly into `secondary_sources`. When a document download later reveals an agency reference number (`extractNormalizedReferencesFromText`) or an identical `sha256` dossier hash (`document_hash` tier in `deduplicator.ts`), `reconcilePostDocumentDuplicate()` (`documentApply.ts`) safely merges untriaged duplicates into the canonical record via `mergeDuplicateTenders()` (`tenderDedupRepo.ts`) while preserving all portal links under `secondary_sources` ("Also listed on").
8. **Encapsulated Runtime State & Port Injection**:
   - `ScanStateStore` (`src/server/scrapers/scanState.ts`, process default `scanState`): replaces mutable `currentScanStatus` and `broadcastProgress()` globals with encapsulated scan lifecycle transitions (`tryAcquireStart`/`releaseStartLock`, `beginScan`, `setActivePortals`, `completePortal`, `pauseScan`, `finishScan`), immutable cloned `getSnapshot()` reads, nested `beginDocFetch`/`endDocFetch` tracking merged via `mergeLiveDocQueueStatus()`, and error-isolated `subscribe()` / `onScanFinished()` hooks.
   - `CrawlerPorts` (`src/server/scrapers/crawlerDeps.ts`): typed port bundle (`fetchHtml`, `postForm`, `sleep`, `downloadAndCacheDossier`, `fetchFileBuffer`) configured via `configureCrawlerPorts()` (returning a restore closure), `resetCrawlerPorts()`, `getCrawlerPorts()`, `isUsingRealFetchTransport()`, `fetchHtmlSmart()`, and `postFormSmart()`, replacing legacy mutable `crawlerDeps`.
   - `PlaywrightManager` (`src/server/scrapers/playwrightEngine.ts`, process default `defaultPlaywrightManager`) & `RuntimeContext` (`src/server/runtime/context.ts`): encapsulates headless/HITL browser contexts (`PlaywrightPorts`) and composes isolated `ScanStateStore`, `NetworkMonitor`, `PlaywrightManager`, `SchedulerController`, `startCrawlerScan`, queue workers, and shutdown handler hooks via `createRuntimeContext()` (or `getDefaultRuntimeContext()` for process defaults).
