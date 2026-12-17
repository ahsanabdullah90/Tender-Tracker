# 14. Backlog archive: finished work

Moved from [`docs/14`](../14-active-backlog.md) on 2026-12-07, 2026-12-09, 2026-12-10, 2026-12-11, and 2026-12-17. Open work stays in `docs/14` section 0.

**Merged 2026-12-12 to 2026-12-17 (moved from `docs/14` on 2026-12-17).** Details are in `docs/12`.

- **Priority Learner 2B & 2C, F2-24 clock fix & shared detail-page discovery (2026-12-17):** added the Inbox Detail "Why ranked here" strip (`explainPriorityRanking`) and independent `fitSlope` / `fitSectors` / `fitWorkTypes` learning, preserved explicit `options.nowMs` across multi-batch fit checks (`tenderFit.ts`), and moved detail-page URL predicates into `src/shared/detailDiscovery.ts` (plus live Solar OFF, tightened works, and Education/ECE/TVET/LMS/AI keywords).
- **Detail Change history keys, BrightSpyre detail discovery & Windows taskbar icon (2026-12-17):** prefixed sibling keys in `Detail.tsx`, enabled BrightSpyre alphanumeric `/jobs/<slug>` detail discovery + 25k ToR/`#instruction` enrichment + auto-fetch, and branded the Windows `--app` window with `TenderTracker.DesktopConsole` + `public/favicon.ico`.
- **Follow-up plans 1 & 3 and merged Plan 2 items (2026-12-16 to 2026-12-17):** `F2-1` fiscal-year ref guard, `F2-2`/`F2-18`/`F2-19`/`F2-14`/`F2-14c` value-filtered recheck & permanent restore (`npm run restore:value-filtered`), `F2-3`/`F2-12`/`F2-13` Claude-only firm-private enforcement, `F2-4` Today AI-cap notice, `F2-5` search fallback null fix, `F2-6` flaky bid-folder test, `F2-7` merge wording, `F2-8`/`F2-9` 30-day/5-copy safety backup cleanup, `F2-15` OCR re-read, `F2-17` `jszip` devDependency, `F2-21` Refresh skip cached files, `F2-24` unreadable fit-reply recovery, `F2-25` no daily spend cap for Claude.
- **Deep audits D-1 to D-7c (2026-12-16):** `D-1` P.M. deadlines & `formatClosingDate` time-not-stated, `D-2` 14-day `.trash` restore safety + manual uploads in backups + crash recovery, `D-3`/`D-3b`/`D-3c`/`D-3d` generic-ref & bid-security guards + narrower M&R rule + `npm run report:value-filtered`, `D-4` Inbox `fields=summary` speed, `D-5`/`D-5b` AI privacy + $3/day ceiling + uncounted replies, `D-6` Today portals card, `D-7a`/`D-7c` PSDF/PSEB/Tender Services/GIZ/PID/Punjab/KP-TEVTA/UNGM fixes, `D7-1` `@napi-rs/canvas` `Path2D` scanned-PDF OCR fix, `D7-2` document download during deep scans.
- **Fable audit batches A, B1, B2, C1–C3 (2026-12-16):** `A` dynamic test dates + `npm run test:timesweep` + `semver` audit, `B1` safe two-PC OneDrive sync, `B2` relative Vault & proposal paths (`v26`), `C1` queued post-scan push & hourly file check, `C2` background Vault folder import, `C3` checklist wording + `npm run capture:fixture` + unused exports cleanup.
- **Phases 0A, 0B, 1A, 1B & 2 (2026-12-14 to 2026-12-16):** SMTP/webhook digest & legacy repair retirement + `SUM-1` quick-facts consolidation (`0A`), OneDrive machine-to-machine snapshot sync (`0B`), Firm Vault bulk onboarding & 5-pillar readiness (`1A`), automated RFP eligibility & JV gate (`1B`, `v25`), live bid checklist, milestones & OneDrive/Proposal Studio bridge (`2`, `v24`).
- **Stage folders, wide-net chunks 1–3, backup policy, agent work board & December features (2026-12-12 to 2026-12-15):** `Submitted`/`Cancelled` stage folders, wide-net fit check + Today **Finding good fits** card + weekly tune-up suggestion, fit snapshot/undo (`v23`), compact rotating backups + `npm run backup:safety` + weekly OneDrive copy + monthly `VACUUM`, `agent-board` branch + Notion mirror, Pass reason modal, landscape dialogs, EPADS launch-link rewrite, learned priority weights, Background Tasks screen, AKRSP portal, centred DetailModal, `DL-12` long-past deadlines, `DED-8` safe re-published sweep, CI flakes & `css-what` override, keyword save races (`A1-4`..`A1-6`), client audit fixes (`A4-1`..`A4-6`), and December audit batches 5–7.

**Merged 2026-12-05 to 2026-12-11 (moved from `docs/14` on 2026-12-11).** Details are in `docs/12`.

- **Alerts tab, step 2 (2026-12-12):** later deadlines held until Accept, corrigendum-file changes as tick-box lines, portal page screenshot when no notice file is saved.
- **Alerts tab, step 1 (2026-12-11):** corrigenda and addenda wait in **Alerts** to accept, edit or reject beside the notice (migration `v20`).
- **Portal health, Phase B (2026-12-11):** scan history (`v21`), Inbox **By portal** tiles, Portals-page numbers and 14-day strip, Today **Portal watch**, Blocked/Quiet tray notice and digest line.
- **Provincial portals first, Phase A (2026-12-11):** `adb`, `ignite`, `kpitb`, `ndma`, `peef`, `sef` and `stevta` removed (20 portals remain); SPPRA template-notice link dropped and cleaned; KP read from EPADS; GB read past closed pages; `pages_available` stored (`v19`).
- **M&R and PKR 25M-or-less exclusions (`MATCH-12`) and the structured Summary (`SUM-1`, at most 500 words, `v22`) (2026-12-11).**
- **UNDP document downloads (2026-12-10):** SharePoint file lists read correctly, amendment files fetched.
- **Tender document chat and Claude Haiku as the main AI (2026-12-10, `v18`).**
- **AI setup after the December AI work (2026-12-09):** connection cards, Claude workspace ID, recommended AI per feature with backups, prompt caching, fit check.
- **Inbox home: Top picks plus categories (2026-12-06)**, **keyword filter redesign (2026-12-05)** and **OneDrive bid folders (2026-12-05; folder rules 2026-12-10).**

**December audit fixes (merged into `main` 2026-12-10).** Details, including the partly done items, are in `docs/12`.

- **Batch 1:** firm-private Gemini path removed (AI-3), AI prices (AI-1), summaries and scan checks without Gemini (AI-2, SCR-2), no downloads for specific unmatched listings (SCR-1), Firm Vault reload loop (CL-1), fit check refreshes open screens (AI-4), Today hides Review tenders (CL-3), AI usage log pruning and retention clamp (DA-7).
- **Batches 2-4:** search and list speed (DA-1 to DA-6, DA-8, DA-9, CL-2, CL-4 to CL-7, CL-14), scans and the document queue (SCR-3 to SCR-8, SCR-13 to SCR-17, DA-10, AI-13, AI-14), AI cost and routing (AI-5 to AI-7, AI-10 to AI-12, AI-15 to AI-17, AI-19). Partly done then: DA-2, CL-4, SCR-3, SCR-8, AI-16, DA-10; CL-4, SCR-3 and AI-16 were finished on 2026-12-12 and the rest on 2026-12-13 (`docs/12`).

**AI follow-ups merged 2026-12-07 to 2026-12-09 (moved from `docs/14` on 2026-12-09).** Their remaining operator checks are now one item in `docs/14` section 0; details are in `docs/12`.

- **AI architecture overhaul — Phases 1–4 & AI Processing Windows (merged into `main` 2026-12-07):** per-feature toggles and model routing across all 10 tools, DeepSeek V4 / OpenAI Vision OCR, background Auto-Brief and scanned Vault OCR, `[Firm Vault -> 48k RFP Digest]` prompt-cache prefix ordering, hybrid AI RFP form detection, AI-tailored custom outlines, one-click Prepare Bid, `v15` `ai_usage_logs` telemetry, daily USD spend cap, DeepSeek V4 Peak/Off-Peak pricing, and **AI processing windows** (`always | deepseek_offpeak | custom`). The old "Recommended + 50% off-peak hours" follow-up was replaced by the recommended AI per feature.
- **AI connections (merged into `main` 2026-12-08):** one card per AI service (DeepSeek, Anthropic Claude, Google Gemini, OpenRouter / other OpenAI-compatible) with its own sealed key; existing keys moved automatically; fixed the Claude **Test** failure and the false "Unsaved changes" note.
- **Claude workspace ID (merged into `main` 2026-12-08):** optional **Workspace ID** on the Claude card, sent as `anthropic-workspace-id` to anthropic.com only.
- **AI tender fit check (merged into `main` 2026-12-09):** AI scores tenders against the line of work, with a **Review** tab (`MATCH-10`); replaced the daily title check.
- **Recommended AI per feature (merged into `main` 2026-12-09):** Claude/DeepSeek/Gemini defaults per feature with cross-connection backups; the fit check runs on Claude Haiku any time with a DeepSeek Flash backup off-peak.
- **Slow server start-up (done, 2026-12-09, branch `fix/ai-audit`, merged into `main`):** `server.ts` skips startup rescoring when `backfillModelEmbeddings` updates 0 tenders and 0 tracks, and uses chunked `reScoreTendersAgainstTracksAsync(100)` with `setImmediate` yields when vectors are upgraded (`trackRescoreRepo.ts`, `embeddingBackfill.ts`).

**Completed follow-ups (2026-12-02 to 2026-12-06, all merged into `main`).** Each was one commit with its tests and docs; details are in `docs/12`.

- **Construction false positives (done, 2026-12-06, on `main`):** "only together with" words no longer match document text, and documents add a group only to a listing that names no work, so incidental words in bidding documents (solar street lights, "curriculum vitae", "non-consultancy") stop pulling construction tenders into groups (`MATCH-9`). Possible follow-up: stop downloading documents for unmatched listings that do name their work, since they can no longer be released by them.

- **Keep opened tenders and log removals (done, 2026-12-05, merged into `main`):** tenders the operator opened, bookmarked, noted or tracked are never hidden or removed for matching no keyword group (`MATCH-6`); every removal is logged with its title in `data/logs/removed-tenders.log`.
- **CI date fix (done, 2026-12-04, merged into `main`):** the date parser's fallback now always resolves to PKT, so the STEVTA test passes on GitHub's UTC runners; tests run on `TZ=UTC` locally too, and the CI actions moved to `v7` (Node 24).
- **Dedicated Sindh & KP education/training portals (done, 2026-12-04, merged into `main`):** added `kpitb` (`?page=N` SSR), `kptevta` (WP REST v2 `X-WP-TotalPages` + 90-day quick cutoff + `/category/tender/` HTML fallback), `stevta` (multi-form sequential `lnkNext` ASP.NET `__doPostBack` + publish-only `DL-8` cards), and `sef` (`table#example` open-only rows) via `sindhKpEducationAdapters.ts` (`23` $\rightarrow$ `27` canonical portals), captured offline fixtures, updated `portal-contracts.test.ts` / `docs-consistency.test.ts`, and added `tests/scraper/sindh-kp-education-adapters.test.ts`.
- **Sindh SPPRA open-window pagination & Sindh/KP watchlist aliases (done, 2026-12-04, merged into `main`):** raised `sppra` bounds (`quickMaxPages: 12`, `deepMaxPages: 20`) and replaced known-page early-stop with a PKT `lastSubmissionDate < today` cutoff (`sppraApi.ts`), expanded `track-priority-orgs` coverage with 8 Sindh/KP agency aliases (`trackMatcher.test.ts`), and added `{ liftNoTrackMatch: true }` to `isTenderSuppressed()` (`tenderLifecycleRepo.ts`, `ingestPipeline.ts`) so updated track keywords lift prior `no-track-match` suppressions.

- **Verification banner button (done, 2026-12-03, merged into `main`):** **Open <full portal name>** with a launch toast, the window raised to the front, **Done, resume scan** on the banner, and closing the window resumes the portal (`playwrightEngine.ts`, `NotificationCentre.tsx`).
- **Keywords subsystem fixes & optimizations (done, 2026-12-03):** fixed duplicate domain name `409` guard, `keywordRoot` plural stemming (`keywordUtils.ts`), bidirectional `-y`/`-ies`/plural matching and cross-track keyword dedup (`trackMatcher.ts`), `AUD-014` semantic-only rescore drop and no-op update skipping with precomputed track/tender vectors (`tracksRepo.ts`, `embeddingService.ts`), `domain_tracks_user_cleared` sentinel (`seeders.ts`), and client `TokenInput`/suggestion/delete-copy/KPI fixes.
- **Clear `GOV-10` allowlist (done, 2026-12-03):** split the last six files above 500 lines (`system.routes.ts` → `systemDigestRoutes.ts`, `overlays.tsx` → `menus.tsx`, `vaultCardExtractor.ts` → `vaultCardParsers.ts`, `dossierManager.ts` → `dossierLabel.ts`, `schema.ts` → `schemaVaultMigrations.ts`, `worldbankAdapter.ts` → `worldbankParsing.ts`) and emptied `ALLOWLIST` in `tests/unit/file-size-governance.test.ts`.
- **Keyword assistant `missed` and `starter` modes (done, 2026-12-03):** added **Catch missed tenders** (`mode: 'missed'`) for semantic-only matches in saved domains and **Start from a sentence** (`mode: 'starter'`, `DomainStarter.tsx`) in Add domain, with `keywordAssistantPrompts.ts` and scrollable `Dialog` bodies.
- **OCR model cost & daily counter pruning (done, 2026-12-03):** removed `gemini-3.8-flash` from `CANDIDATE_MODELS` (`geminiClient.ts`) ahead of 2027-01-01 and extended `pruneOldDailyVisionCounters` (`systemRepo.ts`) to prune expired `ai_keyword_calls_YYYY-MM-DD` rows.

