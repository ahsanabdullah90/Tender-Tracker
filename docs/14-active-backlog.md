# 14. Active Backlog & Next Steps

**Last updated:** 2026-12-17 · **System Baseline:** v1.9.0 (Plans A–F implemented: BidBrief, 48h Closing Alerts & Digest, Two-Speed Pagination, Parallel Portal Workers & `ScraperErrorCode`, Production Runtime Separation, Offline `local_ocr` Fallback, Standalone Desktop Window & System Tray, and Network Health Monitor & Anti-Corruption Safeguards; Master Plan Workstreams A–G, Architectural Milestones #1–#5, Migration `v7`–`v10`, WS1–WS5 Firm Vault & Proposal Studio, UNDP & World Bank Multilateral Connectors, Comprehensive Codebase Audit Waves A–D `AUD-001`–`AUD-068`, Upgrade Wave 2 (`2.1`–`2.5`), Upgrade Waves 4–5 (`4.1`–`5.3`), the A-grade quality pass, and UI/UX Phases 1–4 completed and merged into `main`; §0 below lists what is still open; finished work is in `docs/archive/14-backlog-done.md`).

This document tracks **open work and active operational monitoring**. All historical investigations and archived fix logs live in [`docs/archive/`](./archive/).

---

## 0. Open Items & Recent Follow-ups

The short version of this list is the root [`STATUS.md`](../STATUS.md); keep both in step.

**Open now (code):**

- **Detail Change history keys, BrightSpyre detail discovery & Windows taskbar icon (2026-12-17, branch `fix/detail-keys-brightspyre-taskbar`, merged 2026-12-17, live after a restart):** fixed duplicate `Change history` sibling keys in `Detail.tsx`, enabled BrightSpyre alphanumeric `/jobs/<slug>` detail discovery + full 25k ToR/`#instruction` enrichment + auto-fetch, and branded the Windows `--app` window with `TenderTracker.DesktopConsole` + `public/favicon.ico` (`plans/2026-12-17-detail-keys-brightspyre-taskbar.md`).
- **Stage folders Submitted / Cancelled / no renames:** merged 2026-12-15, live after a restart; Ahsan renames his `Applied` folder to `Submitted` (the app reads either). Details in `docs/12`.
- **Inbox speed D-4 (D4-1, D4-4):** merged 2026-12-16, live after a restart. Inbox list drops the heavy brief/Summary columns and loads them when a tender is opened; search fallback capped at 1000 rows. Follow-up merged 2026-12-16: tenders with an empty reference or description are now found by the search box.
- **Fable audit, 16 Dec (F-1 to F-12, batch A merged 2026-12-16):** batch A (F-1, D1-4 expired test dates and F-2 `semver` audit) is done and checked at +30 and +90 days with `npm run test:timesweep`. Two-PC OneDrive sync safety (B1: document lists kept after a Pull, a Push asks before replacing a newer snapshot, per-PC times, bid folders on one PC) is merged 2026-12-16 (live after a restart); B2 (relative document paths) is parked; smaller items in batch C; F-9 (bid folders on one PC) and F-12 (private repo) wait for Ahsan. Plan: [`plans/2026-12-16-fable-audit-fixes.md`](plans/2026-12-16-fable-audit-fixes.md).
- **F2-25 no daily spend cap for Claude (merged 2026-12-17, live after a restart):** Ahsan 17 Dec; the $3/day limit counts and holds back only DeepSeek and Gemini. Settings label and Today notice say so.
- **F2-24 unreadable fit reply (merged 2026-12-17, live after a restart):** one cut-off AI reply no longer pauses the whole fit check for 2 hours; it is logged, retried once in smaller pieces, then skipped until the next run.
- **Deeper audits (2026-12-16, read-only):** D1-D6 done, 26 findings (8 high): deadlines with "P.M." read as night (D1-1, fixed in D-1, merged 2026-12-16), a restore deletes newer tenders' documents (D2-1, with D2-4 own uploads in no backup and D2-6 a crash mid-restore: fixed in D-2, merged 2026-12-16), unrelated tenders merged on generic references (D3-1, fixed in D-3, merged 2026-12-16), bid security read as the tender value (D3-2, same), the M&R rule too wide (D3-3, waits for Ahsan's wording), firm-private AI work can reach DeepSeek on Auto (D5-1). Fix chunks D-1 to D-6 join the plan above (D-7a parser fixes for PSDF, PSEB, Tender Services and far-future dates: merged 2026-12-16; D7-1 scanned-PDF reading fixed, merged 2026-12-16; D-3b generic fiscal-year references merged 2026-12-16; D-3d narrower M&R rule and D-3c read-only value-filtered list (`npm run report:value-filtered`) merged 2026-12-16; BPPRA NIT link D7-12 deferred); D-7c live-portal fixes (GIZ e-tender list, PID retired, retry after a timeout, blocked vs empty pages, Punjab titles, KP-TEVTA, UNGM) merged 2026-12-16; F2-14 (`npm run restore:value-filtered`: only deposit-worded stored values are rechecked; one tender restored live 2026-12-16, 347 real small values stay filtered) merged 2026-12-16; F2-18/F2-19 (no-write recheck of all listings under PKR 3M, permanent restore, wording fixes; no value over PKR 25M among the 45 readable) merged 2026-12-17; F2-14c (`--only <id>` restores exactly one named listing) merged 2026-12-17; the MoFEPT "0 of 6 relevant" case parses 21 items from the live page, so it is a keyword match, not a parser fault (PSDA says "No Opening"); D-7b follows. Results: [`plans/2026-12-16-deep-audits.md`](plans/2026-12-16-deep-audits.md#results).
- **Follow-up plans (2026-12-17):** plans 1 and 3 are done; plan 2 is in [`plans/2026-12-16-followups.md`](plans/2026-12-16-followups.md). Open: F2-10 AJK restore and "exam printing" star, F2-11 re-score, F2-22 re-measure on 24 Dec, and the solar keep-words question for Ahsan.
- **F2-12 "needs a Claude key" note:** merged 2026-12-16.
- **F2-6 flaky bid-folder test:** merged 2026-12-16.
- **D-6 Today portals card (D6-2) and AI-cap notice (F2-4):** merged 2026-12-16.
- **C3 tidy-ups (F-10, F-11, D7-17) and F2-7:** merged 2026-12-16. Left: `scripts/agent-board/` unused exports and the 2 unused dependencies knip lists (`@napi-rs/canvas`, `tesseract.js`) were not touched.
- **D-5b (firm-private features Claude only), merged 2026-12-16 (Auditor passed):** server refuses and reads other engines as Claude; AI Tools shows only Claude for the four firm-private features. Live after a restart.
- **D-5 (AI privacy, $3/day ceiling, uncounted replies), merged 2026-12-16:** D5-1, D5-2 and D5-3 built; details in `docs/12`. Live after a restart; Ahsan can change the ceiling under **Settings & data > AI Tools**.
- **Agent work board:** merged 2026-12-14; the operator added the `NOTION_TOKEN` secret and a trial claim reached the Notion table the same day. Watch the first days for false refusals (areas claimed too wide).
- **Keywords as a wide net (plan `docs/plans/2026-12-13-keywords-wide-net-build.md`):** chunk 1 (fit check engine) merged 2026-12-13, live after a restart. Chunk 3 (weekly tune-up suggestion) merged 2026-12-13, live after a restart; chunk 4 (re-score and calibrate on live data) needs Ahsan's go, about 17 December.
- **Today "Finding good fits" card (chunk 2 of the wide-net plan):** merged 2026-12-13, live after a restart. Check the card again 3-4 days later, with chunk 4.
- **Fit snapshot, Undo rule and Top picks confidence line:** merged 2026-12-13 (migration `v23` runs on the next start; safety copy `data/backups/safety/before-fit-snapshot-20261213_123023.zip`); details in `docs/12`. Later options in the plan: "Why ranked here" line (2B), fit as a learner input (2C) once about 150 decisions exist.

- **Refresh skips saved files F2-21 (17 Dec):** the Refresh path no longer downloads documents a tender already has; merged 2026-12-17, live after a restart.
- **Relative file paths B2 (16 Dec):** Vault and proposal files are saved relative to the data folder so a Pull or a restore on another PC finds them; merged 2026-12-16, live after a restart (migration v26 rewrites existing rows; safety copy `before-relative-paths` taken).
- **Eligibility gate Phase 1B (16 Dec):** open tenders the fit check rated 60 or more are read for knockout clauses (registrations, PEC category, turnover, similar projects, JV rules) and matched against every company and verified Vault card; Inbox badge and a Detail **Eligibility** section; merged 2026-12-16, live after a restart (new migration v25).
- **Vault import C2 (16 Dec):** Firm Vault folder import now previews the cost, runs in the background with Cancel, 50 new files per run (F-8, D6-3); merged 2026-12-16, live after a restart.
- **Document stall D7-2 (16 Dec):** documents now download (one at a time) during a deep scan; merged 2026-12-16, live after a restart.
- **UI freezes C1 (16 Dec):** F-7, D4-2 and D4-3 merged 2026-12-16, live after a restart (post-scan push queued, daily backup waits while busy, file check hourly; file check 9.9 s to 0.7 s per cycle at 21,000 documents).
- **Backup clean-up (16 Dec):** safety copies now kept 30 days, at most 5 merged 2026-12-16; the 8 old loose `.db` files and 2 manual 11 Dec bundles were deleted with Ahsan's yes (333 MB freed).
- **Backup policy (Option A):** compact backups with rotation, `safety/` folder and `npm run backup:safety`, Delete for safety copies, weekly OneDrive copy and monthly VACUUM merged 2026-12-13; the one-off tidy-up of `data/backups` was done the same day (empty `-wal`/`-shm` leftovers removed, the five safety copies zipped into `safety/`). After the restart, the first daily backup rotates the older daily files. Plan: [`docs/plans/2026-12-13-backup-policy.md`](plans/2026-12-13-backup-policy.md).
- **CI flakes (agent-board claim order, AI Tools button contrast):** merged 2026-12-14; details in `docs/12`.
- **`css-what` audit override:** merged 2026-12-13 to turn CI green again; remove the `overrides` entry in `package.json` once `cheerio` ships a fixed `cheerio-select` (details in `docs/12`).
- **Keyword save races (`A1-4` to `A1-6`):** merged 2026-12-13; details in `docs/12`.
- **Client audit fixes A4-1 to A4-6:** merged 2026-12-13; details in `docs/12`.
- **December audit, batches 5-7:** merged into `main` 2026-12-13; details in `docs/12`. Follow-ups merged 2026-12-13: DA-17 (backups keep only the verified bundle; the Settings list labels older loose `.db` rows, which are no longer cleaned automatically) and the Gemini part of AI-9 (Gemini cooldowns use the shared store). The wider text/vision transport merge from AI-9 is left out on purpose. Plan: [`docs/plans/2026-12-13-items-2-5.md`](plans/2026-12-13-items-2-5.md).

**Operator checks (the app was restarted on 2026-12-11, so migrations `v18` to `v22` and the SPPRA clean-up have run):**

- **Re-published sweep made safe (merged 2026-12-13, `DED-8`):** after the restart, check EPADS-S-26120847498 shows once in the Inbox (the start-up merge runs once).
- **AKRSP portal (merged 2026-12-12):** new `akrsp` donor/NGO portal (`docs/12`); after the restart, run one deep scan of AKRSP and check its closing dates and documents.
- **Tender popup (merged 2026-12-12):** open a Pipeline card and check the centred popup, its four tabs and the **More** menu.
- **Old tenders (`DL-12`, merged 2026-12-12):** after the next restart, check the five 2023 KP-TEVTA notices have left the Inbox.
- **Alerts:** work down the waiting alerts. Step 2 (merged 2026-12-12): after the restart, later deadlines and corrigendum-file changes wait for Accept as separate tick-box lines, and an alert with no notice file shows a portal page screenshot; check one new alert's picture.
- **Summaries and exclusions:** Summaries fill in ten tenders every two minutes; check that M&R and PKR 25M-or-less tenders moved to Filtered out.
- **Portal health:** check the **By portal** tiles and Portals-page numbers; Quiet uses category defaults until a portal has 5 active days.
- **Documents:** after the UNDP fix, check the other portals for tenders that silently save 0 documents.
- **Tender chat and AI setup:** ask a few questions on a tender with a long RFP and check the citations and the cost in **AI usage**; on the Claude card **Test** Haiku 5.5 and Sonnet 5.5; watch the fit check's results and cost and adjust the line-of-work text or the 60 / 40 thresholds if needed.
- **Keywords:** load the new nine-group keyword set through preview and apply, then one deep rescan.
- **OneDrive bid folders:** check **Settings & data → OneDrive folders** after the first check (folders outside a stage folder and duplicate bids are listed there), and add the coordination paragraph to the operator's Claude daily sync.

**Approved roadmap (planned 2026-12-13, build in order):**

- **Phase 0B — OneDrive machine-to-machine snapshot sync (merged into `main` 2026-12-14):** atomic `VACUUM INTO` bundle Push/Pull sync between two PCs with DPAPI secret preservation, conflict confirmation gate, post-scan auto-push, Settings UI, and startup update notice (keeping Proposal Studio, Firm Vault, MiniLM, and Pipeline Gantt). Plan: [`plans/2026-12-13-phase-0-cleanup-and-onedrive-sync.md`](plans/2026-12-13-phase-0-cleanup-and-onedrive-sync.md).
- **Phase 1 — Activate Firm Vault & Automated RFP Eligibility / JV Gate (Part 1A merged into `main` 2026-12-14; Part 1B merged 2026-12-16):** bulk OneDrive Vault import, 5-pillar Vault readiness checklist, and automated page-cited knockout/JV qualification badges (`Eligible (Solo)` / `Eligible with JV` / `Knockout gap`) on high-fit tenders. Plan: [`plans/2026-12-13-phase-1-firm-vault-and-eligibility-gate.md`](plans/2026-12-13-phase-1-firm-vault-and-eligibility-gate.md).
- **Phase 2 — Live Bid Checklist, Milestones & OneDrive / Proposal Studio Bridge (merged into `main` 2026-12-14):** interactive submission checklist (`N/M ready` on Pipeline cards), pre-bid/clarification/CDR milestones on Today, Pipeline Gantt and `.ics` export, OneDrive deliverable linking, and 1-click Proposal Studio export to OneDrive bid folders. Plan: [`plans/2026-12-13-phase-2-bid-checklist-milestones-and-studio-bridge.md`](plans/2026-12-13-phase-2-bid-checklist-milestones-and-studio-bridge.md).

**Not built yet:** _(none — Fit-score disagreement view and Filtered-out recovery helper merged into `main` 2026-12-13; details in `docs/12`.)_

Finished work merged 2026-12-05 to 2026-12-11 is listed in [`archive/14-backlog-done.md`](./archive/14-backlog-done.md); details are in `docs/12`.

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
