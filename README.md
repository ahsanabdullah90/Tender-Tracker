# Tender Tracker - Pakistan Procurement Watchdog

Autonomous procurement scout and opportunity command center monitoring 20 Pakistani statutory authorities, provincial PPRAs, federal ministries, skill development boards, aggregators, and multilateral agencies (including UNDP Pakistan, World Bank Pakistan and the Aga Khan Rural Support Programme).

## Quick Start (Windows 11)

Requires **Node.js 22+ (LTS)**.

1. Double-click **`Launch Tender Tracker.lnk`** (or **`start-tender-tracker.bat`**) — or run **`npm run desktop`** — to build if needed and launch the silent Windows System Tray host with a dedicated standalone Edge/Chrome window (**Microsoft Edge first**, **Chrome second**).
2. For a foreground terminal session use `start-tender-tracker.bat --console` (or `npm start`), or run `npm install` followed by `npm run dev` for development with Vite hot reloading.
3. Tender Tracker initializes the local SQLite WAL database in `./data/tender_tracker.db` at `http://127.0.0.1:3000`.

## The main screens

- **Today**: the start page: key figures, tenders closing in the next 7 days, changes waiting in Alerts, portals needing attention, new matches from the last day and Firm Vault warnings.
- **Alerts**: corrigenda and addenda for your tenders, each shown as old → new (one line per change read from the notice file) beside a picture of the notice, or a screenshot of the portal page when no file is saved. **Accept** writes the change into the tender, **Edit** corrects it first and **Reject** leaves the tender as it is; **Done** keeps the history. The sidebar badge counts what is waiting.
- **Inbox**: new tenders to review. It opens on **Top picks** (the unread tenders most worth a look, by match and time left to bid) and one tile per keyword group (or, with **By portal**, per portal with a health line) with unread and closing-this-week counts; **All tenders** shows the full list. Choose _Track this bid_ to move one to the Pipeline, or _Pass_ to set it aside (with optional quick-pick reason chips and a note). One filter row (portal, domain, quick toggles, removable chips) sits above the list; press **?** for keyboard shortcuts. **Filtered out** lists the tenders your keywords kept out, and repair/renovation (M&R) work or tenders worth PKR 25 million or less, with the reason and a **Bring back** button. Each tender's detail pane shows one **Summary** in a fixed layout (scope, buyer, dates, who can bid, money, how to bid, documents; at most 500 words). With an AI connected (recommended: Claude Haiku, with DeepSeek Flash as an off-peak backup), an **AI fit check** scores each tender against your line of work: weak matches wait in a **Review** tab and good filtered-out ones come back. A tender with documents has a **Chat** tab: ask a question and get an answer from its documents, with the file and page it comes from.
- **Profiles**: one install can serve more than one line of business. Each profile has its own keyword groups, stages, stars, notes, fit description, exclusion rules, companies and OneDrive opportunities folder, while scanned tenders and their documents are stored once; with one profile nothing looks different. Backups and OneDrive sync carry every profile, and the old per-tender columns are kept (unused) until they can be dropped safely (`docs/03` section 11).
- **Pipeline**: tenders you are working on, as a **Board** whose columns match the OneDrive stage folders (To Be Decided, Planned, In Progress, Submitted, and Closed for Won, Lost and Cancelled bids; win rate is Won / (Won + Lost)) or a **Gantt** timeline. Passed tenders sit under _Passed and archived_. With **OneDrive folders** turned on in Settings, each tracked bid also gets a OneDrive folder with its documents under readable names; the folder and the bid's stage stay in step both ways, listings of the same opportunity (EOI, then RFP; or two portals) share one folder, and the folder goes to the Recycle Bin only when you pass or delete the bid yourself.
- **Firm Vault**: your companies, reference documents and verified fact cards, used by gap analysis and the Proposal Studio on tracked bids.
- **Portals**: the status of each monitored portal in plain language (including Not checked yet, Quiet, Incomplete scan and Documents failing), its listing numbers and a 14-day scan strip, with scan, auto-heal, login and browser-verification actions.
- **Keywords**: domains with their words, buyers, "only together with" words, starred always-keep words and ignore words, plus one common ignore list. Every change shows first how many tenders it would move, and can be undone from **Recent changes**. Warnings flag groups that match nothing and words that flood the Inbox. With an AI connected, the domain dialog can suggest extra words and ignore words.
- **Health**: one page that shows whether the app itself is working: portals, document queue, AI connections, last backup and sync, free disk space and a daily database check.
- **Settings & data**: Appearance, AI Tools (AI connections and which AI each feature uses), Alerts & export, OneDrive (bid folders + machine-to-machine snapshot sync), Storage & logs (backups and restore) and the Danger zone (Clear Inbox, erase).

