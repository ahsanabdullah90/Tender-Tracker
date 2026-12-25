# 14. Active Backlog & Next Steps

**Last updated:** 2026-12-25 · **System Baseline:** v1.9.0 (Plans A–F implemented: BidBrief, 48h Closing Alerts & Digest, Two-Speed Pagination, Parallel Portal Workers & `ScraperErrorCode`, Production Runtime Separation, Offline `local_ocr` Fallback, Standalone Desktop Window & System Tray, and Network Health Monitor & Anti-Corruption Safeguards; Master Plan Workstreams A–G, Architectural Milestones #1–#5, Migration `v7`–`v10`, WS1–WS5 Firm Vault & Proposal Studio, UNDP & World Bank Multilateral Connectors, Comprehensive Codebase Audit Waves A–D `AUD-001`–`AUD-068`, Upgrade Wave 2 (`2.1`–`2.5`), Upgrade Waves 4–5 (`4.1`–`5.3`), the A-grade quality pass, and UI/UX Phases 1–4 completed and merged into `main`; §0 below lists what is still open; finished work is in `docs/archive/14-backlog-done.md`).

This document tracks **open work and active operational monitoring**. All historical investigations and archived fix logs live in [`docs/archive/`](./archive/).

---

## 0. Open Items & Recent Follow-ups

The short version of this list is the root [`STATUS.md`](../STATUS.md); keep both in step.

- **EX-1b qualify page (25 Dec):** **Can we bid?** in Proposal Studio (merged into `main` 2026-12-25, passed by the Auditor; live after the next restart). **Open: its Done-when check on the Frontier Technology EOI and ten dropped tenders needs Ahsan and the real RFPs read with bands.**
- **UP-9b (25 Dec):** only your own actions count as local changes for OneDrive sync (T-6) (merged 2026-12-25, passed by the Auditor).
- **EX-1a (25 Dec):** Vault fact register with proof and marking bands in the compliance matrix (merged 2026-12-25, passed by the Auditor; migration v42 runs at the next restart; H-1 open for later). EX-1b counts similar contracts from the projects register; EX-1c (25 Dec, merged into `main` 2026-12-25): prescribed firm-profile cells now state those facts, live after the next restart.
- **EX-4a (25 Dec):** client list with where each client is found and a quiet-client alert (merged and passed by the Auditor; migration v41 runs at the next restart): Clients panel on the Portals page, "Where did you find it?" prompt for hand-added and source-less tracked tenders. The EX-4a2 follow-ups and EX-4b (NAVTTC own site, a trial source) are merged. Open: review the NAVTTC trial on 2027-01-08 and keep or remove it. UP-6 (closing date sources and the dates-to-check list, v43) is merged and passed by the Auditor; its follow-ups (UP-6b) are merged too.
- **UP-7 (25 Dec):** one journey test against the built app, with one and two profiles, part of `npm run verify` (branch `w3/up-7`, merged into `main` 2026-12-25).
- **UP-5 (25 Dec):** a Windows check on every push to `main` and a weekly knip and time sweep (branch `w3/up-5`, merged into `main` 2026-12-25). **Open: it starts at the next push; read the first run then.**
- **EX-1b first part (25 Dec):** a reason for every dropped tracked tender, and Won, Lost or Cancelled with scores and winner (branch `w3/ex-1b0`, schema `v40`, merged into `main` 2026-12-25; live after the next restart, safety copy first). The qualify page follows (see above).
- **UP-3 (25 Dec):** portal drift alarm (branch `w2/up-3`, merged into `main` 2026-12-25): "Layout changed?" health state, saved page HTML under `data/layout-snapshots/`, accept endpoint; the Health page button to accept a new layout followed as UP-3b.
- **UP-2 (25 Dec):** Health page, daily `quick_check` and a once-a-day tray notice (branch `w3/up-2`, merged into `main` 2026-12-25). UP-3's layout flag and its accept button followed as UP-3b.
- **UP-8 (25 Dec):** monthly restore drill of the newest backup, reported on the Health page (branch `w3/up-8`, merged into `main` 2026-12-25).
- **CI-D (24 Dec):** tidy-up (branch `w2/ci-d`, merged into `main` 2026-12-25): dead functions and constants removed, constants used only in their own file un-exported, one fit-verdict prune helper, `knip.json`, one confirm dialog for Pass, Lost and Delete, and the +90-day time-sweep backup failures fixed (a test-clock artifact, not a real expiry). Report only: `@napi-rs/canvas` is `^1.1.1` while `pdfjs-dist` 4.10.38 asks for `^0.1.65`; no dependency changed.
- **CI-C (24 Dec):** audit items CI-5 and CI-7: five near-limit files split and the main client chunk cut from 627 kB to about 455 kB by lazy-loading Pipeline, Alerts, the Studio and the tender panel (branch `w3/ci-c`, merged 2026-12-24). The `src/shared/types.ts` split is merged too (branch `w3/types-split`, 2026-12-25).
- **UP-9 (25 Dec):** two-PC guard: "open on the other PC" warning and an update-needed page for a newer database (merged 2026-12-25, passed by the Auditor; T-6 is UP-9b).
- **UP-10 (24 Dec):** crash guard: log, Health card and clean exit after an uncaught error (merged 2026-12-25).
- **UP-1 (24 Dec):** verified copy of the database before any pending migration, refusing to start if it fails (merged 2026-12-25, passed by the Auditor).
- **CI-A (24 Dec):** Studio per profile (bid checklist, milestones, drafts, snapshots, RFP forms, tender chat each limited to the active profile; code-integrity fix A). Merged into main 2026-12-24. CI-B (governance test for profile scoping, strict no-profile check under tests, queries out of `profileBackfill.ts`, personal paths out of three docs) follows.
- **CI-C (24 Dec):** audit items CI-5 and CI-7: five near-limit files split and the main client chunk cut from 627 kB to about 455 kB by lazy-loading Pipeline, Alerts, the Studio and the tender panel (branch `w3/ci-c`, merged 2026-12-24). **Open: split `src/shared/types.ts` (499 lines) after CI-A merges.**
- **CI-A (24 Dec):** Studio per profile (bid checklist, milestones, drafts, snapshots, RFP forms, tender chat each limited to the active profile; code-integrity fix A). Merged into main 2026-12-24. **CI-B (24 Dec, branch `w1/ci-b`, merged into main 2026-12-25):** profile-scoping governance test, "no `.prepare(` outside `src/server/db/`" check, strict no-profile error under Vitest, `profileBackfill.ts` queries in the repository, personal paths out of three docs plus a QA-4 check.
- **P-5 (23 Dec):** backup restore and OneDrive sync with profiles proved by tests, the Pull's local-change check now sees profile state, and the Profiles docs pass is done (branch `w1/p-5`, merged 2026-12-23). **Open, PR-7: drop the frozen per-tender columns in `tenders` and the `tenders_ps` view and triggers** on or after the date 30 days after both PCs run Profiles (the first PC started 2026-12-23; the earliest possible date is 2027-01-22, later if the second PC started later). Do it as one migration after a safety copy, and not before the Planner approves. Known limit: a company cannot be on two profiles' teams for the same tender (`409`, P-4b).
- **P-4b (23 Dec):** own companies and JV partners per profile and a bid folder root per profile: merged into `main` 2026-12-23 (plan [`docs/plans/2026-12-23-p4b-companies-and-bid-folders.md`](plans/2026-12-23-p4b-companies-and-bid-folders.md), all five answers yes): per-profile firms, Vault records and bid folders are done and tested; including the Vault "Also use in <profile>" button; Auditor follow-ups P4B-1 to P4B-6 fixed.
- **P-4a (23 Dec):** per-profile M&R and value-floor rules, fit-spend warning ($1 a day per profile, warns only), keyword groups, keyword history, Track/Pass log, learned priority and fit scorecard read only the active profile, P2D-1 and P2D-2. Merged into `main` 2026-12-23 (after P-4m and P-3, Auditor follow-ups P4A-1 to P4A-5 done). P-4b (own companies, JV pool links, bid folder root per profile) follows.
- **P-4m (23 Dec):** schema `v38`, keyword group names unique per profile (not table-wide). Merged 2026-12-23 after the Auditor's review (follow-up P4M-1 fixed); live after the next restart (safety copy first).
- **S4 (23 Dec):** Approved text library (`content_blocks`, schema `v35`): Vault panel to add, edit and approve reusable wording, drafting reuses approved text first and lists what it reused, Promote to Vault can save a section as new unapproved text. Merged 2026-12-23; live after a restart (its migration runs then, after a safety copy).
- **P-2a (23 Dec):** profile context for requests and jobs merged 2026-12-23 after the Auditor's review. **P-2b (23 Dec, merged 2026-12-23 after the Auditor's review):** the scan matches every profile, a profile sees only tenders it has a state row for, the tray digest shows the union, and the Auditor's follow-ups P2A-1 to P2A-4 and P2A-6 are done. **P-2c (23 Dec, merged 2026-12-23 after the Auditor's review):** the Auditor's P2B-1 to P2B-3 and the fit check per profile (own listing verdicts, spend per profile). **P-2d (23 Dec, merged 2026-12-23):** Auditor follow-up P2C-1, each profile settles its own fit rescue. **P-2e (23 Dec, merged 2026-12-23 after the Auditor's review):** Auditor follow-up P3R-5, a tender that stops matching a profile drops that profile's untouched row; P4A-3 too: the M&R and value clean-up drops an excluding holder's untouched row and the value restore judges each profile by its own rules. Next: P-3 (the client switcher and `?profile=` on the browser links); per-profile keyword group editing and the $1 per day fit warning are P-4.
- **V1 (23 Dec):** Projects register (`firm_projects`, schema `v33`): Vault list and form, drafts from project cards that the operator confirms one by one, best projects per RFP with reasons, TECH-2 filled from confirmed records. Merged 2026-12-23; live after a restart (its migration runs then, after a safety copy). S4 (approved text library) follows.
- **P-1c (23 Dec):** Profiles follow-ups P1B-1, P1B-2, P1B-4 merged 2026-12-23; the duplicate merge also moves RFP key positions to the kept tender; still open: the P-5 note that `tenders_ps` is dropped before the old columns (P1B-5).
- **P-1b (23 Dec):** Profiles data move merged 2026-12-23 after the Auditor's review (follow-ups P1B-1, P1B-2, P1B-4 are P-1c, before a second profile): schema `v31` copies today's state into Profile 1 (count check aborts on a mismatch), reads and writes go through the `tenders_ps` view, retention and the sweeps look at every profile; live data moves at the first restart after a safety copy. Key positions join the duplicate merge once V2 is merged.
- **P-1a (23 Dec):** Profiles schema `v30` (empty tables, Profile 1 row, `profile_id` columns, shared stage helper); merged 2026-12-23.

