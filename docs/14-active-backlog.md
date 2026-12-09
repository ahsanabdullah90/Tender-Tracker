# 14. Active Backlog & Next Steps

**Last updated:** 2026-12-09 · **System Baseline:** v1.9.0 (Plans A–F implemented: BidBrief, 48h Closing Alerts & Digest, Two-Speed Pagination, Parallel Portal Workers & `ScraperErrorCode`, Production Runtime Separation, Offline `local_ocr` Fallback, Standalone Desktop Window & System Tray, and Network Health Monitor & Anti-Corruption Safeguards; Master Plan Workstreams A–G, Architectural Milestones #1–#5, Migration `v7`–`v10`, WS1–WS5 Firm Vault & Proposal Studio, UNDP & World Bank Multilateral Connectors, Comprehensive Codebase Audit Waves A–D `AUD-001`–`AUD-068`, Upgrade Wave 2 (`2.1`–`2.5`), Upgrade Waves 4–5 (`4.1`–`5.3`), the A-grade quality pass, and UI/UX Phases 1–4 completed and merged into `main`; §0 below lists what is still open; finished work is in `docs/archive/14-backlog-done.md`).

This document tracks **open work and active operational monitoring**. All historical investigations and archived fix logs live in [`docs/archive/`](./archive/).

---

## 0. Open Items & Recent Follow-ups

**Open now:**

- **Recommended AI per feature (on branch `ai-routing-plan`, awaiting merge 2026-12-09):** Claude/DeepSeek/Gemini defaults per feature with cross-connection backups, and the fit check on Claude Haiku any time with a DeepSeek backup off-peak (details in `docs/12`). Remaining: merge, restart the app, then check **AI Tools** shows the recommended AI on features you never set, and watch the first fit-check run on Claude.
- **AI tender fit check (merged into `main` 2026-12-09):** AI scores tenders against the line of work, with a **Review** tab (`MATCH-10`, details in `docs/12`). Remaining: restart the app, check the first off-peak run's results and cost, and adjust the line-of-work text or the 50 / 70 thresholds if needed. Not built: a list of disagreements between your choices and the scores.
- **Slow server start-up (found 2026-12-08):** after "online" the server answers nothing for about 30 seconds while start-up work (embedding backfill and `reScoreTendersAgainstTracks`) runs. The tray now waits 120 seconds (details in `docs/12`). Remaining: run that work in batches that let requests through.
- **Claude workspace ID (merged into `main`):** optional **Workspace ID** on the Claude card, sent as `anthropic-workspace-id`, because the saved Claude key is not scoped to a workspace (details in `docs/12`). Remaining: restart the app, save the workspace ID, then Test Haiku 5.5 and Sonnet 5.5.
- **AI connections (merged into `main` 2026-12-08):** **AI Tools** now has one card per AI service (DeepSeek, Anthropic Claude, Google Gemini, OpenRouter / other OpenAI-compatible) with its own key, and the feature table offers only connected AIs. Existing keys move automatically on first start. Also fixes the Claude **Test** failure and the false "Unsaved changes" note (details in `docs/12`). Remaining: restart the app, then paste the Claude key in its card and pick Claude per feature where wanted.
- **AI architecture overhaul — Phases 1–4 & AI Processing Windows (merged into `main` 2026-12-07):** Added per-feature toggles & model routing across all 10 tools, DeepSeek V4 / OpenAI Vision OCR, background Auto-Brief & scanned Vault OCR, `[Firm Vault -> 48k RFP Digest]` prompt-cache prefix ordering, hybrid AI RFP form detection, AI-tailored custom outlines, one-click Prepare Bid workspace, `v15` `ai_usage_logs` token/cache/spend telemetry, daily USD spend cap, official DeepSeek V4 Peak/Off-Peak pricing, and configurable **AI processing windows** (`always | deepseek_offpeak | custom` PKT schedules, details in `docs/12`). Remaining: click **Recommended + 50% off-peak hours** under **AI Tools → Which AI each feature uses**.
- **Inbox home: Top picks plus categories (merged into `main` 2026-12-06):** dashboard, Priority sort, Pass all seen and the `triage_decisions` log are in (details in `docs/12`). Remaining: once a few hundred decisions are logged, fit learned weights for `priority.ts` from `triage_decisions` (not built yet).
- **Keyword filter redesign (merged into `main` 2026-12-05):** all six steps are in (`MATCH-7` to `MATCH-11`, details in `docs/12`), plus the fixes from the post-merge audit. Remaining: load the new nine-group keyword set through preview and apply, then one deep rescan. Not built yet: when a tender is brought back from Filtered out, offer to add the word that would have caught it.
- **OneDrive bid folders (merged into `main` 2026-12-05):** tracked bids get a folder in `DNK Work\Opportunities\To Be Decided`; Pass or back to Inbox sends it to the Recycle Bin; Won/Lost untouched. Remaining: turn it on, link the operator's existing folders to tracked bids once (one-time clean-up), and add the coordination paragraph to the operator's Claude daily sync. Details in `docs/12`.

Finished follow-ups (2026-12-02 to 2026-12-06) and completed workstreams (former sections 1b to 5) are in [`archive/14-backlog-done.md`](./archive/14-backlog-done.md).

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
- `docs/archive/14-backlog-done.md`: finished follow-ups and completed workstreams moved out of this file on 2026-12-07.
- `docs/archive/12-changelog-before-2026-12-01.md`: changelog entries before December 1, 2026.
