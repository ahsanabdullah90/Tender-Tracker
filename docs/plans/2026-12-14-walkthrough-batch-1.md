# Walkthrough Batch 1: Landscape Form Dialogs, Alert Screenshots, Deadline Time Bug & EPADS/KPPRA Fixes (2026-12-14, plan)

**Status:** Planned from owner's app walkthrough (2026-12-14). Build on branch `fix/walkthrough-batch-1` off `main` once approved.

---

## Item 1 — Landscape `Dialog` & Firm Vault Add / Edit Company Form

- **Target files:**
  - `src/client/ui/overlays.tsx`
  - `src/client/components/sources/vault/CompanyFormDialog.tsx`
  - Multi-field form dialogs: `src/client/components/inbox/AddTenderModal.tsx`, `src/client/components/sources/KeywordsTab.tsx`, `src/client/components/sources/portals/EditPortalDialog.tsx`, `src/client/components/sources/portals/AddPortalDialog.tsx`, `src/client/components/sources/StorageLogsPanel.tsx`
- **Root cause:** `Dialog` in `src/client/ui/overlays.tsx` hardcodes `max-w-md` (448 px) with no `size` prop, forcing the 12-field `CompanyFormDialog` into a cramped portrait column where multi-line labels misalign adjacent inputs and raw `<input type="file">` controls look unstyled.
- **Planned changes:**
  1. Add `size?: 'md' | 'lg' | 'xl'` to `Dialog` (`md` = `max-w-md` default for confirmations, `lg` = `max-w-2xl`, `xl` = `max-w-4xl`).
  2. Restructure `CompanyFormDialog.tsx` with `size="xl"` into grouped landscape sections:
     - **Company identity:** Legal name \*, Short name \*, Registered address (spanning 2+ columns).
     - **Tax & statutory registrations:** NTN, Sales tax registrations (GST, PST, SRB, KPRA), SECP No, PEC / PSEB Registrations, Annual turnover (PKR), with short consistent labels + format placeholders/hints so every row aligns cleanly.
     - **Authorized signatory:** Authorized signatory name + Signatory designation paired side-by-side.
     - **Brand assets:** Styled upload dropzone buttons (replacing raw browser `<input type="file">`) with selected filename preview and a clear action for Logo and Letterhead template.
  3. Upgrade other cramped multi-field `Dialog` callers (`AddTenderModal.tsx`, `KeywordsTab.tsx` group editor, `EditPortalDialog.tsx`, `AddPortalDialog.tsx` → `size="lg"`; `StorageLogsPanel.tsx` scan log viewer → `size="xl"`). Keep all confirmation dialogs at `md`.

---

## Item 2 — Alerts: Stop Saving Blocked / WAF Portal Screenshots

- **Target files:**
  - `src/server/runtime/alertScreenshots.ts`
  - `src/server/scrapers/playwrightEngine.ts`
  - `src/server/scrapers/hitlSessionStore.ts`
- **Root cause:** `photograph()` in `alertScreenshots.ts` ignores `page.goto()` HTTP status (`403`/`429`/`503`), never checks the loaded page for Cloudflare/FortiWeb/Access Denied block screens, uses bare `HeadlessChrome` context without realistic headers, and does not load any sealed HITL `storageState` (`readSealedBrowserState`). As a result, blocked pages are saved as PNGs instead of falling back cleanly to `"No picture"` + **Open on portal**.
- **Planned changes:**
  1. Extract a shared `inspectPageBlockStatus(page)` helper from `inspectHitlPageBlock` in `playwrightEngine.ts` (checking HTTP status `>= 400`, Cloudflare `Just a moment...` / `Attention Required! | Cloudflare` / `cf-browser-verification` / `challenges.cloudflare.com`, FortiWeb `Web Page Blocked!`, and generic `Access Denied` / CAPTCHA screens).
  2. Before photographing, skip cleanly if the portal is already marked `WAF_BLOCKED` or `hitl_required` with no sealed session.
  3. Create the Playwright `BrowserContext` with desktop Chrome `userAgent`, `locale: 'en-US'`, `Accept-Language` + portal `Referer` headers, and load the portal's sealed HITL `storageState` (`readSealedBrowserState`) when available.
  4. If `response.status() >= 400` or `inspectPageBlockStatus(page) !== 'ok'`, discard the capture and return `'skipped'` so the Alerts UI renders `"No picture"` + **Open on portal**.

---

## Item 3 — Same-Day Closing-Time Bug & EPADS "Open on portal" UX

### 3A — High-Priority Bug: Preserve Explicit Listing Time Over Date-Only Document Default (`11:00 AM` → `02:00 PM`)
- **Live verified example:** `EPADS-K-26120804158` (*Establishment of Smart Class room at KMU Main Campus and its constituent Institutes*) closes on the live KP EPADS API at **22 Dec 2026, 11:00 AM PKT** (`2026-12-22T11:00:00`), but the app displays **22 Dec 2026, 02:00 PM PKT** (`deadline_source: "primary_doc"`).
- **Target files:**
  - `src/server/domain/dateParser.ts`
  - `src/server/services/documentFieldExtractor.ts`
  - `src/server/services/documentExtractor.ts`
  - `src/server/services/documentApply.ts`