- **P-0 (23 Dec):** Profiles survey written (`docs/plans/2026-12-23-p0-profiles-survey.md`); merged 2026-12-23. P-1 to P-5 are not built.

- **P4-8 (23 Dec):** every keyword write path records history (a guard test stops scripts bypassing it) and the missing 17 Dec 06:45 entry is added; merged 2026-12-23.
- **P4-4 (23 Dec):** the `.xlsx` draft export button was already fixed by S-2/S-3; a UI test now guards it; merged 2026-12-23.
- **DR-5 (20 Dec):** start-up document self-check once per update; merged 2026-12-20.

- **DR-3 (20 Dec):** daily document retries for up to 5 days on open tenders; merged 2026-12-20. DR-5 (start-up self-check) waits for KP-2b.

- **U-1 (20 Dec):** UNGM ILO notice 326099 checked: the portal itself extended 19 to 20 Dec and the app caught it in Alerts; parser test added. Merged 2026-12-20.

- **B-2 (20 Dec):** short generic titles from different organisations no longer merge across portals (`DED-9`); merged 2026-12-20. Still open: remove the AJK file and "Also listed on" link from live tender TSE-2627121231861 (safety copy, Auditor pass, owner's yes) and let the AJK tender be found again on its next scan.
- **P4-7b (20 Dec):** Vite 8.4.4 via `npm audit fix` (critical advisory GHSA-p4f5-76q4-ffq7); merged 2026-12-20. CI turns green once it is on GitHub, which needs the owner's push.

**Open now (code & follow-ups):**

- **EP-1 (federal EPADS portal, merged 2026-12-18):** run both federal boards 1-2 weeks, then report EPADS-only count, duplicates and any wrong merge; decide whether EPMS stays a full source.

- **B-1 (BPPRA Portal notice keeps the whole report, merged 2026-12-20, live after a restart):** the saved report is no longer cut to a 3 KB digest; `B-0` then refreshes the 2 BPPRA tenders once after a restart.
- **KP-2b (merged 2026-12-19, live after a restart):** the start-up backfill and the Inbox detail auto-fetch count a tender's own files, and the old template "Tender Notice" link is dropped once a real file arrives. KP-3 (live re-fetch of 2 tenders) runs after Ahsan restarts the app.
- **EP-1a (merged 2026-12-19, live after a restart):** federal EPADS tenders are now queued for document download; the start-up backfill fills the 21 existing tenders after Ahsan restarts the app.
- **EP-2 (federal EPADS embedded annexures and no-file pages, merged 2026-12-23, live since the 2026-12-25 restart):** the adapter now also reads annexures shown in an `<embed>` viewer and saves the page text for tenders with no document page, so they read "portal published no files". Re-fetched on 2026-12-25 with Ahsan's yes, after a safety copy: FED-P252951 got its 2 files and five open tenders with no document page kept the page text. Open: EPADS-K-26120814589 (KP) still returns no documents.
- **V2 (Plan 8, personnel database and key-position matcher, merged 2026-12-23, live after a restart and a safety copy; Auditor fixes V2-1, V2-2, V2-5 done):** Vault **Personnel** list and form, **Suggested from CV cards**, Studio **Key positions and team match**, TECH-5/6 filled from confirmed people. Migration v32 runs at the next restart. Next in Plan 8: S1 compliance matrix, then S2 marking-scheme review.
- **S1 (Plan 8, compliance matrix, merged into `main` 2026-12-23, live after a restart):** Studio **Compliance matrix**: requirements and evaluation criteria read from the RFP with their pages, Covered / Partial / Missing from the draft and the Vault, your own status edits, Excel export to `02 Internal Analysis`. Migration v34 runs at the next restart. Next in Plan 8: S2 marking-scheme review.
- **S2 (Plan 8, marking-scheme review, merged):** Studio **Marking-scheme review**: scores the current draft against the RFP's marked criteria, shows marks per criterion, where marks are lost and what to add, saved per draft version. Migration v35 runs at the next restart. Next in Plan 8: S4 (text library, Worker 2).
- **KP-2 (merged 2026-12-19) / KP-3 (live, pending):** KP and Sindh EPADS "Template" labels and the old "Tender Notice" link are fixed in code. KP-3: after a safety copy, a quick Auditor look and the Planner's yes, re-queue the Tender Notice tender and retry the Sindh empty-file tender once; the 64 Passed tenders stay unqueued.
- **Plan 5: Proposal Studio v2, Multi-Profile Firm Vault & Ops Roadmap ([`plans/2026-12-17-studio-profiles-and-ops-roadmap.md`](plans/2026-12-17-studio-profiles-and-ops-roadmap.md)):** chunks in [`plans/2026-12-17-plan5-roadmap-chunks.md`](plans/2026-12-17-plan5-roadmap-chunks.md), decisions in [`plans/2026-12-17-roadmap-decisions.md`](plans/2026-12-17-roadmap-decisions.md), `R-1` folder rules in [`plans/2026-12-17-folder-rules-R1.md`](plans/2026-12-17-folder-rules-R1.md) (done; keep current OneDrive structure untouched), `R-0` profile design in [`plans/2026-12-17-profile-data-model-R0.md`](plans/2026-12-17-profile-data-model-R0.md) (owner decisions recorded).
  - **Merged (2026-12-17..18, live after a restart):** `S-1` (Proposal Studio sidebar screen), `S-2` (draft Preview, Open in Word/Excel, Show in folder, Delete), `S-3` (4-subfolder layout, procurement-type naming & auto-save), `V-1` (Firm Vault company roles & dynamic registrations, `v27`), `BP-1` (BPPRA "Documents failing" fix + `Portal notice` caching), `ST-1` (plain-English Storage & logs redesign), `R-2` (sync on launch & close with 1 OneDrive copy and 5 safeguards), `O-1` (Browse…/Open folder for Opportunities & Sync), `R-3a` (missed jobs at launch), and `R-3b` (Settings → General auto wake-up/shutdown).
  - **Merged (2026-12-21):** `T-1` (pass-reason understanding for AI Fit, Profile Tune-up & Priority Learner, `v29` — live after a restart), `V-3` (registration expiry warnings on **Today** and the Bid Checklist, 60-day default window, no schema change), and `S-4` (per-opportunity Lead Bidder / JV selector and non-blocking pre-flight strip in Proposal Studio, no schema change).
  - **Skipped by owner (2026-12-21):** `V-2` (Claude certificate extraction per registration).
  - **Remaining open:** `P-1`.. (Multi-Profile workspaces + Profile Switcher).
- **Plan 6 (document self-repair, [`plans/2026-12-19-document-self-repair.md`](plans/2026-12-19-document-self-repair.md)):** `DR-1` stored document state per tender is merged (2026-12-20; migration v28 runs at the next start, safety copy first). Next: `DR-2` portal health counts only real failures (merged 2026-12-20), `DR-4` Retry all missing on portal tiles (merged 2026-12-20), `DR-6` Support Desk notice (merged 2026-12-20).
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