- **F1 — Stale docs (done):** `docs/14` merge status, `docs/13` dates and the HLT-4 row, `docs/06` status count and `Lost` transitions, `docs/09` scope note. `docs/03` already listed `Lost` in the `pipeline_status` row, so it needed no change.
- **F2 — Waves gaps (done):** (a) `StandaloneTenderDetail.tsx` opens any tender by id from `GET /api/tenders/:id` in a slide-over, whatever its stage; Agency History links and Ctrl+K results use it, and it offers _Show in Inbox / Pipeline_. (b) A successful restore sends the SSE event `data_restored`; every other tab and the desktop window show a _Reload_ notice (the restoring tab keeps its own banner). Decision: one server event instead of a `BroadcastChannel`, because it also reaches the desktop window and other browsers, and the app already keeps one SSE stream open per tab.
- **F3 — `GOV-10` file splits (done for all 26 allowlisted files):** first 20 modules (`App.tsx`, `InboxScreen.tsx`, `crawlerEngine.ts`, `VaultTab.tsx`, `PortalsTab.tsx`, `tendersRepo.ts`, inbox `Detail.tsx`, `AppShell.tsx`, `tenderIngestRepo.ts`, `ingestJobsRepo.ts`, `tenderAnalysis.ts`, `dateParser.ts`, `ingestWorker.ts`, `parserHelpers.ts`, `ocrService.ts`, `documentExtractor.ts`, `scheduler.ts`, `tenders.routes.ts`, `ProposalStudioSection.tsx`, `undpAdapter.ts`), followed by the final 6 modules (`system.routes.ts`, `overlays.tsx`, `vaultCardExtractor.ts`, `dossierManager.ts`, `schema.ts`, `worldbankAdapter.ts`), are all under 500 lines; `ALLOWLIST` in `tests/unit/file-size-governance.test.ts` is now empty (details in `docs/12`).
- **F4 — Seal saved browser logins (done):** the HITL window now runs in a throw-away Chromium context loaded from and saved to the sealed `data/sessions/<portal>/browser-state.sealed` (`hitlSessionStore.ts`, `SEC-10`); old persistent profiles are converted once and deleted. Decision: Playwright storage state instead of sealing the profile folder, because a profile also keeps cache, history and IndexedDB that cannot be sealed while Chromium runs. Trade-off: session-only data outside cookies and local storage (IndexedDB, service workers) is not kept between windows.
- **F5 — Faster `npm run verify` and CI (done):** `npm run verify` 141 s → 48 s on the same machine (all 1,214 tests, same checks): `scripts/verify.ts` runs the three type checks, oxlint, the Prettier check (now `--cache`) and both builds in parallel, then Vitest, which no longer pins `maxWorkers: 2` (only `test:coverage` pins one worker). The three `tsc` passes are kept: the client and server passes check each side without the other's globals (DOM vs Node). CI drops the obsolete `tests-and-docs` branch and adds a `browser` job matrix (`test:visual` resolution + settings specs, `test:a11y`) with Playwright Chromium installed; the coverage step is unchanged.
- **F6 — Small UI follow-ups (done):** Settings section cards two to a row at ≥1920px (the Settings page widens to 100rem there); an inline script in `index.html` applies the saved theme and display size before first paint (same keys as `theme.ts` / `displaySize.ts`, pinned by `tests/ui/theme-boot-script.test.ts`); a vector mark `public/brand/logo-mark.svg`, redrawn from `icon.png`, replaces the three sidebar PNGs; `tests/visual/settings.spec.ts` covers every Settings section in light and dark and the no-flash boot. Favicons and the manifest icons stay PNG/ICO.
- **Readable document preview (done, 2026-12-03, branch `feat/readable-doc-preview`, merged into `main`):** **Preview** on a saved document opens a near full-screen viewer with fit-to-width pages, zoom, page jumps, previous / next document and Download, instead of a tiny frame in the side column. Details in `docs/12`.
- **Saved documents overlap (done, 2026-12-03, merged into `main`):** document names and type chips in the detail's _Saved documents_ list no longer draw over **Preview PDF** / **Download**; at narrow widths the buttons wrap under the name. Covered by `tests/visual/documents.spec.ts` at 1366–2560 px and `tests/ui/dossier-section.test.tsx`.
- **AI keyword suggestions (done, 2026-12-03, merged into `main`):** Gemini Flash-Lite **Suggest words** and **Suggest ignore words** in the Keywords dialog (`keywordAssistant.ts`, `POST /api/tracks/suggest`), free tier, no Urdu, 30-day cache, daily cap of 30.
- **SPPRA/KPPRA and ADB portal fixes (done, 2026-12-03, merged into `main`):** `fetchWithDispatcher` in `src/server/domain/tlsTransport.ts` fixes the `undici@8` dispatcher error that stopped `sppra` and `kppra` on Node 22; `adb` now reads the SearchStax Pakistan + Active listing (`adbAdapter.ts`) and reuses the sealed HITL browser state. Tests: `tests/scraper/adb-adapter.test.ts`, `tests/unit/base-scraper.test.ts`.
- **Documentation sync (done, 2026-12-03, merged into `main`):** every doc was compared with the code and corrected; `AGENTS.md` §4 and `CLAUDE.md` now carry the rule that docs travel with each change. Summary in `docs/12`.

---

## 1b. Quality Hardening (2026-12-01) — Completed, with Follow-ups

- **Completed:** same-origin loopback guard (`SEC-6`), strict login TLS (`SEC-7`), secrets sealed at rest with a DPAPI-wrapped key (`SEC-8`), `npm audit` clean via the `uuid` override, legacy domain shims removed, oxlint + Prettier in `lint`/`verify`/CI, all empty `catch {}` blocks replaced, `no-explicit-any` reduced 273 → 157, and `proposalGenerator.ts`, `ingestPipeline.ts` and `InboxScreen.tsx` decomposed (details in `docs/12`).
- **A-grade pass (2026-12-02, merged into `main`) — completed:** explicit `any` 157 → 0 and every oxlint warning cleared, so `lint:code` runs at `--max-warnings=0` (`GOV-11`); session cookie files sealed at rest (`SEC-10`) and dossier files served with `nosniff` plus download for non-allowlisted types (`SEC-9`); `bppraScraper.ts`, `schema.ts`, `embeddingService.ts`, `system.routes.ts`, `ui/index.tsx`, `PipelineScreen.tsx` and `VaultTab.tsx` split into focused modules; `GOV-10` module size budget (500 lines, reasoned allowlist that only ratchets down, 850 hard cap); `GOV-8` cycle check rewritten as linear Tarjan SCC (35 s → 0.3 s); the portal `login_url` seeder backfill fixed (it compared against `""`, an identifier in SQLite, so it never ran and logged `no such column`).
- **Follow-ups:** completed; see §0 (items F3 and F4).

---

## 1f. UI/UX Phase 4 — Polish (2026-12-02) — Merged to `main`

- **4.1 Copy pass (done):** sentence case across screens, plain section names (Reference documents, Verified facts, Recent scan logs), capitalised select options via `humanizeCode`; glossary of kept terms (tender, Track, Pass, Watching, Amended) is in the changelog.
- **4.2 Icons for emoji (done):** Lucide icons replace UI emoji; the stored `✨` keyword marker renders as a sparkle icon; clipboard summary keeps emoji.
- **4.3 Logo (done):** the sidebar uses the vector `public/brand/logo-mark.svg` (F6), redrawn from `icon.png`; a designer may still refine it.
- **4.4 Tender row (done):** title first, deadline right-aligned with red/amber bands plus _Urgent_/_Soon_ text, `ScoreMeter`, `LinkButton`/`IconButton`/link variants used for exports and banners.
- **4.5 Command palette (done):** Ctrl+K on every screen; sections, scans, theme, display size, tender search by title or reference; accessible combobox/listbox; listed in the shortcuts dialog.
- **4.6 Accessibility (done):** skip link + `<main>`, list semantics with `aria-current` and unread text, 32px icon targets, Popover/Flyout ARIA; axe scan of 5 screens x 2 themes reports 0 violations (`npm run test:a11y`).
- **4.7 Smoothness (done):** memoised rows and cards (row select 150 → 2 renders), boundary-only Inbox clock (30 s tick 150 → 0 row renders), board tick 40 → 0 card renders, windowed Inbox list above 200 tenders, SSE `documents_updated` refreshes coalesced (10 events → 2 refreshes); see `tests/ui/render-counts.test.tsx`.

---

## 1e. UI/UX Phase 3 — Screens (2026-12-02) — Merged to `main`

- **3.1 Lost outcome (done):** `Lost` status, Outcome column, confirmed Lost stage button, win rate `Won / (Won + Lost)`. No migration (no `CHECK` constraint on `pipeline_status`); retention keeps Lost like Won.
- **3.2 Pipeline drag and drop (done):** native DnD, **Move to…** menu per card, Alt+Arrow keys, Undo toast on every move, confirmation for Lost/Pass, counts and _Drop a tender here_ hints.
- **3.3 Gantt (done):** 5/8/12-week switcher, rem label column, inline result date per row; visual spec checks 12-week axis labels at 1366x768.
- **3.4 Portals (done):** search, tabs with counts, category groups, friendly error text (code in tooltip), one summary line.
- **3.5 Keywords (done):** 12-word preview with Show all, search across domains and words, token inputs for both lists (saved format unchanged).
- **3.6 Firm Vault (done):** guided three-step empty state, add/upload/card forms in dialogs, list tidy-up with expiry chips; no API changes.
- **3.7 Settings & Data (done):** left sub-nav at ≥1280px (tabs below), five sections with Danger zone last, unsaved-changes indication for AI and Alerts.

---

## 1d. UI/UX Phase 2 — Structure (2026-12-02) — Merged to `main`

- **Done (merged):** Today start page (KPI cards, closing in 7 days, amendments, portals, new matches, vault warnings; default for new users), notification bell replacing the permanent banners (HITL banner kept, dismissible per session), one Inbox filter bar with removable chips and a keyboard-shortcuts dialog (`?`), collapsible deadline strip (remembered, dark-mode contrast and narrow-width labels fixed), three-column Inbox at ≥1920px with capped Pipeline columns and wider Settings pages, two-line rows plus a tighter Compact mode, detail action bar with a **More** menu, sidebar Activity popover.
- **Measured (visual spec, Default / Compact rows):** 1366x768 7 / 12, 1536x864 8 / 14, 1920x1080 11 / 18, 2560x1440 20 / 25, 3840x2160 31 / 39; no page scrollbar or horizontal overflow at any size.
- **Follow-ups:** the `docs/13` HLT-4 row now points at `TodayScreen.tsx` (Portals online card) and `sources/PortalsTab.tsx` instead of `InboxScreen.tsx` (done 2026-12-02). The 1536x864 Default result is exactly 8 rows with the mock titles, so very long real titles may show 7; Compact gives 14. The Settings-page two-column grid at ≥1920px is tracked as F6 in §0.

---

## 1c. UI/UX Phase 1 — Foundations (2026-12-02) — Merged to `main`

- **Done:** toasts for failed actions, Keywords dialogs keep inline errors, Inbox/Pipeline loading/error/empty states, confirmed bulk Delete now / Archive expired, `*-ink` contrast tokens, rem type scale + Display size setting, fit-to-window Inbox shell, Playwright resolution smoke (`npm run test:visual`).
- **Follow-ups:** moving the KPI strip off the Inbox is done (Phase 2 Today page). Apply-before-paint for the theme class and extending the visual spec to Settings pages and dark mode are tracked as F6 in §0.

---

## 2. Completed Workstreams (WS1–WS5) & Upgrade Wave 2 (2.1–2.5)

All workstreams below (WS1–WS5) and Upgrade Wave 2 items (`2.1`–`2.5`) have been implemented and verified. Design rationales and detailed schemas for WS5 live in [`15-rfp-lifecycle-design.md`](./15-rfp-lifecycle-design.md).

### Execution Order, Sentinel Ports & Dependencies

Tender Tracker incorporates 5 high-value functional workflows ported from the **Sentinel** architecture (translated natively into TypeScript/Node.js/SQLite, omitting Python sidecars, Tauri IPC, and external ChromaDB daemons). The Node.js application process runs with **up to 2 GB RAM headroom** allocated for in-memory processing, vector dot products, multi-page PDF rendering, and document compilation to guarantee snappy desktop responsiveness.