The theme follows your computer by default. You can switch to Light or Dark in the sidebar. To make everything larger or smaller, use **Settings & data → Appearance → Display size** (Compact, Default, Large, Extra large). Errors and results of actions appear as notifications in the bottom-right corner. Portal problems are collected under the bell at the top right of each page, and scan, network and document-queue detail opens from the status line at the bottom of the sidebar.

## Trying it without touching real data

```powershell
npm run seed:sample
```

Then start the app with the environment variable `TENDER_DATA_DIR=data-sample`. In PowerShell:

```powershell
$env:TENDER_DATA_DIR="data-sample"; npm run dev
```

Sample data is kept in `./data-sample/`, separate from `./data/`.

## Architecture & Features

- **Local-First & ISP Trust**: Operates locally on your machine (`C:\Tender_Tracker`) to bypass government datacenter IP blocks.
- **SQLite WAL & Repository Governance**: Zero-config persistence in `./data/tender_tracker.db` with compact daily backups in `./data/backups/` (last 7 days, 4 weeks and 6 months kept, a weekly copy to OneDrive), a `safety/` folder for copies taken before data fixes, verified one-click restore from a bundle or safety zip (with an automatic `pre-restore` safety copy), OneDrive machine-to-machine snapshot sync (Push/Pull with per-machine DPAPI secret isolation), and strict domain repository encapsulation (`src/server/db/repositories/`).
- **Automatic Local-First Document Ingestion, Canonical Naming & Live Queue Status**: Downloads bidding documents automatically after scans and on tender open, saves files under clean hash-free names (`{PORTAL}_{Ref_or_Title}_{DocType}-{N}.{ext}`), reads digital PDFs (`pdfjs-dist`) and `.docx` (`mammoth`) locally at zero API cost with offline Tesseract OCR fallback (`@napi-rs/canvas` + `tesseract.js`), supports per-feature on/off toggles and model routing across 12 AI tools (one key each for DeepSeek V4 `deepseek-flash` / `deepseek-v4-pro`, Anthropic Claude, Google Gemini and OpenRouter / OpenCode Go or any OpenAI-compatible service, OpenAI-compatible Vision OCR for scanned Inbox/Vault documents, consolidated structured `Summary` (`SUM-1`), and Gemini failover with per-model quota cooldowns), and streams live sidebar queue counts plus per-tender processing badges across Inbox and Pipeline.
- **3-Tier Hybrid Deduplication & Semantic Matching**: Combines normalized reference numbers, Dice bigram similarity, and 384-dimensional `all-MiniLM-L6-v2` semantic embeddings (with tagged vector spaces) across provincial boards, PPRA, and newspapers.
- **Deadline Provenance & Operator Review Workflow**: Tracks where every closing date came from (`corrigendum_doc`, `primary_doc`, `html_row`, `manual`) and flags ambiguous, earlier-shifted, or cancelled notices (`needs_review`) across both Inbox and Pipeline with one-click **Confirm** and **Pass as cancelled** actions.
- **Human-in-the-Loop (HITL)**: When a portal presents a CAPTCHA or Cloudflare challenge, Tender Tracker prompts you to launch a local browser session to resolve it.
- **Network Health Monitor & Anti-Corruption Safeguards**: Classifies connectivity (`online`, `degraded`, `offline`), gates heavy tasks (deep multi-page scans, upfront PDFs, background document queue, `awaiting_scope` purges) while preserving serial quick scans, enforces 90s TLS socket ceilings and strict stream/atomic-file checks, and surfaces accessible live status + manual recheck controls in the sidebar and tray.
- **Standalone Desktop Window & Windows System Tray**: Launches silently via `Launch Tender Tracker.lnk` and `scripts/tray-app.ps1` into an isolated Edge/Chrome `--app` window (`data/app-profile/`) with tray scan/network controls, closing alerts, per-tender deduplicated high-match / 24h-deadline toast notifications, and token-guarded SQLite WAL shutdown.
- **UTF-8 BOM CSV Export**: Filter-aware export rendered cleanly for Microsoft Excel on Windows.
- **Bid Value & Agency Intelligence**: Pipeline totals of active, submitted and won bid values in PKR (crore / lakh / million / USD estimates normalized at an operator-set rate), and an Agency History card per tender with the agency's past tenders, corrigendum rate, usual bidding window and your outcomes with it.
- **Local Security Model**: The console binds to `127.0.0.1` and refuses any request that is not same-origin loopback traffic (`SEC-6`), so other websites and other localhost ports cannot drive the API or download backups. AI keys and portal passwords and session cookies are sealed at rest with AES-256-GCM under a DPAPI-protected key in `data/secret.key` (`SEC-8`), and credentialed portal logins always verify TLS (`SEC-7`).
- **Firm Vault, Compliance Gap Engine & Proposal Studio**: Multi-company / JV registry, verified typed Knowledge Cards & 1,500-char SQLite RAG chunks (`vaultCardExtractor.ts`), on-screen gap audits (`gapAnalyzer.ts`), prescribed RFP forms inventory with verified-only auto-filled `TECH-1`/`TECH-2`/`TECH-5`/`TECH-6`/`FIN-1` and declaration tables, duplicate card review and merge, 4 letterhead Word packs (`.docx`), A4 Excel Financial Framework (`.xlsx`), safe `-WORKING.docx` Word hand-off, and frozen SHA-256 submission snapshots.

