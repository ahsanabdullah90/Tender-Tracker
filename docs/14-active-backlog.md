# 14. Active Backlog & Next Steps

**Last updated:** 2026-12-17 · **System Baseline:** v1.9.0 (Plans A–F implemented: BidBrief, 48h Closing Alerts & Digest, Two-Speed Pagination, Parallel Portal Workers & `ScraperErrorCode`, Production Runtime Separation, Offline `local_ocr` Fallback, Standalone Desktop Window & System Tray, and Network Health Monitor & Anti-Corruption Safeguards; Master Plan Workstreams A–G, Architectural Milestones #1–#5, Migration `v7`–`v10`, WS1–WS5 Firm Vault & Proposal Studio, UNDP & World Bank Multilateral Connectors, Comprehensive Codebase Audit Waves A–D `AUD-001`–`AUD-068`, Upgrade Wave 2 (`2.1`–`2.5`), Upgrade Waves 4–5 (`4.1`–`5.3`), the A-grade quality pass, and UI/UX Phases 1–4 completed and merged into `main`; §0 below lists what is still open; finished work is in `docs/archive/14-backlog-done.md`).

This document tracks **open work and active operational monitoring**. All historical investigations and archived fix logs live in [`docs/archive/`](./archive/).

---

## 0. Open Items & Recent Follow-ups

The short version of this list is the root [`STATUS.md`](../STATUS.md); keep both in step.

**Open now (code & follow-ups):**

- **S-2 draft actions (17 Dec):** Preview, Open in Word/Excel, Show in folder and Delete on each Studio draft; on branch `w1/s-2`, awaiting merge, live after a restart.
- **Plan 5: Proposal Studio v2, Multi-Profile Firm Vault & Ops Roadmap ([`plans/2026-12-17-studio-profiles-and-ops-roadmap.md`](plans/2026-12-17-studio-profiles-and-ops-roadmap.md)), planned, waiting for the owner's go:** chunks in [`plans/2026-12-17-plan5-roadmap-chunks.md`](plans/2026-12-17-plan5-roadmap-chunks.md), decisions in [`plans/2026-12-17-roadmap-decisions.md`](plans/2026-12-17-roadmap-decisions.md), `R-1` folder rules in [`plans/2026-12-17-folder-rules-R1.md`](plans/2026-12-17-folder-rules-R1.md) (done; keep current OneDrive structure untouched), `R-0` profile design in [`plans/2026-12-17-profile-data-model-R0.md`](plans/2026-12-17-profile-data-model-R0.md) (owner decisions recorded).
  - **Workstream 1 (Priority #1):** Proposal Studio v2 sidebar workspace for all Tracked Opportunities, 4-subfolder standard (`01 Tender Documents`, `02 Internal Analysis`, `03 Reference Documents`, `04 Submission Package` + `Evidence\` subfolders), auto-save & in-app preview / native open. `S-1` (the sidebar screen with the tracked-bid list) is merged (2026-12-17, live after a restart); S-2 (draft actions) and S-4 (bidder selector) follow.
  - **Workstream 2A / 2B:** Dynamic Firm Vault registrations + Claude certificate extraction + `Own (Primary/Sister)` vs `JV Partner` roles, followed by Multi-Profile workspaces + Profile Switcher.
  - **Workstream 3:** BPPRA "Documents failing" false-alert fix (`bppraReportParsers.ts` + cached official report).
  - **Workstream 4:** Browseable Opportunities & Sync folders; sync Pulls at launch and Pushes at close, one OneDrive copy with 5 safeguards (Plan 5 R-2).
  - **Workstream 5:** Plain-English Settings → Storage & logs redesign.
  - **Workstream 6:** Settings → General scheduled auto wake-up & auto shutdown (PKT time pickers).
- **Follow-up plan 2 ([`plans/2026-12-16-followups.md`](plans/2026-12-16-followups.md)):**
  - `F2-10` AJK, done 17 Dec: starred word "examination printing" saved on "Curriculum, teaching & assessment" (3 filtered tenders came back); `AJKPPRA-6775` left Passed on Ahsan's word.
  - `F2-11` / wide-net chunk 4: take a safety backup, re-score live open/filtered tenders (keeping the 60 cut-off and ignore words), and check the Today **Finding good fits** card.
  - `F2-22` (24 Dec): re-measure capture, fit, and filtering metrics after a week on the updated rules.
- **Open decisions & deferred items:**
  - Exempting hand-made `npm run backup:safety` copies from the 30-day / 5-file pruning rule (recommended yes).
  - `F-12` making the GitHub repository private (recommended yes).
  - `punjab_eproc` live subject-text check (portal timed out on 16–17 Dec probes).
  - Profile Tune-up run in Settings → AI Tender Fit after the 2026-12-17 Solar OFF / tightened works / Education-ECE-TVET-LMS-AI keyword updates.
  - Remove the `css-what` npm `overrides` entry in `package.json` once `cheerio` ships a fixed `cheerio-select`.

**Operator checks (after launching the latest build):**

- **Desktop launch & BrightSpyre:** relaunch from the desktop shortcut so `scripts/tray-app.ps1` picks up the Tender Tracker taskbar icon, open the Mirpurkhas BrightSpyre tender to auto-fetch its 4 PDFs and AI Summary, and confirm **Change history** stays at 1 when switching from **Chat**.
- **OneDrive & CI:** run your first OneDrive sync **Push** when ready, and verify GitHub Actions is green on `main` (`Applied → Submitted` already renamed on OneDrive).

Finished work merged 2026-12-05 to 2026-12-17 is listed in [`archive/14-backlog-done.md`](./archive/14-backlog-done.md); details are in `docs/12`.

---

## 1. Portal Maintenance & Periodic Connector Monitoring

### Item 1: Connector & Session Monitoring

- **Active Regulatory Coverage (full 7-portal statutory backbone; the other connectors are listed in [`05-portals-and-scraping.md`](./05-portals-and-scraping.md)):**
  - `epms_ppra`: Open Federal PPRA EPMS (`https://epms.ppra.gov.pk/public/tenders/active-tenders?status=1`, `tier: 'http'`, `accessMode: 'public'`, 50/page, `quickMaxPages: 4` / `deepMaxPages: 20`), paired with deterministic detail-page `BidBrief`, cancelled-reason/corrigendum-badge/`&#38;` parser guards (`parseEpmsDetailHtml` in `src/server/scrapers/epmsDetailParser.ts`), and folder-aware `/pdf?file=` labels (`dossierManager.ts`). Legacy `epads` is retired in `deleted_portals` while preserving historical tenders.
  - `punjab_eproc`: Primary Punjab provincial source (`https://eproc.punjab.gov.pk/ActiveTenders.aspx`, ASP.NET postback pagination bumped to `quickMaxPages: 3` / `deepMaxPages: 10`), aggregating tenders across Punjab departments and authorities centrally.
  - `bppra`: Upgraded Balochistan BPPRA (`https://bpptwo.vdc.services:5451/Tenders`, `tier: 'playwright'`) with `src/server/scrapers/bppraScraper.ts` for Blazor `Active Tenders` 100/page pagination + `/RFP`, `/PreQualification`, and `/EOI` tabs, `District` location & `Corrigendum` extraction (`portalParsers.ts`), and deterministic `:9446` NIT JSON API `BidBrief` / FTS5 text & automatic BOQ PDF discovery (`tenderAnalysis.ts`).
  - `sppra`: Restored Sindh SPPRA (`https://portalsindh.eprocure.gov.pk/#/`) as the sole active Sindh portal via `src/server/scrapers/sppraApi.ts` (`tier: 'http'`, direct EPADS WSO2 public JSON API + DMS PDF downloads of the published documents by `pdid`; the shared-template "Tender Notice" link was dropped on 2026-12-11), with Angular `<section class="card">` DOM fallback in `portalParsers.ts` and full unit/contract tests (`tests/unit/sppra-api.test.ts`).
  - `kppra`: Restored Khyber Pakhtunkhwa KPPRA (`https://kp.gov.pk/tenders`) from EPADS (`KP_EPADS`, read from the last page backwards, `quickMaxPages: 10` / `deepMaxPages: 15`) plus the older `https://mgn1.kp.gov.pk/api/tenders` feed via `src/server/scrapers/kpApi.ts` (`tier: 'http'`, `accessMode: 'public'`), mapping `uuid` detail URLs, `media`/`bidding_document`/`corrigenda` PDFs with deadline auto-extension, auction skipping, and KP district location extraction (`tests/scraper/kp-api.test.ts`).
  - `gilgit`: Restored Gilgit-Baltistan PPRA (`https://gbppra.gov.pk/viewall`, `category: 'Regulatory'`, `fileCode: 'GBPPRA'`, `quickMaxPages: 12` / `deepMaxPages: 15`, stopping after two all-closed pages) with hardened `.job-post-item` parsing in `portalParsers.ts` filtering non-biddable `.badge-wrap .badge` statuses, flagging `Corrigendum`/`Addendum`, reading `.text-success`/`.text-danger` dates, and extracting GB district locations (`extractGbLocation`).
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