| Phase       | Workstream & Sentinel Ports                                                                                           | Depends on                        | Core Deliverable                                                                                                                                                                                                                                                                                               |
| ----------- | --------------------------------------------------------------------------------------------------------------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Phase 1** | **WS2** ("Watch for Extension") + **Sentinel Feature E** (Anti-Hallucination URL Resolver)                            | —                                 | `'Watching'` status, 7-day post-deadline retention grace, corrigendum alert banner, and substring/word-overlap ($\ge 0.3$) title-to-`<a>` link resolver in `portalParsers.ts`                                                                                                                                  |
| **Phase 2** | **WS3** (Hybrid DeepSeek Engine) + **Sentinel Feature A** ("Paste Link" Extraction)                                   | —                                 | Provider-agnostic text client (`deepseek-chat`), privacy tagging (`public_tender` vs `firm_private`), daily budget cap in `ingestBudget.ts`, and "Paste Link" URL extraction tab in `AddTenderModal.tsx` via `POST /api/tenders/extract-url` (SSRF-guarded via `urlSafety.ts`)                                 |
| **Phase 3** | **WS4** (BrightSpyre Firm Adapter) + **WS1** (`tenderservice.pk` Re-enablement)                                       | Phase 2 (WS3 OCR routing)         | BrightSpyre HTTP RDFa connector for firm-level tenders/consultancies; TenderService newspaper clipping downloads, 21-day undated expiry policy, and cross-portal deduplication into statutory tenders                                                                                                          |
| **Phase 4** | **WS5a** (Firm Vault Foundation) + **Sentinel Feature B** (Compliance Gap Engine) + **Feature C** (Hybrid SQLite RAG) | Phase 2 (WS3 text engine)         | Multi-company registry, typed Knowledge Cards (`project_credential`, `personnel_cv`, `statutory_proof`) + 1,500-char overlapping text chunk embeddings in SQLite (fast in-memory dot product ranking within 2 GB RAM budget), and on-screen interactive Compliance Gap Analyzer (`gap_report` in `Detail.tsx`) |
| **Phase 5** | **WS5b–5d** (Proposal Studio) + **Sentinel Feature D** (Drafting Workspace & Word Hand-Off)                           | Phase 4 (WS5a Vault & Gap Engine) | RFP Prescribed Forms Inventory, 4 Word Packs (`.docx`) on company letterheads, A4 Excel Financial Framework (`.xlsx`), safe `-WORKING.docx` Word hand-off workflow, and Outline-First Custom Document Builder                                                                                                  |

Every workstream ships with tests mirroring the `src/` layout, synchronized docs per the `AGENTS.md` matrix, and a green `npm run verify`.

#### Completed Workstream 1: `tenderservice.pk` (`tender_services`) Re-enablement & Cross-Portal Deduplication

- **Status:** **COMPLETED** (`tenderServicesAdapter.ts`, `portalList.ts` upgraded to `tier: 'http'` / `accessMode: 'public'`, 21-day undated expiry in `tenderLifecycleRepo.ts`, detail discovery in `detailDiscovery.ts`).
- **Portal Context & Live Probe Findings:**
  - `https://tenderservice.pk` (`tender_services`) is a nationwide newspaper tender clipping aggregator (`171 KB` public listing HTML, 50 rows/page, `a#jobLink` hrefs `/<numeric_id>/<slug>`).
  - Listing rows place the newspaper category in `a#jobLink`, the **real tender scope summary** inside `<font color=grey>`, the **actual procuring agency** inside the HTML comment wrapping `<a id="company_sub_link">`, and the **newspaper publication date** in `calendar-search.php?date=YYYY-MM-DD`.
  - Detail pages (`https://tenderservice.pk/<id>/<slug>`) publicly expose a `Tender Details` table (`Tender id: Ts<id>e`, `Company Name`, `Department Abbreviation`, `Industry`, `Newspaper`, `Contact Number`, `Address`), while the scanned newspaper clipping image requires an authenticated session via `https://tenderservice.pk/permits/login.php` (already supported by `authenticatePortal` in `src/server/scrapers/portalAuth.ts`).
- **Planned Implementation Steps:**
  1. **Dedicated Portal Adapter (`src/server/scrapers/adapters/`) & Config (`src/server/domain/portalList.ts`):** Re-enable `tender_services` (`tier: 'http'`, `accessMode: 'public'`, `tendersUrl: 'https://tenderservice.pk'`, query pagination `?page=N` with `quickMaxPages: 2` / `deepMaxPages: 5`), running in **Phase 2** of Two-Phase Scan Execution after the 7 statutory boards.
  2. **Clean Field Mapping:** Use the `<font color=grey>` scope summary as `title`, the uncommented/detail `Company Name` as `organization` (never `"Tender Service"`), treat the listing date strictly as `publishDate` (`closingDate: null` until extracted from the clipping), and never store synthetic `Ts<id>e` aggregator IDs as `reference_no` so statutory reference numbers cannot collide or mismatch.
  3. **Authenticated Clipping Enrichment & Stage 2 OCR:** When operator credentials are configured for `tender_services`, authenticate via `src/server/scrapers/portalAuth.ts`, download the clipping image into `data/dossiers/`, and extract `closingDate`, `referenceNo`, and `BidBrief` via the WS3 Vision / OCR routing (`src/server/services/documentExtractor.ts`).
  4. **Cross-Portal Deduplication against Statutory Boards:** Leverage undated-vs-dated cross-portal matching in `src/server/services/deduplicator.ts` and `src/server/scrapers/ingestPipeline.ts` so newspaper notices that duplicate a statutory tender merge into `secondary_sources` (_"Also listed on Tender Services Pakistan"_) and attach the clipping to the canonical tender's `cached_dossiers` with zero duplicate Inbox cards.
  5. **Volume & Cost Guards:** Download and OCR clippings only for rows that match an active domain track; clipping OCR counts against the existing Vision / OCR budgets in `src/server/services/ingestBudget.ts`.
  6. **Undated Expiry Policy:** A `tender_services` tender whose closing date is never extracted expires from the Inbox 21 days after its newspaper `publishDate`, unless tracked or watched.
- **Acceptance Criteria:** Offline fixture parser test covering title / agency / publish-date mapping; no `Ts<id>e` value ever stored as `reference_no`; a fixture duplicate of a statutory tender merges into `secondary_sources` with zero new Inbox rows; untracked-track rows trigger no clipping download.

#### Completed Workstream 2: Tight-Deadline "Watch for Date Extension" (`'Watching'`) & Sentinel URL Guard

- **Status:** **COMPLETED** (Migration `v8`, repository methods, 7-day retention grace, UI Watching filter pill and button, Corrigendum alert banner, Sentinel anti-hallucination URL resolver).
- **Problem Statement:** Some relevant tenders are discovered when the closing deadline is too close (e.g., $\le 3\text{–}5\text{ days}$) to prepare a full bid, unless the procuring agency issues a **Corrigendum / Date Extension Notice** (often published on the closing day or 1–3 days after in newspapers or on the statutory portal).
- **Delivered Implementation:**
  1. **First-Class `'Watching'` Status (`src/shared/types.ts`, `src/server/db/schema.ts`, `src/server/db/repositories/tendersRepo.ts`):** Added `'Watching'` (_"Watching for Extension"_) to `TENDER_STATUSES`, with schema migration `v8` (`LATEST_SCHEMA_VERSION = 8`) adding `gap_report` column, and an updated state machine in `docs/06-pipeline-and-workflow.md`.
  2. **1-Click Action & Inbox Filter Pill (`src/client/components/InboxScreen.tsx`, `src/client/components/inbox/Detail.tsx`):** Added a **"Watch for Extension"** button next to **Track this bid** and **Pass** (highlighted when closing within $\le 5\text{ days}$), plus a **`Watching (N)`** quick filter pill and Corrigendum alert banner.
  3. **Extended 7-Day Post-Deadline Retention Grace (`src/server/services/retention.ts`, `src/server/db/repositories/tenderLifecycleRepo.ts`):** Retains `'Watching'` tenders for **7 days past `closing_date`** so late extension notices and newspaper corrigenda are captured; afterwards they retire to `Passed` with reason `"No extension issued"`.
  4. **Automatic Re-Promotion on Extension / Corrigendum (`src/server/scrapers/ingestPipeline.ts`):** When a re-scan detects `isCorrigendum = true` or a later `closing_date` on a `'Watching'` tender, sets `has_corrigendum = 1`, `viewed = 0`, logs scope corrigendum, and surfaces it via the alert banner.
  5. **Sentinel Anti-Hallucination URL Resolver (`src/server/domain/detailDiscovery.ts`, `src/server/services/ocrService.ts`):** Substring and word-overlap ($\ge 0.3$) title-to-`<a>` link matching in `extractTenderListFromHtmlWithAI` post-processing so broken-layout AI scraping fallbacks never persist fabricated detail URLs.
- **Verification:** Unit tests passing in `tests/scraper/retention.test.ts`, `tests/unit/anti-hallucination-url.test.ts`, `tests/db/migrations.test.ts`, and `tests/unit/docs-consistency.test.ts`.

#### Completed Workstream 3: Hybrid DeepSeek Engine & Sentinel "Paste Link" Extraction

- **Status:** **COMPLETED** (Provider-agnostic OpenAI-compatible client `textAiClient.ts` with `public_tender` / `firm_private` privacy tagging, DeepSeek-first routing in `ocrService.ts` / `documentExtractor.ts` / `tenderAnalysis.ts`, `local_ocr` DeepSeek cleanup, SSRF-guarded `POST /api/tenders/extract-url` + `singleOpportunityExtractor.ts`, "Paste URL" tab in `AddTenderModal.tsx`, and `POST /api/ai/text-config` + Text AI Engine card in `DataTab.tsx`).
- **Architecture Decision:** Pair **DeepSeek-V3 (`deepseek-chat`)** as the text and structured-extraction engine with **Gemini Vision** (or an optional OpenAI-compatible Vision endpoint) plus **local Tesseract OCR** for scanned documents and clippings:
  1. **DeepSeek Text Engine (`src/server/services/textAiClient.ts`, `src/server/services/ocrService.ts`, `src/server/services/documentExtractor.ts`, `src/server/scrapers/tenderAnalysis.ts`):** Routes digital text (`chars >= 200` from `pdfjs-dist` or `mammoth`) and manual **"Analyze with AI"** requests to DeepSeek (`response_format: { type: 'json_object' }`, `temperature: 0.1`) to extract `BidBrief`, `closingDateISO`, `referenceNo`, `issuingOrg`, and a 4–6 bullet Executive Summary (`summaryScope`), falling back to Gemini text models when unconfigured.
  2. **`local_ocr` $\rightarrow$ DeepSeek Cleanup (`src/server/services/documentExtractor.ts`):** Passes raw `tesseract.js` output (`src/server/services/localOcrService.ts`) through DeepSeek when a DeepSeek key is configured, producing a complete `BidBrief` without Vision quota while preserving `canAutoExpire: false` (`DL-7`/`AI-3`).
  3. **Vision Reserved for Visual Documents (`chars < 200`):** Gemini Vision handles scanned NITs and clippings only, falling back to `local_ocr` + DeepSeek when unconfigured or rate-limited.
  4. **Provider-Agnostic Client & Privacy Class:** `callTextAiCompletion` (`src/server/services/textAiClient.ts`) declares `privacyClass: 'public_tender' | 'firm_private'` on every call so firm data (WS5) can be routed to a different provider later without code changes.
  5. **Sentinel "Paste Link" Single Opportunity Extraction:** Added a **"Paste URL"** tab in `AddTenderModal.tsx` backed by `POST /api/tenders/extract-url` and `extractSingleOpportunityFromUrl` (`src/server/scrapers/singleOpportunityExtractor.ts`, using `urlSafety.ts` for SSRF protection $\rightarrow$ `fetchHtmlSmart` $\rightarrow$ DeepSeek JSON extraction) so off-portal RFPs discovered on WhatsApp, email, or unindexed sites can be ingested into the Inbox with one click.
  6. **Budget Cap & Operator UI (`src/server/db/repositories/systemRepo.ts`, `src/server/routes/system.routes.ts`, `src/client/components/sources/DataTab.tsx`):** DeepSeek calls count against the daily text budget in `src/server/services/ingestBudget.ts`. Stores `deepseek_api_key`, `deepseek_base_url` (default `https://api.deepseek.com/v1`), and `deepseek_model` (default `deepseek-chat`) in `app_settings`, surfacing **Text AI Engine** and **Vision OCR Engine** status cards in **Sources & Keywords $\rightarrow$ Data**.
- **Verification:** Unit tests passing in `tests/unit/deepseek-engine.test.ts` (mocked OpenAI-compatible payload/cooldowns, SSRF guard on private/loopback IPs, 404 rejection, and structured URL extraction) plus full `npm run verify`.

#### Completed Workstream 4: BrightSpyre (`resume.brightspyre.com`) Firm-Level Tender & Consultancy Connector