## Testing & Quality Assurance

```powershell
# Run full quality gate (type-check + oxlint + Prettier check + all unit/DB/scraper/API/UI suites + builds)
npm run verify

# Run all unit, scraper, API, and UI tests
npm test

# Run tests in watch mode
npm run test:watch

# Browser tests in headless Chromium with a mocked API (layout at 1366x768 to 3840x2160, Settings sections, saved-documents rows)
npm run test:visual

# Accessibility checks (axe) in the same browser setup
npm run test:a11y

# Run all tests with coverage; fails below the QA-2 floor in vitest.config.ts (CI runs this)
npm run test:coverage

# Probe live connectivity for all 20 canonical procurement portals
npm run probe:portals

# Launch standalone desktop window + Windows system tray
npm run desktop

# Who is working on what: the coding agents' shared board (docs/11)
npm run board -- list

# Refresh Windows Desktop shortcut pointing to C:\Tender_Tracker
npm run shortcut

# Type-check TypeScript only, or type-check + oxlint static analysis
npm run typecheck
npm run lint
npm run lint:fix

# Format the codebase / check formatting
npm run format
npm run format:check

# Build production bundle
npm run build
```

## Documentation

What is built, planned and in progress right now: [`STATUS.md`](./STATUS.md). Full architectural and operational documentation is available in the [`docs/`](./docs) directory:

- [01. Overview & Business Context](./docs/01-overview.md)
- [02. Architecture & Technology Stack](./docs/02-architecture-and-stack.md)
- [03. Database Schema & Tables](./docs/03-database-schema.md)
- [04. REST & SSE API Reference](./docs/04-api-reference.md)
- [05. Portals Catalog & Scraping Architecture](./docs/05-portals-and-scraping.md)
- [06. Bid Pipeline & Lifecycle](./docs/06-pipeline-and-workflow.md)
- [07. Operations, Backups & Maintenance](./docs/07-operations-and-backup.md)
- [08. Testing Architecture & Isolation](./docs/08-testing-and-coverage.md)
- [09. Known Bugs & Solutions (B1 to B13)](./docs/09-known-bugs-and-fixes.md)
- [10. Operator Guide for Daily Use](./docs/10-operator-guide.md)
- [11. Configuration & Environment Variables](./docs/11-configuration-and-env.md)
- [12. Architectural Decisions & Changelog](./docs/12-decisions-and-changelog.md)
- [13. Quality Standard & Requirements Register](./docs/13-north-star-quality-standard.md)
- [14. Active Backlog & Next Steps](./docs/14-active-backlog.md)
- [15. RFP Lifecycle, Firm Vault & Proposal Studio](./docs/15-rfp-lifecycle-design.md)
- [Historical Audits & Completed Plans](./docs/archive/) (Archived investigation logs, audit snapshots, and implementation plans)