- **Root cause:** `resolveCanonicalDeadline` assumes listing dates never carry a real time and unconditionally lets any same-day document override them — even when the portal API provided an exact time (`11:00 AM`) and the document only had a date (defaulted synthetically to `14:00` / `02:00 PM`).
- **Planned changes:**
  1. Add `parseDateWithPrecision(raw)` returning `{ iso: string; hasExplicitTime: boolean } | null` (preserving `parseDateString(raw)` for compatibility) and `isDefaultPktDeadlineTime(iso)` (checks PKT `14:00:00`).
  2. Add optional `hasExplicitTime?: boolean` to `DeadlineSignal` and `known` in `resolveCanonicalDeadline`.
  3. On the same PKT calendar day, only let a document override a listing's time when the **document carries an explicit time** (or when the listing itself only had the default `14:00` time). A date-only document (`hasExplicitTime: false`) must preserve an explicit listing time.
  4. Propagate `closingDateHasExplicitTime` from `combineDateAndTime` / document extraction into `applyDocumentResultToTender` → `resolveCanonicalDeadline`.

### 3B — EPADS "Open on portal" UX (`kppra` & `sppra`)
- **Live verified examples:**
  1. `EPADS-K-26120804158` (Dec 2026) → title search on EPADS surfaced `EPADS-K-25120435301` (`Dec 24, 2025` → `Jan 15, 2026`).
  2. `EPADS-K-26120804234` (Dec 2026) → title search on EPADS surfaced `EPADS-K-26030594606` (`Mar 4, 2026` → `Mar 26, 2026`).
- **Target files:**
  - `src/server/scrapers/sppraApi.ts`
  - `src/client/components/inbox/DetailHeader.tsx` (and shared open-on-portal helper)
- **Root cause:** `sppraApi.ts` builds `${env.portalOrigin}/#/?tender=...&pdid=...`, which drops the operator on `#/home` instead of `#/tenders/Epadtenders`. EPADS ignores URL query parameters, sorts KP EPADS oldest-first, and keeps old tenders marked `In-Progress`.
- **Planned changes:**
  1. Rewrite EPADS `directUrl` client-side in `src/client/utils/portalLinks.ts` (`resolvePortalLaunchUrl`) to `${env.portalOrigin}/#/tenders/Epadtenders` (keeping stored `directUrl` / `computeTenderId` immutable so existing tenders get zero ID churn and work immediately).
  2. When clicking **Open on portal** (or pressing `O`) on an EPADS tender (`sppra`, `kppra`) with a `reference_no`, automatically copy `reference_no` to the clipboard and show a toast (`Copied EPADS-K-… — paste into Tender No. on EPADS`) so pasting into `#tenderno` isolates the single matching tender immediately.
  3. Make the reference number pill in `DetailHeader.tsx` click-to-copy for every tender.

---

## Item 4 — KPPRA Dual-Feed & Re-Numbered EPADS Deduplication

- **Live verified examples:**
  - Dual-feed duplicate: `EPADS-K-26110782663` (`KP_EPADS`, 15 Dec 2026 11:00 AM) and `33591` (`kp.gov.pk`, 15 Dec 2026 02:00 PM) — both *"Supply and Installation of IT Equipment in Women University, Swabi"*.
  - Re-numbered EPADS pair: `EPADS-K-26120804286` and `EPADS-K-26120804289` (*Solarization of WS&Sanitation Schemes at UC Ganjano Kalay... District Hangu*, both closing 24 Dec 2026, 12:00 PM PKT).
- **Target files:**
  - `src/server/scrapers/adapters/kppraAdapter.ts`
  - `src/server/services/deduplicator.ts`
- **Planned changes:**
  1. In `kppraAdapter.ts`, before merging `[...epads.items, ...legacyItems]`, filter out `kp.gov.pk` (`legacyItems`) records matching an `epads.items` record on the same closing PKT day + high title similarity (`>= 0.85` bigram Dice, no differing Lot) — preferring the richer `KP_EPADS` record.
  2. In `deduplicator.ts`, extend same-portal EPADS duplicate detection (`DED-8`): when two `sppra`/`kppra` listings share the exact same organization + exact same closing timestamp (within 1 minute) + very high normalized title similarity (`>= 0.92`) with no differing Lot/Package, fold as a re-published duplicate.

---

## Verification & Docs Sync

- **Tests to add/update:**
  - `tests/ui/vault-tab*` (`CompanyFormDialog` landscape layout, grouped sections, file picker preview/clear, `Dialog` `size` classes)
  - `tests/unit/alert-screenshots*` (HTTP `>= 400` and Cloudflare/FortiWeb HTML discarded as `'skipped'`, sealed HITL `storageState` & headers passed)
  - `tests/unit/crawler-date*` (same-day explicit listing time `11:00 AM` preserved over date-only document `14:00` default; explicit document time still overrides default `14:00` listing time)
  - `tests/scraper/kp-api*` & `tests/unit/sppra-api*` (`#/tenders/Epadtenders` URL with `pdid` preserved, KPPRA dual-feed dedup, same-portal EPADS exact-timestamp/title dedup)
- **Docs sync (`AGENTS.md §4`):** update `STATUS.md`, `docs/05-portals-and-scraping.md`, `docs/10-operator-guide.md`, `docs/12-decisions-and-changelog.md`, `docs/13-north-star-quality-standard.md` (if `DL`/`DED` wording needs clarifying), and `docs/14-active-backlog.md`.
- **Gate:** run `npm run verify` once at the end.