- **Status:** **COMPLETED** (`brightspyreAdapter.ts` with `isFirmLevelBrightspyreNotice` filter, `portalList.ts` registration `BSPYRE`, `?category=604` + `?category=287` crawl in `crawlerEngine.ts`, ToR `uploadtor/*.pdf` detail enrichment).
- **Portal Context & Live Probe Findings (`2026-11-23`):**
  - **Direct HTTP Access Verified (`tier: 'http'`):** `fetchHtmlWithTolerantAgent` (`src/server/scrapers/htmlFetcher.ts`) retrieves full server-rendered HTML (`200 OK`, `~194 KB` listing pages, `~48 KB` detail pages) without Cloudflare blocking or Playwright.
  - **High-Value NGO / Donor Coverage:** Procurement and consultancy notices from NGOs, INGOs, and donor programmes (FCDO/Palladium, UNESCO/PJN, Relief International, BCI, Adam Smith International, SIF, CBM, PVDP, HOPE'87, NIDA-Pakistan) that rarely appear on PPRA boards.
  - **Schema.org RDFa Markup:** `[typeof="JobPosting"]` cards expose title & link (`a.title-job`), organization (`[property="hiringOrganization"] [property="name"]`), `datePosted` / `validThrough` (`YYYY-MM-DD`), `occupationalCategory`, `employmentType`, `description`, and location tags (`ul li.tags-default a`). Detail pages (`/jobs/<id>`) carry the full ToR / RFP text and ToR PDFs under `https://www.brightspyre.com/uploadtor/<id>_job_<filename>.pdf`.
- **Planned Implementation Steps (Firms Only — operator decision 2026-11-23):**
  1. **Crawl Targets:** Register canonical portal `brightspyre` (`name: 'BrightSpyre Tenders & Consultancies'`, `baseUrl: 'https://resume.brightspyre.com'`, `tendersUrl: 'https://resume.brightspyre.com/jobs?category=604'`, `category: 'Aggregator'`, `fileCode: 'BSPYRE'`, `tier: 'http'`, `accessMode: 'public'`) with a dedicated adapter in `src/server/scrapers/adapters/` that fetches `?category=604` (Tender) and `?category=287` (Consultancy).
  2. **Firm-Level Filter:** Ingest all `Tender` notices. Ingest `Consultancy` notices only when the title or description signals a firm-level procurement (`RFP`, `RFQ`, `EOI`, `Expression of Interest`, `Tender`, `Terms of Reference`, `consulting firm`, `firm`, `organization`, `invites bids`, `Invitation to Bid`). Exclude individual consultant positions (e.g. STTA associate / specialist roles, `Individual Consultant` only, CV-based applications) and all `Full Time` / `Part Time` / `Contractual` / `Internship` employment posts. Notices addressed to _"firm / individual consultant"_ are kept.
  3. **Detail Enrichment & ToR PDF Discovery:** Extract the detail-page ToR text into `extracted_text` / `BidBrief` and queue `uploadtor/*.pdf` links as primary dossier attachments.
- **Acceptance Criteria:** Offline fixture tests proving the 11 Tender cards are ingested, firm-level EOIs (e.g. BRDS workshop EOI, HOPE'87 evaluation ITB) are kept, and individual STTA roles plus HR jobs are rejected; ToR PDF links are queued as attachments.

#### Completed Workstream 5: RFP Lifecycle, Multi-Company / JV Firm Vault & Proposal Studio (Phases 5a–5d)

- **Status:** **COMPLETED** (`5a`–`5d` + **Upgrade 2.3** bulk card extraction & post-award Vault learning loop verified; see [`15-rfp-lifecycle-design.md`](./15-rfp-lifecycle-design.md)).
- **Summary:**
  - **Memory & Performance:** Single-process Node.js with up to 2 GB RAM headroom for fast in-memory dot-product vector ranking, multi-page PDF processing, and Word/Excel compilation (<15ms retrieval, sub-second UI responsiveness, no ChromaDB daemons).
  - **Firm Vault (Hybrid Knowledge Model):** Layer 1 reference documents (1–5 past proposals, multi-file upload) + Layer 2A typed, operator-verified Knowledge Cards (`project_credential`, `personnel_cv`, `statutory_proof`, `methodology_block`, `boilerplate_block`, including one-click **Extract Cards** via `firm_private` Text AI + deterministic fallback) + Layer 2B 1,500-char overlapping text chunks for narrative/methodology RAG; Fact-Lock rule with `[ACTION REQUIRED: …]` callouts instead of invented facts.
  - **Sentinel Compliance Gap Engine:** Zero-shot compliance auditor checking RFP text against firm credentials, saving to `tenders.gap_report` and rendering interactive risk cards in `Detail.tsx`.
  - **Multi-Company & JV:** Company registry with per-company letterheads and logos; per-bid Lead Bidder + JV partners with attributed pooling and per-member statutory checks.
  - **RFP Prescribed Forms Inventory:** Forms in the RFP / EOI / PQ detected and used as-is (fidelity `exact` / `rebuilt` / `manual`), with house templates only as fallback.
  - **Outputs:** 4 Word packs (Go/No-Go & Compliance, Pre-Bid Queries, Technical Proposal, Submission & Declarations), an A4-formatted Excel Financial Framework (heads and guidance; figures entered by the operator), and an outline-first Custom Document Builder. English only; no embedded signatures or stamps.
  - **Versioning, Word Hand-Off & Post-Award Loop:** Immutable generated versions, a safe `-WORKING.docx` working copy that the app never overwrites, stale flags on corrigenda or card changes, frozen SHA-256 submitted snapshots, and one-click **Promote to Vault** from `Won`/`Submitted` bids.
  - **Operations:** Firm content never logged (`SEC-4`); dedicated daily text budget (`ingest_ai_text_calls_per_day`).

#### Completed Upgrade Wave 2 (Upgrades 2.1–2.5, December 1, 2026)

- **2.1 — BPPRA Blazor Hardening & Multi-Endpoint `:9446` API (`bppraScraper.ts`, `bppraAdapter.ts`):** Added NIT/RFP/PQN report routing, nested JSON unwrapping, eligibility + BOQ enrichment, and Blazor tab stability tests.
- **2.2 — World Bank Pakistan Connector (`worldbankAdapter.ts`, `portalList.ts`):** Added the 22nd canonical portal querying `search.worldbank.org/api/v2/procnotices` for Pakistan firm procurement notices (`format=json`).
- **2.3 — Bulk Vault Extraction & Post-Award Learning Loop (`vaultCardExtractor.ts`):** Multi-file Vault uploads, `POST /api/vault/documents/:id/extract-cards`, **Proposal Studio** enabled on `Won` bids, and `POST /api/proposals/drafts/:draftId/promote-to-vault`.
- **2.4 — Native SMTP Daily Digest Channel (`smtpDigest.ts`, `scheduler.ts`, `system.routes.ts`, `AlertsExportPanel.tsx`):** Zero-dependency TLS/STARTTLS email digest delivery alongside webhooks, `SEC-4` password masking, `SEC-5` hostname SSRF protection, and `POST /api/system/digest/test`.
- **2.5 — Documentation Housekeeping (`docs/14`, `docs/15`, `docs/12`, `README.md`):** Synchronized lifecycle design status headers, completed workstreams, v8–v10 tables, and `README.md` navigation links.

#### Completed Upgrade Wave 3 (`3.1`–`3.5` + Native Anthropic Claude, December 1, 2026)

- **3.1 — Full Vault & Proposal Backup Bundles (`src/server/domain/zipArchive.ts`, `src/server/db/repositories/systemRepo.ts`, `src/server/routes/system.routes.ts`, `src/client/components/sources/StorageLogsPanel.tsx`):** Daily and manual `*_bundle.zip` archives bundling SQLite, `data/firm-vault/`, `data/proposals/`, and SHA-256 `manifest.json` with 15-day pruning and `GET /api/backups/:filename/download`.
- **3.2 — Section-Level AI Redrafting & Snippets (`src/server/services/proposalGenerator.ts`, `src/server/routes/proposals.routes.ts`, `src/client/components/inbox/ProposalStudioSection.tsx`):** `POST /api/proposals/:tenderId/redraft-section` and standalone `.docx` snippet downloads without altering `-WORKING.docx`.
- **3.3 — Asian Development Bank (`adb`) Connector (`src/server/scrapers/adapters/adbAdapter.ts`, `src/server/domain/portalList.ts`, `src/server/domain/detailDiscovery.ts`):** Registered `adb` as the 23rd canonical portal (`tier: 'playwright'`, `accessMode: 'cloudflare'`, Pakistan firm-only filtering).
- **3.4 — Calendar `.ics` Export & Pipeline Analytics (`src/server/services/calendarExport.ts`, `src/client/components/inbox/DetailHeader.tsx`, `src/client/components/PipelineScreen.tsx`):** RFC 5545 `.ics` deadline export (`GET /api/export/ics`) with 48h/24h reminders and Pipeline Analytics (Active Bids, Win Rate, Closing ≤7d, Top Track).
- **3.5 — Failed Document Queue Inspector & Retry (`src/server/db/repositories/ingestJobsRepo.ts`, `src/server/routes/system.routes.ts`, `src/client/components/sources/StorageLogsPanel.tsx`):** `GET /api/system/ingest-jobs/failed`, `/retry`, `DELETE`, and **Failed Document Downloads** UI panel.
- **Native Anthropic Claude Gateway (`src/server/services/textAiClient.ts`, `src/client/components/sources/AiSettingsPanel.tsx`):** Added `/v1/messages` protocol dispatch (`x-api-key`, `anthropic-version: 2023-06-01`), `ANTHROPIC_API_KEY` env fallback, and **Provider Preset** selector.

#### Completed Upgrade Waves 4 & 5 (`4.1`–`5.3`, December 2, 2026, merged into `main`)

One commit per item, each with its tests and docs; the specification each was built against is kept in §2b below.

- **4.1 — One-Click Backup Restore (`src/server/domain/zipArchive.ts`, `systemRepo.ts`, `system.routes.ts`, `StorageLogsPanel.tsx`):** `POST /api/backups/:filename/restore` and `POST /api/backups/restore-upload` (10 MB cap). The bundle is fully verified first (manifest SHA-256 and sizes, CRC-32, no Zip-Slip paths, exactly one SQLite database), a `_pre_restore` safety DB and bundle are written, the Vault and Proposals folders are swapped atomically and the live database is replaced through the SQLite backup API, with rollback on failure. The UI asks the operator to type `RESTORE` and then to reload.
- **4.2 — Bid Value Analytics (`src/shared/currency.ts`, `PipelineScreen.tsx`, `AlertsExportPanel.tsx`):** PKR / Rs. / crore / lakh / million / billion / USD parsing (ranges, percentages and mixed currencies rejected), the `usd_to_pkr_rate` setting (`GET`/`POST /api/system/fx-rate`, default 278), and Active / Submitted / Won value totals with valued-bid coverage on the Pipeline.
- **4.3 — Desktop Toast Alerts (`systemRepo.ts`, `scan.routes.ts`, `scripts/tray-app.ps1`, `AlertsExportPanel.tsx`):** `toast_alerts_enabled` / `toast_min_match_score` (`GET`/`POST /api/system/toast-alerts`), an `alerts` summary on `/api/scan/status` and `scan_progress` events, and tray balloons deduplicated per tender ID.
- **4.4 — Vault Card Merge (`firmVaultRepo.ts`, `firmVault.routes.ts`, `VaultTab.tsx`):** duplicate detection (same title, Dice ≥ 0.80, or same CV name within one company and card type) and a transactional **Merge into Primary**.
- **5.1 — Auto-Filled RFP Forms (`rfpFormsDetector.ts`, `proposal/proposalFormTables.ts`, `proposal/proposalDocx.ts`):** `TECH-1` / `TECH-2` / `TECH-5` / `TECH-6` tables in Pack 3 and statutory tables for `FIN-1` and declaration forms in Pack 4, filled only from verified, unexpired bid-team cards, with highlighted `[ACTION REQUIRED: <field>]` gaps. Decision: `FIN-1` belongs to the Excel financial framework, so its statutory table is rendered in Pack 4; `TECH-5` and `TECH-6` share one CV table.
- **5.2 — Agency History (`tendersRepo.ts`, `tenders.routes.ts`, `inbox/AgencyHistoryCard.tsx`):** `GET /api/tenders/:id/agency-history` and a collapsible Overview card. Decision: the card starts collapsed and loads on first expand, so moving through the Inbox costs no extra request.
- **5.3 — Claude Vision OCR (`textAiClient.ts`, `ocrService.ts`, `documentExtractor.ts`, `AiSettingsPanel.tsx`):** `callAnthropicVisionExtraction` (image / PDF document blocks) used only when Gemini is unconfigured or every Gemini model is cooling down, within the daily Vision budget and the shared Text AI cooldown; results are recorded as `claude_vision`, and failures still fall back to `local_ocr`.
- **Follow-ups:** the stand-alone tender detail and notifying other tabs after a restore are tracked as F2 in §0.

---

## 2b. Upgrade Waves 4 & 5 — Original Specification (Implemented 2026-12-02, see above)

Every item in **Wave 4** and **Wave 5** must satisfy the [`13-north-star-quality-standard.md`](./13-north-star-quality-standard.md) engineering standard before merge:

- **Architectural Boundaries (`GOV-3`, `GOV-4`):** Strict unidirectional imports (`shared -> domain -> db -> services -> scrapers -> runtime -> routes`) and `0` circular dependencies across `src/`.
- **Security & Privacy (`SEC-4`, `SEC-5`):** Zero secrets or `firm_private` payloads in logs; strict `path.resolve` containment on all file operations; zero-dependency runtime `v.*` schema validation and `AppHttpError` envelopes on all routes.
- **Verification & Documentation (`QA-1`–`QA-4`):** Strict TypeScript (`0` errors across root/client/server), dedicated unit + API + UI regression tests with negative/error-path coverage, synchronized docs per `AGENTS.md` §4, and a clean `npm run verify` build.

---

### Upgrade Wave 4 — Operational Polish, Restore & Financial Visibility

#### 4.1 — One-Click Backup Restore (`*_bundle.zip`)

- **Objective:** Enable safe, checksum-verified restoration of `tender_tracker.db`, `data/firm-vault/`, and `data/proposals/` directly from a daily or manual `*_bundle.zip` archive in **Settings → Storage & Logs** without manual file extraction.
- **Implementation Steps:**
  1. **PKZIP Reader & Integrity Verifier (`src/server/domain/zipArchive.ts`):** Implement `readZipArchive(zipPath)` (parsing EOCD + Central Directory + `zlib.inflateRawSync` with CRC-32 verification and Zip-Slip path-traversal rejection so no entry resolves outside target roots) and `verifyBackupBundle(zipPath)` validating `manifest.json` SHA-256 digests against every extracted entry.
  2. **Pre-Restore Snapshot & Atomic Swap (`src/server/db/repositories/systemRepo.ts`, `src/server/db/connection.ts`):** Before restoring, auto-create a `pre_restore` safety `.db` + `_bundle.zip` in `data/backups/`. Close/checkpoint WAL cleanly or restore via SQLite `backup` / staged temp directory + atomic directory swap, rolling back automatically on any verification or I/O error.
  3. **API Endpoint (`src/server/routes/system.routes.ts`):** Add `POST /api/backups/:filename/restore` (validated `.zip` filename inside `BACKUPS_DIR`, returning `400` on invalid/corrupted bundle or `404` if missing) plus optional `POST /api/backups/restore-upload` (`base64Data` bounded size guard).
  4. **Operator UI (`src/client/components/sources/StorageLogsPanel.tsx`):** Add a **Restore** action on `.zip` backup rows protected by an explicit typed confirmation `Dialog` (`RESTORE`) and post-restore reload banner.
- **Acceptance Criteria:** Unit test proves valid bundle restore + SHA-256 tamper rejection + Zip-Slip (`../../etc/passwd`) rejection; API test verifies `400`/`404` guards and `200` full DB + Vault + Proposal state restoration after mutation; UI test confirms typed `RESTORE` guard and API invocation.

#### 4.2 — Pipeline Currency Normalization & Bid Value Analytics

- **Objective:** Normalize heterogeneous Pakistani tender `estimated_value` strings into approximate PKR totals so **Pipeline Analytics** displays financial exposure across stages alongside win rate.
- **Implementation Steps:**
  1. **Pure Currency & Magnitude Parser (`src/shared/` + `src/client/utils/format.ts`):** Implement `parseEstimatedValueToPkr(rawValue: string | null | undefined, usdToPkrRate?: number): number | null` supporting `PKR`, `Rs.`, `Million`/`M`, `Billion`/`B`, `Crore`, `Lac`/`Lakh`, and `USD`/`$` (with conservative explicit `approx.` indicator when FX conversion applies), rejecting unparseable/range-ambiguous strings cleanly as `null`.
  2. **Configurable FX Rate Setting (`src/server/db/repositories/systemRepo.ts`, `src/server/routes/system.routes.ts`):** Store optional `usd_to_pkr_rate` (default `278`) in `app_settings` and expose it in `/api/storage` so operators can keep USD multilateral bids (`undp`, `worldbank`, `adb`) aligned.
  3. **Pipeline Analytics Cards (`src/client/components/PipelineScreen.tsx`):** Surface **Active Pipeline Value (PKR)**, **Submitted Value**, **Won Value**, and parsed-coverage count (`X of Y bids valued`) in the **Pipeline Analytics** strip.
- **Acceptance Criteria:** Unit test covers PKR/Rs./Crore/Lac/Million/USD edge cases and malformed inputs (`null`); UI test in `tests/ui/pipeline-screen.test.tsx` verifies aggregated PKR totals across `Under Review`, `Preparing Bid`, `Submitted`, and `Won` tenders.

#### 4.3 — Windows Desktop Toast Alerts & Threshold Controls

- **Objective:** Deliver native Windows desktop toast notifications from the system tray host when background scans discover high-match opportunities, corrigenda, or imminent 24h deadlines.
- **Implementation Steps:**
  1. **Alert Settings & SSE Signal (`src/server/db/repositories/systemRepo.ts`, `src/server/routes/system.routes.ts`, `src/server/routes/scan.routes.ts`):** Persist `toast_alerts_enabled` and `toast_min_match_score` (default `80`) in `app_settings`; emit scan completion summary fields (`highMatchNewCount`, `urgent24hCount`) in the existing `scan_progress` SSE payload and `GET /api/scan/status`.
  2. **PowerShell Tray Toast Dispatcher (`scripts/tray-app.ps1`):** Poll/subscribe cleanly inside the existing tray timer to display native `NotifyIcon.ShowBalloonTip` / Windows toast notifications when `highMatchNewCount > 0` or `unacknowledgedCorrigendaCount` increases, deduplicated per tender ID.
  3. **Settings UI (`src/client/components/sources/AlertsExportPanel.tsx`):** Add **Desktop Tray Notifications** toggle and minimum match-score threshold input (`50–100`).
- **Acceptance Criteria:** API & settings validation tests (`400` on out-of-range score), SSE payload contract test, and UI settings persistence test in `tests/ui/sources-screen.test.tsx`.

#### 4.4 — Firm Vault Card Merge & Duplicate Review UI

- **Objective:** Prevent fragmented duplicate `project_credential` and `personnel_cv` cards across multi-document Vault uploads by surfacing merge candidates with one-click consolidation.
- **Implementation Steps:**
  1. **Duplicate Detection & Transactional Merge (`src/server/db/repositories/firmVaultRepo.ts`):** Add `findDuplicateKnowledgeCardGroups(companyId?)` (matching normalized titles, Dice similarity >= `0.80`, or matching `personnel_cv` full name within the same company) and `mergeKnowledgeCards(primaryId, duplicateId)` (merges non-empty `fields`, preserves highest `valid_until`, keeps `verified = 0` unless primary was already verified, and deletes `duplicateId` inside `db.transaction`).
  2. **API Endpoints (`src/server/routes/firmVault.routes.ts`):** Add `GET /api/vault/cards/duplicates` and `POST /api/vault/cards/merge` (`primaryId`, `duplicateId`, validated via `v.*` and company-boundary checked).
  3. **Vault Review Banner (`src/client/components/sources/VaultTab.tsx`):** Render a **Potential Duplicate Cards** banner when pairs exist with side-by-side comparison and a **Merge into Primary** button.
- **Acceptance Criteria:** Unit/DB test proves transactional field merging + cross-company merge rejection (`400`); UI test in `tests/ui/vault-and-proposal-studio.test.tsx` verifies rendering duplicate pairs and issuing `POST /api/vault/cards/merge`.

---

### Upgrade Wave 5 — Deeper Proposal Automation & Donor Coverage

#### 5.1 — Auto-Filled RFP Prescribed Forms (`.docx`)

- **Objective:** Transform `rfp_forms` from a checklist into pre-filled `.docx` form tables populated strictly from verified **Firm Vault** cards (`SEC-4` / Fact-Lock compliant).
- **Implementation Steps:**
  1. **Structured Form Mapper (`src/server/services/rfpFormsDetector.ts`, `src/server/services/proposalGenerator.ts`):** Map standard form codes (`TECH-1` Firm Profile/Lead+JV, `TECH-2` Similar Experience from `project_credential`, `TECH-5`/`TECH-6` Team & CVs from `personnel_cv`, `FIN-1`/Declarations from `statutory_proof`) into `docx` tables.
  2. **Strict Fact-Lock Enforcement:** Never pull from `verified = 0` cards; any missing required field renders an explicit highlighted `[ACTION REQUIRED: <field>]` cell so operators spot gaps in Microsoft Word immediately.
  3. **Proposal Pack Integration:** Include pre-filled tables for `status = 'include'` forms in Pack 3 (`pack3_technical`) and Pack 4 (`pack4_declarations`) while never overwriting existing `-WORKING.docx` files.
- **Acceptance Criteria:** Unit test in `tests/unit/proposal-studio.test.ts` proves verified `project_credential`/`personnel_cv` rows populate `.docx` tables, unverified cards are excluded (`[ACTION REQUIRED: ...]`), and `-WORKING.docx` remains untouched.

#### 5.2 — Agency Bid History & Intelligence Panel

- **Objective:** Surface historical context for each procuring agency directly inside `Detail.tsx` so bid decisions factor in recurring agency behavior and past outcomes.
- **Implementation Steps:**
  1. **Repository Aggregation (`src/server/db/repositories/tendersRepo.ts`):** Add `getAgencyHistorySummary(organization, excludeTenderId)` returning past tender counts, corrigendum rate, average lead time, and own pipeline outcomes (`Won`, `Submitted`, `Under Review`, `Passed`) normalized by agency name.
  2. **API Endpoint (`src/server/routes/tenders.routes.ts`):** Add `GET /api/tenders/:id/agency-history` (`404` when tender not found).
  3. **Detail UI (`src/client/components/inbox/Detail.tsx`):** Render a compact, collapsible **Agency History** card in the Overview sub-tab showing historical outcomes, corrigendum frequency, and clickable links to prior tenders from the same organization.
- **Acceptance Criteria:** API test in `tests/api/routes.test.ts` (`200` aggregation + `404` missing tender) and UI test verifying agency stats and empty-state rendering.

#### 5.3 — Anthropic Claude Vision OCR Support for Scanned PDFs

- **Objective:** Allow native **Anthropic Claude** (`/v1/messages` image/document blocks) to serve as an optional Vision OCR backend for scanned NITs and newspaper clippings when Gemini Vision is unconfigured or in cooldown.
- **Implementation Steps:**
  1. **Anthropic Multimodal Transport (`src/server/services/textAiClient.ts`):** Add `callAnthropicVisionExtraction(params: { base64Data, mimeType, systemPrompt, userPrompt })` supporting `image/png`, `image/jpeg`, `image/webp`, and `application/pdf` document blocks over `/v1/messages` (`x-api-key`, `anthropic-version: 2023-06-01`), honoring `textAiCooldownUntil` and `SEC-4` no-key-logging rules.
  2. **Vision Failover Integration (`src/server/services/ocrService.ts`, `src/server/services/documentExtractor.ts`):** In `extractTenderFromImage` / scanned-PDF handling, when Gemini Vision is unconfigured or cooling down (`429`/`503`) and `detectTextAiProtocol` is `'anthropic'` within daily Vision budget (`tryConsumeDailyVision()`), route to `callAnthropicVisionExtraction` before falling back to offline `local_ocr`.
  3. **Status UI (`src/client/components/sources/AiSettingsPanel.tsx`):** Display an indicator in the **Vision OCR Engine** card when Anthropic Claude Vision fallback is active.
- **Acceptance Criteria:** Unit test with mocked `/v1/messages` verifies multimodal `image`/`document` payload formatting, JSON `BidBrief` extraction, daily budget enforcement, and graceful fallback to `local_ocr` on HTTP `429`/`500`.

---

## 3. Completed Master Plan: 7-Statutory Backbone, Two-Phase Scan Priority & Cross-Portal Dedup

This master plan establishes the complete **7-portal statutory procurement backbone** across all provinces and administrative territories of Pakistan, enforces **Statutory-First scan priority**, and hardens cross-portal deduplication so individual agency websites merge cleanly into statutory tenders with zero duplication.

#### Workstream A: Punjab PPRA (`punjab_eproc`) Hardening

- **Objective:** Fix silent Page 2+ pagination timeouts, handle Addendum and auction rows, infer Punjab locations, and disambiguate generic titles.
- **Tasks:**
  1. `src/server/scrapers/htmlFetcher.ts`: Implement `legacyTlsHosts` memory cache so once a host (e.g. `eproc.punjab.gov.pk`) triggers legacy TLS fallback, subsequent `GET` and `POST` requests immediately use `legacySslTolerantAgent` with proper `Origin` and `Referer` headers. Fixes silent 25–35s IIS 7.5 timeout on `POST` with ~112KB `__VIEWSTATE` (drops Page 1+2 scan from 38s failed down to ~3.4s `200 OK`).
  2. `src/server/scrapers/portalParsers.ts`: Update Section 3e RadGrid parser:
     - Flag both `Corrigendum` and `Addendum` in `isCorrigendum`.
     - Skip `Sales/Auction/Disposal` rows (asset disposal, not procurement).
     - Extract Punjab city/district from Department text (`location: "<City>, Punjab"`, fallback `"Punjab, Pakistan"`).
     - Disambiguate generic `"Tender Notice"` / `"Notice Inviting Tender"` names as `"Tender Notice — <Department>"`.
- **Status:** `COMPLETED (2026-11-22)` — Implemented `legacyTlsHosts` + `POST` `Origin`/`Referer` headers in `src/server/scrapers/htmlFetcher.ts` and RadGrid hardening (`extractPunjabLocation`, `Addendum` flagging, `Sales/Auction/Disposal` filtering, generic title disambiguation) in `src/server/scrapers/portalParsers.ts`; verified with `npm run verify`.

#### Workstream B: Khyber Pakhtunkhwa (`kppra`) Official JSON API Integration

- **Objective:** Restore KP provincial coverage using the live public REST API powering `https://kp.gov.pk/tenders`, replacing the walled legacy domain.
- **Tasks:**
  1. Create new KP API scraper submodule (`kpApi.ts` under `src/server/scrapers/`): Scrape `https://mgn1.kp.gov.pk/api/tenders?domain=&page=<n>&search=` (`quickMaxPages: 8`, `deepMaxPages: 15`), paginating through active listings (88 tenders currently active across KPPRA and KP Portal).
  2. Map structured JSON fields: `uuid` $\rightarrow$ direct detail URL (`https://kp.gov.pk/tender/detail/<uuid>`), `tender_number` $\rightarrow$ `referenceNo`, `department_name` $\rightarrow$ `organization`, `tender_type`, ISO advertisement & closing dates.
  3. PDF & Corrigendum handling: Collect `media.file_path`, `bidding_document.file_path`, and `corrigenda[].corrigendum_document` (verified `200 OK` across `kppra.gov.pk` and `mgn1.kp.gov.pk` storage). When `corrigenda[]` has an extended closing date, auto-extend deadline and flag `isCorrigendum = true`.
  4. Skip `"Auction"` / `"Auction of Toll Tax"` rows; extract KP district location (`"<District>, Khyber Pakhtunkhwa"`).
  5. `src/server/domain/portalList.ts` & `crawlerEngine.ts`: Update `kppra` entry from `offline_broken` to `tier: 'http'`, `accessMode: 'public'`, `tendersUrl: 'https://kp.gov.pk/tenders'`, and dispatch to `scrapeKpPortal`.
- **Status:** `COMPLETED (2026-11-22)` — Implemented `src/server/scrapers/kpApi.ts`, wired `kppra` in `portalList.ts` / `crawlerEngine.ts` / `schema.ts`, restored `kppra` in `./data/tender_tracker.db`, added `tests/scraper/kp-api.test.ts`, and verified with `npm run verify`.

#### Workstream C: Gilgit-Baltistan PPRA (`gilgit`) Hardening

- **Objective:** Restore Gilgit-Baltistan statutory coverage by pointing `gilgit` to the live `gbppra.gov.pk/viewall` board.
- **Tasks:**
  1. `src/server/domain/portalList.ts`: Update `gilgit` from `offline_broken` (`gilgitbaltistan.gov.pk`) to `baseUrl: 'https://gbppra.gov.pk'`, `tendersUrl: 'https://gbppra.gov.pk/viewall'`, `category: 'Regulatory'`, `fileCode: 'GBPPRA'`, `accessMode: 'public'`, with query pagination (`quickMaxPages: 4`, `deepMaxPages: 12`).
  2. `src/server/scrapers/portalParsers.ts`: Harden Section 3c `.job-post-item` parser:
     - Filter non-biddable cards by checking `.badge-wrap .badge`: skip `Final Evaluation Report`, `Technical Evaluation`, `Financial Evaluation Result`, `Result`, `Cancelled`, `Postponed`, `Auction`, `Work Order / Supply Order`.
     - Flag `Corrigendum` and `Addendum` badges in `isCorrigendum`.
     - Directly parse publish date from `.text-success` and closing date from `.text-danger`.
     - Extract GB district location (`Gilgit`, `Skardu`, `Chilas`, `Nagar`, `Hunza`, `Ghizer`, `Shigar`, `Kharmang`, `Ghanche`, `Astore`) $\rightarrow$ `"<District>, Gilgit-Baltistan"`.
- **Status:** `COMPLETED (2026-11-22)` — Updated `gilgit` in `portalList.ts` / `dossierStore.ts` / `schema.ts`, hardened Section 3c `.job-post-item` parsing + `extractGbLocation` in `portalParsers.ts`, restored `gilgit` in `./data/tender_tracker.db`, added `tests/fixtures/portals/gilgit/page.html`, and verified with `npm run verify`.

#### Workstream D: Azad Jammu & Kashmir PPRA (`ajk_ppra`) Connector

- **Objective:** Add AJK PPRA as the 7th statutory board, completing nationwide statutory coverage.
- **Tasks:**
  1. `src/server/domain/portalList.ts`: Register canonical portal `ajk_ppra` (`name: 'AJK PPRA (ajkppra.gov.pk)'`, `baseUrl: 'https://www.ajkppra.gov.pk'`, `tendersUrl: 'https://www.ajkppra.gov.pk/advertisements.php'`, `category: 'Regulatory'`, `fileCode: 'AJKPPRA'`, `tier: 'http'`, `accessMode: 'public'`).
  2. `src/server/scrapers/portalParsers.ts`: Add Section 3g parser for `table.table` active procurement rows:
     - Read Column 0 (`Procurement` + ID, skipping `Sales/Auction/Disposal`), Column 1 (`Procurement Title`), Column 2 (`Publishing Date` `DD-MM-YYYY`), Column 3 (`Closing Date` `DD-MM-YYYY`), Column 4 (`Department`), Column 5 (`Procuring Agency`).
     - In Column 6 (`Download`), extract main `/uploadfiles/tenderdocuments/...pdf` and all inline red `Corrigendum` PDF links (`isCorrigendum: true`).
     - Infer AJK district location (`Muzaffarabad`, `Mirpur`, `Bagh`, `Neelum`, `Rawalakot`, `Sudhanoti`, `Bhimber`, `Kotli`, `Hattian`, `Haveli`) $\rightarrow$ `"<District>, Azad Kashmir"`.
  3. `src/server/services/dossierManager.ts`: Ensure document requests supply portal `Referer` header so Apache ModSecurity serves direct PDF bytes (`200 OK`) instead of HTTP 406 rejections.
- **Status:** `COMPLETED (2026-11-22)` — Registered `ajk_ppra` in `portalList.ts` & `dossierStore.ts`, added Section 3g parser + `extractAjkLocation` in `portalParsers.ts`, added `Referer` headers to `fetchFileBuffer` in `dossierManager.ts`, seeded `ajk_ppra` in `./data/tender_tracker.db` (`14` active portals / 7 statutory boards), added `tests/fixtures/portals/ajk_ppra/page.html` & `tests/scraper/ajk-ppra.test.ts`, and verified with `npm run verify`.

#### Workstream E: Two-Phase Scan Execution & Anti-Duplication Protection

- **Objective:** Ensure Federal and Provincial Statutory Portals take strict priority, and individual agency websites never produce duplicate tender records.
- **Tasks:**
  1. `src/server/scrapers/crawlerEngine.ts`: Implement **Two-Phase Scan Execution**:
     - **Phase 1 (Statutory Backbone):** Run all 7 Federal & Provincial Regulatory portals (`epms_ppra`, `punjab_eproc`, `sppra`, `bppra`, `kppra`, `gilgit`, `ajk_ppra`) first so canonical statutory cards are indexed with definitive dates and references.
     - **Phase 2 (Individual Agencies):** Run remaining active non-statutory portals (`psdf`, `pseb`, `fde`, `mofept`, `peef`).
  2. `src/server/db/repositories/tendersRepo.ts` (`findDedupCandidates`) & `src/server/services/deduplicator.ts`:
     - Fix undated-vs-dated cross-portal deduplication: allow candidates where one notice has a closing date and the other does not yet have an HTML closing date, comparing on high lexical similarity (`Dice >= 0.90` with `orgSim >= 0.50`, or `Dice >= 0.94` when `!titlesAreDistinguishable`).
     - When an individual website scrapes a tender already present from a statutory portal, `applyRescanToExistingTender` records the agency listing under `secondary_sources` ("Also listed on"), queues any new document or corrigendum links, and creates 0 duplicate cards.
  3. Merge existing historical cross-portal duplicate pairs in SQLite (e.g. `psdf` vs `punjab_eproc` `Provision of HR Outsourcing Services` and `Advance Technology Program`).
- **Status:** `COMPLETED (2026-11-22)` — Implemented Two-Phase Scan Execution in `crawlerEngine.ts`, undated-vs-dated cross-portal dedup (`findDedupCandidates`, `findCanonicalMatch`, `ingestPipeline.ts`), merged 4 unbookmarked `New Opportunity` PSDF duplicates onto statutory `punjab_eproc` records in `./data/tender_tracker.db`, added unit/integration tests in `deduplicator.test.ts` and `crawler.test.ts`, and verified with `npm run verify`.

#### Workstream F: Domain Track Organization Watchlist

- **Objective:** Automate discovery of high-value education, PPP, and TVET tenders across all statutory boards.
- **Tasks:**
  1. Configure `track-priority-orgs` ("Priority Education & Skills Organizations") in live SQLite with targets: `PEF`, `Punjab Education Foundation`, `PEIMA`, `Sindh Education Foundation`, `SEF`, `PSDF`, `NAVTTC`, `TEVTA`, `STEVTA`, `KPTEVTA`, `BTEVTA`, `KPITB`, `Elementary & Secondary Education`, `School Education Department`, `BEF`, `NCHD`, `FDE`, `MOFEPT`, `Ignite`, `PSEB`, `HEC`.
  2. Apply the strict negative exclusions (supply, civil construction, solar, gas, uniforms, vehicles, food/catering).
- **Status:** `COMPLETED (2026-11-22)` — Configured `track-priority-orgs` in `./data/tender_tracker.db` with all 21 watch targets and strict exclusions, generated its MiniLM track embedding (`backfillModelEmbeddings`), ran `reScoreTendersAgainstTracks()` (`44` $\rightarrow$ `46` `ready`, `0` demoted, `10` watchlist matches), added unit coverage in `tests/unit/trackMatcher.test.ts`, and verified with `npm run verify`.

#### Workstream G: Governance, Test Coverage & System Synchronization

- **Tasks:**
  1. Add hermetic offline parser contract tests: `tests/scraper/kp-api.test.ts`, `tests/scraper/ajk-ppra.test.ts`, and updated `portal-contracts.test.ts`.
  2. Add cross-portal deduplication tests for dated-vs-undated pairs in `tests/unit/deduplicator.test.ts`.
  3. Synchronize documentation (`docs/02`, `docs/03`, `docs/04`, `docs/05`, `docs/08`, `docs/12`, `docs/14`, `README.md`).
  4. Run `npm run verify` to achieve 0 TypeScript errors, passing test suites, and clean builds.
- **Status:** `COMPLETED (2026-11-22)` — Added offline contract and dedup suites (`tests/scraper/kp-api.test.ts`, `tests/scraper/ajk-ppra.test.ts`, `tests/scraper/portal-contracts.test.ts`, `tests/unit/deduplicator.test.ts`), finished 19-portal audit across `docs/` and `scripts/`, and passed full `npm run verify`.

---

## 4. Recently Completed Register Items (2026-11-11 – 2026-11-22)

- **Portal Lifecycle Consistency, Dialog Error UX & Schema Migration `v7` (`2026-11-22`):**
  - Added migration `v7` (`sync_tender_portal_names_and_retire_epads_tenders`, `LATEST_SCHEMA_VERSION = 7` in `src/server/db/schema.ts`), propagated portal renames to `tenders.portal_name`, exposed `is_builtin` on `GET /api/portals`, cancelled pending portal `document_ingest_jobs` on portal delete, and added optional `removeUnreviewedTenders` cleanup on `DELETE /api/portals/:portalId`.
  - Hardened `App.tsx`, `PortalsTab.tsx`, and `InboxScreen.tsx` with scheme-less URL normalization (`normalizeUrlInput`), inline error banners that keep Add/Edit dialogs open on failure, conditional `Reset to default URL` visibility (`is_builtin !== false`), optional unreviewed-tender removal on portal delete, and live Inbox portal pill synchronization (`tests/ui/sources-screen.test.tsx`).

- **Pluggable `PortalAdapter` Registry, Unidirectional Layers & Architectural Milestones #1–#5 (`2026-11-22`):**
  - **Milestone #1 (Resolved)**: Unified portal-specific crawl dispatch, transport/pagination cookie settings, deterministic HTML extractors, and API/HTML detail enrichment behind `src/server/scrapers/adapters/` (`registry.ts`, `types.ts`, `guards.ts`, `genericAdapter.ts`, plus dedicated adapters for all specialized portals/agencies), covered by `tests/scraper/portal-adapters.test.ts`.
  - **Milestone #2 (Resolved)**: Eliminated all cross-layer server imports by introducing `src/server/domain/` (9 pure modules with downward shims), `src/server/services/sppraClient.ts`, and `src/server/runtime/` (`ingestWorker.ts`, `scheduler.ts`), enforced continuously by `GOV-4` in `tests/unit/system-governance.test.ts`.
  - **Milestone #3 (Resolved — API Schema Validation & Uniform Error Envelopes)**: Added zero-dependency schema validation (`v.*`, `validateBody`, `validateQuery`, `getValidatedBody`, `getValidatedQuery` in `src/server/routes/validation.ts`) and standardized HTTP error envelopes (`AppHttpError`, `ApiErrorCode`, `ApiErrorEnvelope`, `sendError`, `errorHandler` in `src/server/routes/httpErrors.ts`, re-exported via `routeUtils.ts`), covered by `tests/unit/route-validation.test.ts`.
  - **Milestone #4 (Resolved — Versioned SQLite Migrations via `PRAGMA user_version`)**: Implemented sequential transactional `runMigrations` (`src/server/db/migrations.ts`) executing `SCHEMA_MIGRATIONS` v1–v6 (`LATEST_SCHEMA_VERSION = 6` in `src/server/db/schema.ts`) with atomic per-migration rollback, forward-version guard, steady-state fast path, non-destructive upgrades for legacy `user_version = 0` DBs/backups, and always-run idempotent track/portal syncs, covered by `tests/db/migrations.test.ts`.
  - **Milestone #5 (Resolved — `ScanStateStore`, Typed Ports & `RuntimeContext` DI)**: Replaced mutable global scan state and `*Deps` hooks with encapsulated `ScanStateStore` (`src/server/scrapers/scanState.ts`), typed `CrawlerPorts` (`src/server/scrapers/crawlerDeps.ts`), `PlaywrightManager` (`src/server/scrapers/playwrightEngine.ts`), `NetworkMonitor` (`src/server/services/networkMonitor.ts`), `SchedulerController` (`src/server/runtime/scheduler.ts`), and `RuntimeContext` (`src/server/runtime/context.ts`), covered by `tests/unit/runtime-context.test.ts`.

- **Full-Repository Codebase Audit & 5-Phase Refactoring (`2026-11-22`):**
  - **Phase 1–2**: Hardened scraper/service error handling and concurrency races, and pruned dead/legacy code across client and server.
  - **Phase 3A–3B**: Extracted `src/shared/documentUtils.ts`, `src/server/domain/fileUtils.ts`, `src/server/scrapers/scraperUtils.ts`, `src/client/utils/format.ts`, and `src/client/utils/apiClient.ts`; consolidated modals/popovers/status chips onto shared primitives in `src/client/ui/index.tsx`; hardened `%PORT%`/`$env:PORT`, Edge-first resolution, and cleanup scoping in `start-tender-tracker.bat`, `scripts/launch.cmd`, and `scripts/tray-app.ps1`.
  - **Phase 4**: Broke all 14 circular imports in `src/` cleanly across shared/repository/service/scraper boundaries, typed all Express route handlers (`Request`, `Response`), and added the `GOV-3` zero-circular-import invariant test in `tests/unit/system-governance.test.ts`.
  - **Phase 5**: Decomposed `SourcesScreen.tsx` into `src/client/components/sources/` (`shared.tsx`, `KeywordsTab.tsx`, `PortalsTab.tsx`, `DataTab.tsx`), extracted `detailHelpers.ts` + `DossierSection.tsx` from `Detail.tsx`, extracted `src/server/scrapers/parserHelpers.ts` from `portalParsers.ts`, and extracted `src/server/db/repositories/tenderLifecycleRepo.ts` from `tendersRepo.ts` with full barrel/re-export compatibility and green `npm run verify`.

- **PSDF Title Sanitization & Passive Network Threshold Tuning (`2026-11-21`):**
  - Added `stripLiteralHtmlTags` in `src/server/scrapers/portalParsers.ts` (and `sanitizeScrapedItems`) to strip/reject HTML-encoded `<img>` icon tags from PSDF titles, removed the malformed historical row `tender-psdf-40a989667fde1421` from `./data/tender_tracker.db`, and tuned `PASSIVE_SLOW_HTML_MS` (`22s`) / `PASSIVE_WINDOW_MS` (`2m`) in `src/server/services/networkMonitor.ts` to avoid false slow-network pauses after healthy multi-page scans.

- **Live Sidebar Queue Telemetry & Per-Tender Processing Status (`2026-11-20`):**
  - Extended `DocumentQueueCounts` / `DocumentQueueStatus` (`src/server/db/repositories/ingestJobsRepo.ts`, `src/shared/types.ts`) with distinct tender/listing/active-processing counts (`readyTenders`, `awaitingScopeTenders`, `processing`, `processingTenders`, `activeTenderIds`), added `reconcileStaleTenderDocFetchStatuses()` startup/drain self-healing, and hydrated per-tender job counters (`doc_jobs_pending`, `doc_jobs_processing`, `doc_jobs_done`, `doc_jobs_failed`) in `src/server/db/repositories/tendersRepo.ts`.
  - Connected immediate `claimDueJobs` worker heartbeats and on-demand `getInFlightDocFetchTenderIds()` updates (`ingestWorker.ts`, `tenderAnalysis.ts`, `crawlerEngine.ts`, `scan.routes.ts`) over SSE (`doc_queue_progress` vs `documents_updated`) without extra `/api/tenders` refetch noise on discarded `awaiting_scope` items.
  - Updated `src/client/components/AppShell.tsx`, `TenderRow.tsx`, `Detail.tsx`, `InboxScreen.tsx`, `PipelineScreen.tsx`, and `App.tsx` with the live sidebar breakdown card (files, tenders, active processing, and scope queue) and unified `getTenderDocProcessingState` badges across Inbox & Pipeline rows, cards, detail headers, Saved Documents banners, and Summary empty states.

- **Scanned PDF Rasterization Stability, Gemini Quota Cooldown, Lease Recovery & Tray Self-Healing (`2026-11-20`):**
  - Fixed native `@napi-rs/canvas` + `pdfjs-dist` crash and `CanvasFillRule` error during scanned-PDF fallback in `src/server/services/localOcrService.ts` by binding native `Path2D`/`ImageData`/`DOMMatrix`/`Image` globals on `globalThis`, disabling `OffscreenCanvas`, wrapping 9-arg `ctx.drawImage(CanvasElement, ...)` via PNG-backed `Image`, and isolating per-page renders cleanly.
  - Added per-model `429 RESOURCE_EXHAUSTED` (30m) and `503`/`504` (60s) cooldowns in `src/server/services/ocrService.ts` (`resetModelCooldownsForTests`) and passed `allowAiCrossCheck: false` in `src/server/runtime/ingestWorker.ts` so background document extraction runs purely locally on digital PDFs without burning API quota on transient fallbacks.
  - Added `releaseExpiredLeases()` to `initStartupScheduler()` (`src/server/runtime/scheduler.ts`), bounded automatic crash recovery (up to 3 restarts per 10 minutes) in `scripts/tray-app.ps1`, and stabilized V8 coverage worker concurrency (`maxWorkers: 2` in `vitest.config.ts`).

- **Streamlined Automatic Document Fetching & Queue Prioritization (`2026-11-19`):**
  - Fixed background queue starvation in `src/server/db/repositories/ingestJobsRepo.ts` (`claimDueJobs` now prioritizes bookmarked/tracked `ready` tenders first, then open `ready` Inbox tenders by soonest `closing_date`, ahead of hidden `awaiting_scope` listings; `enqueueDocumentJobs` inspects both `label` and `url` so `/BiddingDocuments/` URLs receive `JOB_PRIORITY.primary`).
  - Added startup queue hygiene (`pruneAlreadyCachedPendingJobs`, `markDocumentJobsDoneForUrls`, `getDocumentQueueCounts`), `DETAIL_DISCOVER_LABEL` / `isDetailPageDiscoveryUrl` auto-discovery for dedicated `epms_ppra` and `fde` detail pages, and `hasTenderExtractedText` (`src/server/db/repositories/tendersRepo.ts`).
  - Eliminated upfront scan stalling on dated direct-PDF rows and duplicate re-scan job enqueueing in `src/server/scrapers/ingestPipeline.ts` (`needsUpfront = !item.closingDate && candidates.length > 0`, filtering already-cached `cached_dossiers` URLs on re-scan).
  - Streamlined `fetchDocumentsForTender` (`src/server/scrapers/tenderAnalysis.ts`) with in-flight deduplication, `!forceRefresh` cache short-circuiting, stored `attachment_urls` downloading ahead of HTML detail checks, `isHtmlContent` rejection, and `document_ingest_jobs`/`doc_fetch_status` reconciliation.
  - Upgraded `src/server/runtime/ingestWorker.ts` (`processDocumentQueue` per-tender-safe concurrency `3` + `drainDocumentQueue` fast Inbox drain) and `src/server/runtime/scheduler.ts` (`crawlerDeps.onScanFinished` post-scan kickoff + 4s startup drain), streaming live `doc_queue_progress` and `documents_updated` SSE events via `src/server/routes/scan.routes.ts`.
  - Updated `src/client/App.tsx`, `src/client/components/AppShell.tsx`, and `src/client/components/inbox/Detail.tsx` (`hasAutoFetchableDocuments`) to auto-fetch on tender open, preserve unsaved notes on same-tender SSE refreshes, render live sidebar queue progress, and reload tenders/KPIs/corrigenda on `documents_updated`.

- **Unified Canonical Dossier Naming & Corrigendum Superscript Date Parsing (`2026-11-19`):**
  - Unified portal downloads (`dossierManager.ts`), on-demand fetches (`tenderAnalysis.ts`), and manual uploads onto `saveTenderDocument` (`src/server/services/dossierStore.ts`) using clean hash-free filenames (`{PORTAL}_{Ref_or_Title}_{DocType}-{N}{-vK}.{ext}`) capped at 100 chars on clean word boundaries.
  - Enhanced `inferDocType` (URL path clues such as `/BiddingDocuments/`, `/BOQManual/`, `/Tenders/` + `Content-Disposition`) and added heading-based `inferDocTypeFromText` + `renameDossierToCanonical` so downloaded PDFs upgrade automatically to accurate `Corrigendum`, `Bidding-Document`, `BOQ`, `RFP`, etc. names on disk and in the UI.
  - Added startup idempotent filename migration (`migrateDossierFilenames`), local PDF/DOCX text reclassification (`reclassifyExistingDossiersFromText`), and `recheckEarlierDeadlineReviewTenders` (`src/server/runtime/scheduler.ts`, `src/server/db/repositories/tendersRepo.ts`), plus superscript-spaced ordinal (`Nov 20 th, 2026`) and leading submission-time (`03:00 PM, on ...`) parsing (`src/server/domain/dateParser.ts`, `src/server/services/documentExtractor.ts`).

- **Sidebar Accessibility Hardening, Node 22 Runtime & Repository Hygiene (`2026-11-19`):**
  - Updated `src/client/components/AppShell.tsx` (`bb87903`) per `modern-web-guidance` (`accessibility`, `motion`, `color`) with centralized polite/assertive live regions outside interactive controls, ≥24px Recheck target size, `aria-describedby` scan-button descriptions, shape-distinct network icons, `forced-colors` borders, and `motion-safe` animation gating (`tests/ui/app-shell.test.tsx`).
  - Aligned runtime to Node.js `v22.23.5` (removing legacy `OpenJS.NodeJS.20`), updated `.gitignore` (`data/app-profile/`, `data/**/*.tmp`) and `.env.example`, removed stale untracked artifacts (`coverage/`, `data-sample/`, `docs/archive/claude-outputs/`, `docs/archive/mocks/`), and synchronized governance/architecture/API/operations/testing docs.
- **Network Health Monitor, Heavy/Light Task Gating & Anti-Corruption Safeguards (`2026-11-19`):**
  - Created `src/server/services/networkMonitor.ts` (`online` / `degraded` / `offline` classification via cached multi-endpoint HTTP probes and passive multi-host slow/timeout tracking) with `GET /api/system/network` and `POST /api/system/network/check` in `src/server/routes/system.routes.ts`.
  - Eliminated slow-network data corruption via `90s` TLS agent socket ceilings (`baseScraper.ts`), strict HTTP stream completion & `Content-Length` truncation checks (`htmlFetcher.ts`, `dossierManager.ts`), and atomic `.tmp` rename writes in `dossierManager.ts`.
  - Held heavy tasks (`deep` multi-page scans, upfront PDF fetches, `document_ingest_jobs` queue processing, `awaiting_scope` retention purges) during `degraded`/`offline` states while allowing lightweight `quick`/single-portal HTML scans serially (`effectiveHttpConcurrency = 1`) and refunding transient-error job retries via `deferJob` in `ingestWorker.ts`.
  - Surfaced live sidebar network status (`Healthy` / `Slow` / `Offline`), `pausedReason` banner, **Deep** button hold, manual Recheck trigger (`src/client/App.tsx`, `src/client/components/AppShell.tsx`), and Windows System Tray status / **Recheck Network** (`scripts/tray-app.ps1`).

- **Standalone Desktop Window & Windows System Tray (Option 2, `2026-11-19`):**
  - Added `public/manifest.webmanifest` (`display: "standalone"`) and manifest/theme-color tags in `index.html`.
  - Added token-guarded `POST /api/system/shutdown` in `src/server/routes/system.routes.ts` (`TENDER_SHUTDOWN_TOKEN` + constant-time `X-Shutdown-Token`) and `closeAllConnections` shutdown handling in `server.ts`.
  - Added `scripts/tray-app.ps1` and `scripts/launch-desktop.vbs` featuring single-instance mutex protection, hidden production server orchestration, **Microsoft Edge first / Google Chrome second** isolated `--app` window (`data/app-profile`), tray scan/log/restart/quit controls, `SessionEnding` handling, and deduplicated `<=48h` closing notifications.
  - Updated `scripts/launch.cmd`, `start-tender-tracker.bat`, `scripts/create-desktop-shortcut.ps1`, `scripts/install-startup-task.ps1`, `Launch Tender Tracker.lnk`, and `package.json` (`npm run desktop`), preserving `--console` fallback and full `QA-4`/`OPS-6`/`OPS-8` compliance.

- **`awaiting_scope` Lifecycle Hardening & Live DB Maintenance (`2026-11-16`):**
  - Filtered non-downloadable `.html`/`.aspx`/`.php`/`.jsp` links in `orderDocumentCandidates` (`src/server/scrapers/ingestPipeline.ts`) and `collectRowDocumentUrls` (`src/server/db/repositories/ingestJobsRepo.ts`) via `isDownloadableCandidateUrl` (preserving `/pdf?file=` and `?wpdmdl=` endpoints).
  - Updated `reScoreTendersAgainstTracks` (`src/server/db/repositories/tracksRepo.ts`) to include `extracted_text` via `applyDocumentScopeToTracks` and updated `saveDomainTrack` to keep `minilm` track embeddings intact when `name` and `positive_keywords` are unchanged.
  - Added `finalizeAwaitingScopeAfterJobFailure` in `src/server/runtime/ingestWorker.ts` to advance or finalize `awaiting_scope` tenders when a remaining job permanently fails, and added `graceDays` override support to `runRetentionCycle` (`src/server/services/retention.ts`).
  - Executed live maintenance on `./data/tender_tracker.db`: cleared 74 `.html` queue jobs (re-queuing 14 downloadable PDFs), cleaned 253 stale `awaiting_scope` rows, 11 expired Inbox rows, and 3 aged-out Passed rows, and backfilled `all-MiniLM-L6-v2` embeddings to `179/179` (`100%`) tenders.

- **Plans E & F Non-Breaking Rollout (`2026-11-13`):**
  - **Plan E (#6 — Separate Dev Watch vs. Production Runtime):** Added `esbuild` compiled server bundle (`npm run build:server` -> `dist-server/server.mjs`), updated `npm start` to execute pure Node with `--production`, fixed `PROJECT_ROOT` / `projectRoot` discovery across `src/server/db/connection.ts` and `server.ts`, added `TESSDATA_DIR` (`data/tessdata/`), and updated `scripts/launch.cmd` + `start-tender-tracker.bat` to auto-build if missing and run `npm start` instead of `npm run dev`.
  - **Plan F (#9 — Offline Local OCR Fallback):** Added `src/server/services/localOcrService.ts` (`tesseract.js` + `@napi-rs/canvas` PDF page rasterization capped at 3 pages, serialized OCR worker mutex, clean shutdown termination) and integrated it into Stage 2 of `src/server/services/documentExtractor.ts` as `extractionMethod: 'local_ocr'` whenever Gemini Vision is unconfigured, over budget, or returns `null`. Extracted text feeds SQLite FTS5 and deterministic extractors while keeping `canAutoExpire: false` (`DL-7`/`AI-3`).

- **Plans A–D Non-Breaking Feature Rollout (`2026-11-13`)**:
  - **Plan A (Structured "Go / No-Go" Bid Brief):** Extended Gemini extraction in `src/server/services/ocrService.ts`, `src/server/services/documentExtractor.ts`, `src/server/services/documentApply.ts`, and `src/server/scrapers/tenderAnalysis.ts` with optional `BidBrief` JSON (`bidSecurityAmount`, `tenderFee`, `requiredRegistrations`, `requiredExperience`, `deliverablesSummary`, `bidMethod`) persisted in `tenders.bid_brief` via `src/server/db/repositories/tendersRepo.ts` and rendered as a collapsible card in `src/client/components/inbox/Detail.tsx`.
  - **Plan B (Proactive 48h Closing Alerts & Daily Digest):** Added `getAlertsDigest` & `getDigestSettings`/`updateDigestSettings` in `src/server/db/repositories/systemRepo.ts`, REST endpoints `GET /api/system/digest` + `POST /api/system/digest/settings` in `src/server/routes/system.routes.ts`, opt-in once-per-PKT-day webhook dispatch (`maybeDispatchDailyDigest`) in `src/server/runtime/scheduler.ts`, and an Inbox `"Closing <=48h"` quick-filter toggle in `src/client/components/InboxScreen.tsx`.
  - **Plan C (Two-Speed Pagination + DB Early-Stop):** Added `quickMaxPages` / `deepMaxPages` on paginated portals in `src/server/domain/portalList.ts`, `depth` support on `POST /api/scan/start` (`src/server/routes/scan.routes.ts`) and `startCrawlerScan`/`scrapePortal` (`src/server/scrapers/crawlerEngine.ts`), SQLite early-stop on `page >= 2` when all items match known unchanged notices via `getKnownTenderMapForPortal`, and 24h deep-scan selection in `src/server/runtime/scheduler.ts`.
  - **Plan D (Bounded Concurrency Parallel Workers & Typed Error Taxonomy):** Extracted `scanSinglePortal` + `runWithConcurrency` in `src/server/scrapers/crawlerEngine.ts` (HTTP concurrency `3`, Playwright concurrency `1`), added `activePortals` / `scanDepth` tracking on `ScanStatus`, and classified failures via `classifyScraperError` into `portal_health.last_error_code` (`TIMEOUT`, `TLS_ERROR`, `CLOUDFLARE_HITL`, `LOGIN_REQUIRED`, `HTTP_4XX_5XX`, `PARSE_EMPTY`, `NETWORK_UNREACHABLE`).

- **EPADS v2.0 Open Federal Integration (`2026-11-13`) _(Superseded in v1.9.0 by Item 1 `epms_ppra` after `epads.gov.pk` re-enabled WAF blocking)_**:
  - Updated `epads` in `portalList.ts` from login-gated `epms.ppra.gov.pk` to open `https://epads.gov.pk/` (`tier: 'http'`, `accessMode: 'public'`, `pagination: { kind: 'query', param: 'page', maxPages: 3 }`).
  - Added deterministic EPADS row extractor in `portalParsers.ts` (extracting untruncated tooltip titles, procuring agency, `P`-prefixed ref no, `Published On:` / `Closing On:` PKT timestamps + `"Xh Ym Left"` countdowns, and corrigendum flags).
  - Updated `parseDateString` (`dateParser.ts`) to strip leading weekdays and convert 12h `AM/PM` times explicitly to `+05:00` PKT.
- **SQLite FTS5 Full-Text & Document Search (`2026-11-13`)**:
  - Added `tenders.extracted_text` and external-content FTS5 virtual table `tenders_fts` (`content='tenders'`, `tokenize='unicode61 remove_diacritics 2'`) with synchronized insert/update/delete triggers in `src/server/db/schema.ts`.
  - Document text extracted via `pdfjs-dist`, `mammoth`, or OCR in `documentExtractor.ts` is saved via `documentApply.ts` -> `appendTenderExtractedText` (`tendersRepo.ts`) and searchable through `buildFts5PrefixQuery` with punctuation/syntax escaping and semantic fallback.
- **Split TypeScript Configs & Dev Auto-Reload (`2026-11-13`)**:
  - Split `tsconfig.json` into `tsconfig.base.json`, `tsconfig.client.json` (DOM/React), and `tsconfig.server.json` (Node-only) with `noUnusedLocals` and `noUnusedParameters` enabled across all projects, plus `tsx watch` dev script (`--ignore data/**`).

- **Item 10 (Full Multi-Page PDF Extraction & Tabular Pre-Anchor Deadlines `DL-7`, `DL-8`, `DOC-1`)**: Completed 2026-11-12.
  - Removed the 5-page PDF truncation limit in `documentExtractor.ts` so all document pages are processed without skipping.
  - Added pre-anchor deadline extraction for tabular notices (e.g. `<Date> by or before <Time>`) and space-tolerant date candidate matching.
  - Added pre-bid meeting notice rejection in `isNonBidEvaluationOrPlanTitle` (`portalParsers.ts`) so informational meetings are not ingested as bid opportunities.
  - Reprocessed local database, auto-expiring past PSDF tenders and removing non-bid meetings (0 expired unflagged inbox rows).
  - Proven by `tests/unit/document-extractor.test.ts`, `tests/scraper/crawler.test.ts`, and full 600-test suite.

- **Item 2 (Calibrate MiniLM Semantic Similarity Thresholds `P1-6`, `DED-7`, `MATCH-5`)**: Completed 2026-11-12.
  - Evaluated on 50 labeled tender↔track pairs (`tests/fixtures/calibration/trackMatchPairs.ts`) across 6 procurement domains and negative cross-domain samples. Achieved **$\text{F1} = 95.83\%$**, **$\text{Precision} = 100.0\%$**, **$\text{Recall} = 92.0\%$**, with **0 False Positives**.
  - Evaluated on 30 labeled duplicate/distinct pairs (`tests/fixtures/calibration/duplicatePairs.ts`). Identified and patched a multi-lot false-merge loophole in `titlesAreDistinguishable` (`deduplicator.ts`). Achieved **False-Merge Rate $= 0.00\%$** (0 false merges) and **$\text{Precision} = 100.0\%$**.
  - Proven by automated test suite in `tests/unit/semantic-calibration.test.ts`.

- **Item 3 (Local PDF vs. Gemini Vision Agreement Benchmark `P1-5`, `DOC-10`)**: Completed 2026-11-12.
  - Benchmarked 20 real cached PDFs from `data/dossiers/`. Measured 70% digital text layer extraction locally (zero API calls) and 30% scanned notice routing to Gemini Vision fallback.
  - Measured local extraction speed: **96.9 ms** average latency per document (exceeds $<500\text{ ms}$ requirement).
  - Proven by automated benchmark suite in `tests/unit/pdf-benchmark.test.ts`.

- **Item 4 (Offline Portal Contract Fixtures `P3-4`, `SCR-8`)**: Completed 2026-11-12.
  - Captured and verified static $\le 50\text{ KB}$ HTML fixtures for all 13 reachable portals under `tests/fixtures/portals/`.
  - Hermetic parser contract test suite `tests/scraper/portal-contracts.test.ts` passes 100% (27/27 tests in <900ms).

- **Item 5 (Multi-Page Full-Scan End-to-End Verification `D4`, `SCR-4`, `OPS-1`)**: Proven live in production database. `last_full_scan_at` stamped (`2026-11-11T09:19:17.565Z`), `pages_scanned` verified across all active portals, and all 20 Pipeline tenders (`Under Review`, `Passed`) preserved with 100% integrity. Direct unit test coverage in `tests/scraper/crawler.test.ts:1710` and `tests/scraper/scheduler.test.ts`. Status updated from Unproven to Proven in `docs/13-north-star-quality-standard.md`.

- **Item 6 (Source Health Reporting `HLT-3`, `HLT-5`)**: Proven in `tests/scraper/crawler.test.ts`. `last_success_at` is updated at the conclusion of every non-error scan.

- **Item 7 (Direct Tests for Re-scan & Governance `ID-1`, `DL-3`, `DL-4`, `GOV-6`)**: Proven by dedicated test suites: `tests/scraper/rescan-pipeline.test.ts`, `tests/scraper/healer-rules.test.ts`, `tests/unit/referenceNo.test.ts`, and `tests/unit/trackMatcher.test.ts`.

- **Item 8 (Automated Documentation Check `QA-4`)**: Proven by `tests/unit/docs-consistency.test.ts` verifying all file paths, canonical portal count (22), and table schemas.

- **Item 9 (Measure Line Coverage `QA-2`)**: Measured baseline at 84.62% lines (82.84% statements, 81.67% functions, 73.59% branches) with per-submodule coverage exceeding 90% in repositories, deduplication, date parsing, and scrapers. Enforced via thresholds in `vitest.config.ts`.

---

## 5. Completed Design Specifications (from `docs/13` §7)

All four design specifications are completed and documented:

- **Crawler Submodule Layout**: Decomposed into `htmlFetcher.ts`, `crawlerDeps.ts`, `portalParsers.ts`, `tenderAnalysis.ts`, `ingestPipeline.ts` (`docs/02`).
- **Portal Configuration Schema (`PortalDefinition` / `PaginationConfig`)**: Canonical two-speed pagination and portal metadata schema documented in `docs/05`.
- **`ingestion_status` Transitions**: Mermaid state diagram and retention invariants documented in `docs/06`.
- **Non-Goals & System Boundaries**: Explicit architectural constraints documented in `docs/01`.
