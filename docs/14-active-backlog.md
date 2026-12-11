# 14. Active Backlog & Next Steps

**Last updated:** 2026-12-11 · **System Baseline:** v1.9.0 (Plans A–F implemented: BidBrief, 48h Closing Alerts & Digest, Two-Speed Pagination, Parallel Portal Workers & `ScraperErrorCode`, Production Runtime Separation, Offline `local_ocr` Fallback, Standalone Desktop Window & System Tray, and Network Health Monitor & Anti-Corruption Safeguards; Master Plan Workstreams A–G, Architectural Milestones #1–#5, Migration `v7`–`v10`, WS1–WS5 Firm Vault & Proposal Studio, UNDP & World Bank Multilateral Connectors, Comprehensive Codebase Audit Waves A–D `AUD-001`–`AUD-068`, Upgrade Wave 2 (`2.1`–`2.5`), Upgrade Waves 4–5 (`4.1`–`5.3`), the A-grade quality pass, and UI/UX Phases 1–4 completed and merged into `main`; §0 below lists what is still open; finished work is in `docs/archive/14-backlog-done.md`).

This document tracks **open work and active operational monitoring**. All historical investigations and archived fix logs live in [`docs/archive/`](./archive/).

---

## 0. Open Items & Recent Follow-ups

**Open now:**

- **M&R and PKR 25M exclusions, structured summaries (merged into `main` 2026-12-11):** exclusions (`MATCH-12`) and the structured Summary (`SUM-1`), details in `docs/12`. Remaining: restart the app (migration `v22` runs once; the retention cycle then moves the excluded tenders and Summaries fill in ten tenders every two minutes). Skipping unrelated files (pay orders, receipts, other tenders' documents) when a Summary is written is on branch `fix/summary-source-filter`, awaiting merge; after merge, the Summaries already built from such files are cleared once so they are rebuilt. Still open: the document reader (`bid_brief`, extracted text) still takes in such files at ingest, and many SPPRA tenders list other tenders' or bidders' files as their documents.

- **Provincial portals first, Phase A (merged into `main` 2026-12-11):** 7 portals removed, SPPRA template-document links fixed and cleaned on startup, 60 MB file limit, KP read from EPADS, GB read past closed pages, and `pages_available` stored per portal (details in `docs/12`). Remaining: restart the app (migration `v19` and the SPPRA cleanup run once).

- **Portal health, Phase B (merged into `main` 2026-12-11):** scan history (`portal_scan_runs`, `v21`), `GET /api/portals/activity` with one health state per portal, Inbox **By portal** tiles, new Portals-page numbers, chips and 14-day strip, Today **Portal watch** line, Blocked/Quiet tray notice and digest line, and a per-portal quiet override (details in `docs/12`). Remaining: restart the app (migration `v21` runs once); Quiet thresholds learn from 60 days of first-seen dates and use category defaults until a portal has 5 active days.

- **Alerts tab, step 1 (merged into `main` 2026-12-11):** corrigenda and addenda wait in **Alerts** to accept, edit or reject beside the notice (details in `docs/12`). Remaining: restart the app (migration `v20` runs once) and work down the waiting alerts. Step 2: a portal screenshot when no notice file is saved, and detectors for pre-bid date and bid security changes.
- **UNDP document downloads fixed (merged into `main` 2026-12-10):** SharePoint file lists are read correctly and amended notices fetch their amendment files (details in `docs/12`). Remaining: check the other portals for tenders that silently save 0 documents.

- **Tender document chat and Haiku-first routing (merged into `main` 2026-12-10):** **Chat** tab per tender answering from its documents with file/page citations, and Claude Haiku as the main AI (DeepSeek Flash backup) for Auto-Brief and Scraper Self-Healing too (details in `docs/12`). Remaining: restart the app (migration `v18` runs once), ask a few questions on a tender with a long RFP and check the citations and the cost in **AI usage**.
- **AI setup after the December AI work (merged into `main` 2026-12-09, including `fix/ai-audit` hardening):** one connection card per AI service, Claude workspace ID, recommended AI per feature with cross-connection backups, Anthropic prompt caching, accurate Claude/Gemini cost telemetry, AI tender fit check (`MATCH-10` + Review tab + Top picks integration), and fast non-blocking startup. Remaining: restart the app; on the Claude card save the key and **Workspace ID**, then **Test** Haiku 5.5 and Sonnet 5.5; check **AI Tools** shows the recommended AI on features you never set; watch the first fit-check run on Claude (results and cost) and adjust the line-of-work text or the 50 / 70 thresholds if needed. Not built: a list of disagreements between your choices and the scores.
- **Inbox home: Top picks plus categories (merged into `main` 2026-12-06):** dashboard, Priority sort, Pass all seen and the `triage_decisions` log are in (details in `docs/12`). Remaining: once a few hundred decisions are logged, fit learned weights for `priority.ts` from `triage_decisions` (not built yet).
- **Keyword filter redesign (merged into `main` 2026-12-05):** all six steps are in (`MATCH-7` to `MATCH-11`, details in `docs/12`), plus the fixes from the post-merge audit. Remaining: load the new nine-group keyword set through preview and apply, then one deep rescan. Not built yet: when a tender is brought back from Filtered out, offer to add the word that would have caught it.
- **OneDrive bid folders (merged into `main` 2026-12-05; folder-rules fixes merged 2026-12-10):** tracked bids get a folder in the matching `DNK Work\Opportunities` stage folder and it follows stage changes both ways (new Planned stage); listings of one opportunity share one folder; only the operator's own Pass or Delete sends it to the Recycle Bin; Won/Lost move to Closed; copied documents get readable names. Remaining: restart the app, then check **Settings & data → OneDrive folders** after the first check (folders outside a stage folder and duplicate bids are listed there; an existing folder is not moved until its bid's stage next changes), and add the coordination paragraph to the operator's Claude daily sync. Details in `docs/12`.

Finished follow-ups (2026-12-02 to 2026-12-09) and completed workstreams (former sections 1b to 5) are in [`archive/14-backlog-done.md`](./archive/14-backlog-done.md).

---

## 1. Portal Maintenance & Periodic Connector Monitoring

### Item 1: Connector & Session Monitoring

- **Active Regulatory Coverage (full 7-portal statutory backbone; the other connectors are listed in [`05-portals-and-scraping.md`](./05-portals-and-scraping.md)):**
  - `epms_ppra`: Open Federal PPRA EPMS (`https://epms.ppra.gov.pk/public/tenders/active-tenders?status=1`, `tier: 'http'`, `accessMode: 'public'`, 50/page, `quickMaxPages: 4` / `deepMaxPages: 20`), paired with deterministic detail-page `BidBrief`, cancelled-reason/corrigendum-badge/`&#38;` parser guards (`parseEpmsDetailHtml` in `src/server/scrapers/epmsDetailParser.ts`), and folder-aware `/pdf?file=` labels (`dossierManager.ts`). Legacy `epads` is retired in `deleted_portals` while preserving historical tenders.
  - `punjab_eproc`: Primary Punjab provincial source (`https://eproc.punjab.gov.pk/ActiveTenders.aspx`, ASP.NET postback pagination bumped to `quickMaxPages: 3` / `deepMaxPages: 10`), aggregating tenders across Punjab departments and authorities centrally.
  - `bppra`: Upgraded Balochistan BPPRA (`https://bpptwo.vdc.services:5451/Tenders`, `tier: 'playwright'`) with `src/server/scrapers/bppraScraper.ts` for Blazor `Active Tenders` 100/page pagination + `/RFP`, `/PreQualification`, and `/EOI` tabs, `District` location & `Corrigendum` extraction (`portalParsers.ts`), and deterministic `:9446` NIT JSON API `BidBrief` / FTS5 text & automatic BOQ PDF discovery (`tenderAnalysis.ts`).
  - `sppra`: Restored Sindh SPPRA (`https://portalsindh.eprocure.gov.pk/#/`) as the sole active Sindh portal via `src/server/scrapers/sppraApi.ts` (`tier: 'http'`, direct EPADS WSO2 public JSON API + DMS PDF downloads for NIT and PA Published Documents), with Angular `<section class="card">` DOM fallback in `portalParsers.ts` and full unit/contract tests (`tests/unit/sppra-api.test.ts`).
  - `kppra`: Restored Khyber Pakhtunkhwa KPPRA (`https://kp.gov.pk/tenders`) via `src/server/scrapers/kpApi.ts` (`tier: 'http'`, `accessMode: 'public'`, `https://mgn1.kp.gov.pk/api/tenders`, `quickMaxPages: 8` / `deepMaxPages: 15`), mapping `uuid` detail URLs, `media`/`bidding_document`/`corrigenda` PDFs with deadline auto-extension, auction skipping, and KP district location extraction (`tests/scraper/kp-api.test.ts`).
  - `gilgit`: Restored Gilgit-Baltistan PPRA (`https://gbppra.gov.pk/viewall`, `category: 'Regulatory'`, `fileCode: 'GBPPRA'`, `quickMaxPages: 4` / `deepMaxPages: 12`) with hardened `.job-post-item` parsing in `portalParsers.ts` filtering non-biddable `.badge-wrap .badge` statuses, flagging `Corrigendum`/`Addendum`, reading `.text-success`/`.text-danger` dates, and extracting GB district locations (`extractGbLocation`).
  - `ajk_ppra`: Added Azad Jammu & Kashmir PPRA (`https://www.ajkppra.gov.pk/advertisements.php`, `category: 'Regulatory'`, `fileCode: 'AJKPPRA'`) with Section 3g `table.table` parsing, `extractAjkLocation`, inline `Corrigendum` PDF detection, and portal `Referer` headers in `dossierManager.ts` (`tests/scraper/ajk-ppra.test.ts`).
- **Removed / Blocked Portals (`deleted_portals` is per installation and changes when the operator removes or re-adds a portal; canonical entries stay in `PORTAL_DEFINITIONS` per `HEAL-7`):**
  - `psda`: Individual Punjab authority (`psda.punjab.gov.pk/tenders`) consistently displays `"No Opening"`; Punjab tenders are covered centrally via `punjab_eproc`, so `psda` was archived via `deletePortal`.

---

## Historical References & Archived Audits

All resolved plans and completed audits have been moved to `docs/archive/` with full historical context:

- `docs/archive/13-ingestion-pipeline-plan.md`: Phases 0–4 ingestion pipeline implementation (Completed Nov 10).
- `docs/archive/15-fundamental-logic-issues.md`: Issues F1–F7 resolution details (Completed Nov 11).
- `docs/archive/16-deep-audit-logic-flaws.md`: Flaws A1–A11, B1–B8, C1–C4 deep audit (Completed Nov 11).
- `docs/archive/17-fix-checklist.md`: 128-point execution checklist (Completed Nov 11).
- `docs/archive/14-backlog-done.md`: finished follow-ups and completed workstreams moved out of this file on 2026-12-07 and 2026-12-09.
- `docs/archive/12-changelog-before-2026-12-01.md`: changelog entries before December 1, 2026.
