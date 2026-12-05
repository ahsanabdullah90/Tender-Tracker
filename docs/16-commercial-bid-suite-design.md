# 16. Commercial Bid, BOQ & Bid-Security Suite — Design Specification (Wave 1)

**Status:** `PLANNED (Wave 1 — Design Locked 2026-12-05)` · **Last updated:** 2026-12-05 · **Backlog entry:** Open Wave 1 in [`14-active-backlog.md`](./14-active-backlog.md)

This document is the design reference for **Wave 1: Commercial Bid, BOQ & Bid-Security Suite**, extending Tender Tracker's Firm Vault & Proposal Studio ([`15-rfp-lifecycle-design.md`](./15-rfp-lifecycle-design.md)) from blank financial templates into structured BOQ/fee-schedule ingestion, Fact-Locked historical unit-rate intelligence, private Cost-to-Bid & Pakistan tax modeling, client-ready `.xlsx` exports, and full-lifecycle Bid Security / CDR / Bank Guarantee tracking.

> [!NOTE]
> Wave 1 supersedes Decision `D3` / Scope Exclusion #2 in [`15-rfp-lifecycle-design.md`](./15-rfp-lifecycle-design.md) for commercial pricing while **strictly tightening** Fact-Lock: AI models remain forbidden from inventing prices, and every unit rate enters the bid only via explicit operator entry or explicit one-click confirmation from the firm's own verified Rate Library or vendor quotes. Existing governance (`GOV-1`–`GOV-11`, `SEC-4`–`SEC-6`, `DED-6`, `QA-1`–`QA-4`) in [`13-north-star-quality-standard.md`](./13-north-star-quality-standard.md) remains binding.

---

## 1. Locked Operator Decisions (2026-12-05)

| # | Topic | Decision |
|---|---|---|
| C1 | Unified bid format | Support **both** Goods / Supply & EPC Works item-rate BOQs (`Sr #`, `Description`, `Unit`, `Qty`, `Rate`, `Tax`, `Amount`) **and** Consulting / Services schedules (`Key Experts` person-months + `Reimbursables` + `Lump-Sum Deliverables`) through one unified SQLite schema with a per-tender mode switcher (`goods_works` \| `consulting`). |
| C2 | Three-way BOQ ingestion | Populate BOQ / fee-schedule rows via: **(1)** one-click extraction from cached RFP dossiers (`.xlsx` / `.docx` / `.pdf`), **(2)** direct Excel (`.xlsx`) or CSV upload with interactive column mapping, and **(3)** an inline editable spreadsheet-style table in the tender detail pane. |
| C3 | Strict Fact-Lock & Historical Rate Library | **AI never invents or silently auto-fills unit prices.** Local `Xenova/bge-small-en-v1.5` embeddings (`src/server/domain/embeddingService.ts`, 384-D same-space cosine similarity per `DED-6`) rank matching entries from `unit_rate_library` (past won/submitted bids and vendor quotes) and display top suggestions for **one-click operator apply**. Freezing a Submitted Financial Snapshot saves confirmed rates back to `unit_rate_library`. |
| C4 | Internal Cost-to-Bid, Pakistan taxes & currency | Store private per-row `base_unit_cost`, `overhead_pct`, and `margin_pct` internally (never exported in client deliverables). Support **Exclusive** vs. **Inclusive** tax calculation with Pakistani tax presets (**FBR GST 18%**, **PRA 16%**, **SRB 15%**, **KPRA 15%**, **BRA 15%**, **ICT 15%**, Exempt `0%`, or Custom %) plus a private WHT net-margin preview, and per-tender `PKR` / `USD` toggle synchronized with `usd_to_pkr_rate`. |
| C5 | Proposal Studio Excel integration & Snapshot Freeze | Unify with Proposal Studio (`src/server/services/proposal/proposalXlsx.ts` and `src/server/routes/proposals.routes.ts`): the `financial_framework` export produces a **client-ready A4 formula-driven `.xlsx`** (Summary + BOQ/Schedule, zero internal cost/margin columns), alongside an optional separate **Internal Costing `.xlsx`** download. Freezing a Proposal Snapshot (`Submitted`) locks the tender's BOQ against accidental edits and writes confirmed rates into `unit_rate_library`. |
| C6 | Full Bid Security & Guarantee Ledger | Track the full guarantee lifecycle (`planned` $\rightarrow$ `issued` $\rightarrow$ `submitted` $\rightarrow$ `release_requested` $\rightarrow$ `released` \| `forfeited`) across **CDR**, **Pay Order**, **Bank Guarantee**, **Performance Guarantee**, and **Advance Payment Guarantee** instruments. Auto-calculate suggested Bid Security from BOQ % or fixed RFP requirement, surface a **Cash Locked in Guarantees** KPI card on Today, and emit expiry/release reminders via Daily Digest (SMTP/Webhook) and Today alerts. |
| C7 | UI placement | Add a **`BOQ & Bid`** tab inside every tender Detail pane (`src/client/components/inbox/Detail.tsx`), add a dedicated **`Commercial`** top-level sidebar section under **Pursuit** (`src/client/components/shell/SidebarNav.tsx`) containing two sub-tabs (**Guarantees Ledger** and **Unit-Rate Library**), and add the **Cash Locked in Guarantees** KPI card on **Today** (`src/client/components/TodayScreen.tsx`). |
| C8 | Hardware, privacy & governance | Designed for local execution on CPU-only laptops (AMD Ryzen 7 PRO 5850U, 15 GB RAM, zero GPU needed). Preserve `GOV-4` (SQL only inside `src/server/db/`), `GOV-9` (unidirectional layer imports), `GOV-10` ($\le 500$ lines/file), and `SEC-4` (RFP BOQ extraction uses `privacyClass: 'public_tender'`; internal costs, margins, and CDR/bank references never leave the machine). |

---

## 2. Scope Boundaries & Non-Goals

**In scope:** Structured tender BOQ/fee-schedule storage & import, Historical Rate Library with BGE semantic matching, private Cost-to-Bid margin/overhead/WHT modeling, Pakistan GST/provincial sales tax presets, client-ready & internal `.xlsx` generation via `exceljs`, Submitted BOQ freeze & rate promotion, Guarantee/CDR lifecycle ledger, Today Cash Locked KPI, and Daily Digest / Today expiry & release alerts.

**Explicitly out of scope:**
1. Full accounting, general ledger, invoicing, or payroll ERP.
2. Automated bank portal logins or online CDR/BG issuance.
3. Unconfirmed AI price generation or unreviewed auto-pricing of bids.
4. Automated submission onto PPRA / EPMS / SPPRA / Donor portals.
5. Multi-user approval workflows (tracked separately in Wave 5).

---

## 3. Database Schema Design (Migration `v12`)

To obey `GOV-10` ($\le 500$ lines per file), migration `v12` DDL will live in a dedicated helper module `schemaCommercialMigrations.ts` under `src/server/db/`, registered from `src/server/db/schema.ts` alongside `src/server/db/schemaVaultMigrations.ts`, with full table/column documentation added to [`03-database-schema.md`](./03-database-schema.md) in the same commit (`QA-4`).

### 3.1 Tables

| Table | Purpose | Key Columns & Types |
|---|---|---|
| `tender_commercial_configs` | Per-tender commercial header, tax rules, currency, security requirement & lock state (1 row per tender) | `tender_id TEXT PRIMARY KEY REFERENCES tenders(id) ON DELETE CASCADE`, `bid_mode TEXT NOT NULL DEFAULT 'goods_works'`, `currency TEXT NOT NULL DEFAULT 'PKR'`, `fx_rate_used REAL NOT NULL DEFAULT 278`, `tax_jurisdiction TEXT NOT NULL DEFAULT 'fbr_gst'`, `tax_rate_pct REAL NOT NULL DEFAULT 18`, `tax_mode TEXT NOT NULL DEFAULT 'exclusive'`, `wht_rate_pct REAL NOT NULL DEFAULT 0`, `default_overhead_pct REAL NOT NULL DEFAULT 0`, `default_margin_pct REAL NOT NULL DEFAULT 0`, `bid_security_type TEXT NOT NULL DEFAULT 'percent'`, `bid_security_pct REAL NOT NULL DEFAULT 2`, `bid_security_fixed_amount REAL`, `is_locked INTEGER NOT NULL DEFAULT 0`, `locked_snapshot_id TEXT`, `notes TEXT`, `created_at TEXT`, `updated_at TEXT` |
| `boq_items` | Line items for Goods/Works BOQ or Consulting Remuneration/Reimbursables/Deliverables | `id TEXT PRIMARY KEY`, `tender_id TEXT NOT NULL REFERENCES tenders(id) ON DELETE CASCADE`, `section_kind TEXT NOT NULL DEFAULT 'boq_item'`, `section_name TEXT NOT NULL DEFAULT 'General'`, `item_no TEXT NOT NULL DEFAULT ''`, `description TEXT NOT NULL`, `unit TEXT NOT NULL DEFAULT 'Nos'`, `qty REAL NOT NULL DEFAULT 1`, `spec_notes TEXT`, `base_unit_cost REAL`, `overhead_pct REAL`, `margin_pct REAL`, `quoted_unit_rate REAL`, `rate_is_overridden INTEGER NOT NULL DEFAULT 0`, `rate_source_type TEXT`, `rate_source_id TEXT`, `rate_confirmed INTEGER NOT NULL DEFAULT 0`, `tax_rate_override REAL`, `sort_order INTEGER NOT NULL DEFAULT 0`, `embedding BLOB`, `created_at TEXT`, `updated_at TEXT` |
| `unit_rate_library` | Reusable internal historical unit-rate & vendor-quote catalog with local BGE embeddings | `id TEXT PRIMARY KEY`, `item_name TEXT NOT NULL`, `normalized_name TEXT NOT NULL`, `category TEXT NOT NULL DEFAULT 'General'`, `unit TEXT NOT NULL DEFAULT 'Nos'`, `unit_cost REAL`, `quoted_rate REAL NOT NULL`, `currency TEXT NOT NULL DEFAULT 'PKR'`, `source_type TEXT NOT NULL`, `supplier_name TEXT`, `source_tender_id TEXT`, `source_reference_no TEXT`, `quote_date TEXT`, `valid_until TEXT`, `notes TEXT`, `embedding BLOB`, `created_at TEXT`, `updated_at TEXT` |
| `bid_guarantees` | Full-lifecycle ledger for CDRs, Pay Orders, Bank Guarantees & Performance Bonds | `id TEXT PRIMARY KEY`, `tender_id TEXT REFERENCES tenders(id) ON DELETE SET NULL`, `tender_title_snapshot TEXT`, `reference_no_snapshot TEXT`, `instrument_type TEXT NOT NULL`, `status TEXT NOT NULL DEFAULT 'planned'`, `amount REAL NOT NULL`, `currency TEXT NOT NULL DEFAULT 'PKR'`, `bank_name TEXT`, `instrument_no TEXT`, `beneficiary TEXT`, `issue_date TEXT`, `expiry_date TEXT`, `expected_release_date TEXT`, `actual_release_date TEXT`, `notes TEXT`, `created_at TEXT`, `updated_at TEXT` |

### 3.2 Indexes & Invariants
- `idx_boq_items_tender_order ON boq_items(tender_id, sort_order)`
- `idx_unit_rate_library_cat ON unit_rate_library(category, unit)`
- `idx_bid_guarantees_status_expiry ON bid_guarantees(status, expiry_date)`
- `idx_bid_guarantees_tender ON bid_guarantees(tender_id)`
- **Embedding Space Isolation (`DED-6`):** `boq_items.embedding` and `unit_rate_library.embedding` use the headered vector BLOB codec (`src/server/domain/embeddingCodec.ts`) so same-space matching strictly compares `bge` vs. `bge` (or `minilm` vs. `minilm`) vectors and falls back safely to deterministic `fast` token/unit overlap when `ONNX` vectors differ or are absent.

---

## 4. Architecture, Layering & Planned Modules

Every new module follows the strict unidirectional import rule (`GOV-9`: `shared -> domain -> db -> services -> runtime -> routes`) and stays $\le 500$ lines (`GOV-10`).

| Layer & Existing Directory | Planned New Modules (Basenames) | Reused / Extended Existing Modules |
|---|---|---|
| Shared (`src/shared/`) | `commercialTypes.ts` | `src/shared/types.ts` (re-exports) |
| Domain (`src/server/domain/`) | `commercialCalculator.ts`, `taxPresets.ts`, `boqCsvExcelParser.ts` | `src/server/domain/embeddingService.ts`, `src/server/domain/embeddingCodec.ts` |
| DB (`src/server/db/` & `src/server/db/repositories/`) | `schemaCommercialMigrations.ts`, `commercialRepo.ts`, `rateLibraryRepo.ts`, `guaranteesRepo.ts` | `src/server/db/schema.ts`, `src/server/db/index.ts`, `src/server/db/repositories/digestRepo.ts` |
| Services (`src/server/services/`) | `boqExtractor.ts`, `rateMatcherService.ts`, `commercialXlsx.ts`, `guaranteeAlerts.ts` | `src/server/services/documentExtractor.ts`, `src/server/services/proposal/proposalXlsx.ts`, `src/server/services/proposalGenerator.ts`, `src/server/services/ocrResponseParser.ts`, `src/server/services/smtpDigest.ts` |
| Routes (`src/server/routes/`) | `commercial.routes.ts`, `commercialSchemas.ts`, `rateLibraryRoutes.ts` | `src/server/routes/index.ts`, `src/server/routes/proposals.routes.ts`, `src/server/routes/system.routes.ts` |
| Client (`src/client/` & subdirs) | `CommercialBidTab.tsx`, `BoqTableEditor.tsx`, `CommercialSummaryBar.tsx`, `RateMatchPopover.tsx`, `CommercialScreen.tsx`, `GuaranteesLedgerPanel.tsx`, `RateLibraryPanel.tsx` | `src/client/components/inbox/Detail.tsx`, `src/client/components/inbox/ProposalStudioSection.tsx`, `src/client/components/shell/SidebarNav.tsx`, `src/client/components/TodayScreen.tsx`, `src/client/App.tsx` |

---

## 5. Cost-to-Bid Math, Pakistan Taxes & Fact-Lock Invariants

All calculations execute deterministically in `commercialCalculator.ts` (mirrored as native Excel formulas in `commercialXlsx.ts`) with banker-safe rounding to 2 decimal places (`PKR`/`USD`).

### 5.1 Unit Rate Derivation & Manual Override
- Let effective item overhead $o = \text{row.overhead\_pct} \ ?? \ \text{config.default\_overhead\_pct}$ and margin $m = \text{row.margin\_pct} \ ?? \ \text{config.default\_margin\_pct}$.
- **When `rate_is_overridden === 0` and `base_unit_cost !== null`:**
  $$\text{derivedRate} = \text{round}_2\big(\text{base\_unit\_cost} \times (1 + o/100) \times (1 + m/100)\big)$$
- **When `rate_is_overridden === 1`:** the operator's explicit `quoted_unit_rate` wins (`base_unit_cost`, `o`, `m` remain preserved internally to show realized margin %).
- **Unpriced row (`quoted_unit_rate === null` and `base_unit_cost === null`):** subtotal contribution is `0`, `unpricedCount` increments, and the export/UI warns before submission.

### 5.2 Exclusive vs. Inclusive Tax Mode & Presets
Built-in presets in `taxPresets.ts` (all editable per tender via `tax_rate_pct`):
- `fbr_gst`: **FBR GST — 18%**
- `pra`: **Punjab PRA (Services) — 16%**
- `srb`: **Sindh SRB (Services) — 15%**
- `kpra`: **KP KPRA (Services) — 15%**
- `bra`: **Balochistan BRA (Services) — 15%**
- `ict`: **Islamabad ICT (Services) — 15%**
- `exempt` / `custom`: **0%** / custom %

Let effective row tax rate $r_i = \text{row.tax\_rate\_override} \ ?? \ \text{config.tax\_rate\_pct}$, and line pre/raw value $L_i = \text{round}_2(\text{qty}_i \times \text{effectiveUnitRate}_i)$:
- **`tax_mode = 'exclusive'`**:
  - $\text{lineExclTax}_i = L_i$
  - $\text{lineTax}_i = \text{round}_2(L_i \times r_i / 100)$
  - $\text{lineInclTax}_i = \text{round}_2(\text{lineExclTax}_i + \text{lineTax}_i)$
- **`tax_mode = 'inclusive'`**:
  - $\text{lineInclTax}_i = L_i$
  - $\text{lineExclTax}_i = \text{round}_2(L_i / (1 + r_i / 100))$
  - $\text{lineTax}_i = \text{round}_2(\text{lineInclTax}_i - \text{lineExclTax}_i)$

### 5.3 Private WHT, Net Margin Preview & Export Isolation
- **WHT Impact Preview (Internal Only):**
  - $\text{estimatedWht} = \text{round}_2(\text{grandTotalInclTax} \times \text{wht\_rate\_pct} / 100)$ (where withholding is deductible on gross invoice)
  - $\text{internalCostTotal} = \sum_i \text{round}_2(\text{qty}_i \times (\text{base\_unit\_cost}_i \ ?? \ 0) \times (1 + o_i / 100))$
  - $\text{netProfitBeforeWht} = \text{grandTotalExclTax} - \text{internalCostTotal}$
  - $\text{netCashAfterWht} = \text{netProfitBeforeWht} - \text{estimatedWht}$
- **Client Export Leakage Invariant (Mandatory Test Gate):** Generated client `.xlsx` workbooks (`variant=client`) **must contain zero references** to `base_unit_cost`, `overhead_pct`, `margin_pct`, `wht_rate_pct`, supplier names, or internal net profit in cell values, formulas, comments, or hidden sheets.
- **Bid Security Auto-Calculation:**
  - If `bid_security_type = 'percent'`: $\text{suggestedSecurity} = \text{round}_2(\text{grandTotalInclTax} \times \text{bid\_security\_pct} / 100)$
  - If `bid_security_type = 'fixed'`: $\text{suggestedSecurity} = \text{bid\_security\_fixed\_amount} \ ?? \ 0$

---

## 6. BOQ Extraction & Rate Library Matching Pipeline

### 6.1 Three-Way BOQ Ingestion
1. **Direct Excel/CSV Upload (`POST /api/tenders/:id/boq/import`):**
   - `boqCsvExcelParser.ts` parses `.xlsx` (via `exceljs`) and `.csv` buffers using header auto-detection (`Sr`, `Item`, `Description`, `Unit`, `Qty`/`Quantity`, `Rate`, `Spec`) and returns a preview mapping if headers are ambiguous so the operator can confirm columns before commit.
2. **One-Click Cached Dossier Extraction (`POST /api/tenders/:id/boq/extract`):**
   - Scans cached files in the tender's dossier folder (`tenders.cached_dossiers`) via `src/server/services/documentExtractor.ts`:
     - **Tier 1 (`.xlsx`):** Deterministic spreadsheet parser (`boqCsvExcelParser.ts`).
     - **Tier 2 (`.docx` / digital `.pdf`):** Deterministic schedule/table parser matching BOQ, Schedule of Requirements, Personnel Remuneration, and Reimbursables tables.
     - **Tier 3 (Optional AI fallback when deterministic extraction yields 0 rows & Text AI/Gemini configured):** Single structured JSON pass tagged `privacyClass: 'public_tender'` requesting *only* `section_kind`, `section_name`, `item_no`, `description`, `unit`, `qty`, `spec_notes` — **any unit rates found in RFP engineer estimates are never placed into `quoted_unit_rate`** (stored only inside `spec_notes` if explicitly labelled as reference estimate, leaving `quoted_unit_rate = null` per Fact-Lock `C3`). Counts against `src/server/services/ingestBudget.ts`.
3. **Inline Table Editing:** Add/reorder/duplicate/delete rows, group by `section_name` (`Goods`, `Installation`, `Key Experts`, `Reimbursables`, `Deliverables`), bulk-apply tax or overhead adjustments, and edit cells inline.

### 6.2 Local BGE Semantic Rate Library Matching
- Whenever a row is added/edited or saved in `unit_rate_library`, embeddings are computed locally with `Xenova/bge-small-en-v1.5` (`src/server/domain/embeddingService.ts`, non-blocking queue/in-memory cache, ~10 ms dot-product across library rows).
- Clicking **Suggest rates** on a BOQ row (or running **Match Rate Library** for the whole BOQ) queries `rateMatcherService.ts`:
  - Computes cosine similarity strictly within the same active vector space (`DED-6`) plus unit-compatibility boost (e.g., exact normalized unit match `Nos`/`Unit`/`m`/`Person-Month`).
  - Returns top 3 historical matches showing `item_name`, `unit`, `quoted_rate` (converted at `fx_rate_used` if currency differs), `unit_cost`, `source_type` (`won_bid`, `submitted_bid`, `vendor_quote`, `manual`), `supplier_name`, `quote_date`, `stalenessDays`, and similarity %.
  - Operator clicks **Apply Rate** or **Apply Cost** on a match; `rate_source_type` and `rate_source_id` preserve full provenance.

### 6.3 Snapshot Freeze & Post-Submission Learning Loop
- Freezing a `ProposalSnapshot` (`POST /api/proposals/:tenderId/snapshots`) checks whether the tender has `boq_items`:
  - Generates the final client-ready BOQ `.xlsx` (`commercialXlsx.ts`), copies it alongside the Word packs into the immutable `submitted/` dossier folder with SHA-256 hash recorded, sets `tender_commercial_configs.is_locked = 1` + `locked_snapshot_id`, and upserts every priced & confirmed (`rate_confirmed = 1` or non-null `quoted_unit_rate`) row into `unit_rate_library` (`source_type: 'submitted_bid'`, `quote_date: today PKT`).
- Moving a tender to `Won` promotes its `submitted_bid` library entries (or creates them if created outside Snapshot) to `source_type: 'won_bid'` so higher-weight winning rates surface first in future bids.

---

## 7. REST API Contracts

All new endpoints follow `validation.ts`, uniform error envelopes (`httpErrors.ts`), loopback same-origin protection (`SEC-6`), and route registration via `src/server/routes/index.ts`.

| Method & Path | Purpose | Notes / Guards |
|---|---|---|
| `GET /api/tenders/:id/commercial` | Get config, BOQ items, server-computed totals, linked guarantees & lock state | Returns auto-initialized defaults if tender has no config yet |
| `PUT /api/tenders/:id/commercial/config` | Update `bid_mode`, currency, FX rate, tax preset/mode, WHT %, default overhead/margin %, bid security rule | Returns `409 CONFLICT` when `is_locked = 1` unless explicitly unlocked by operator |
| `POST /api/tenders/:id/commercial/unlock` | Unlock frozen BOQ for post-bid corrigendum/re-pricing | Audit-logged; clears `is_locked` flag only |
| `POST /api/tenders/:id/boq/items` | Create or batch-replace BOQ rows | Validates finite positive `qty` & non-negative costs/rates |
| `PATCH /api/tenders/:id/boq/items/:itemId` | Inline update of a single BOQ row + optional reorder | Returns recomputed tender totals alongside updated row |
| `DELETE /api/tenders/:id/boq/items/:itemId` | Delete a BOQ row | Blocked while `is_locked = 1` |
| `POST /api/tenders/:id/boq/extract` | Extract BOQ / fee schedule from cached dossier PDF/DOCX/XLSX | Accepts optional `{ useAiFallback?: boolean }`; enforces `privacyClass: 'public_tender'` |
| `POST /api/tenders/:id/boq/import` | Parse uploaded CSV/XLSX BOQ with optional custom column mapping | Max upload size guarded; supports dry-run preview |
| `GET /api/tenders/:id/boq/items/:itemId/rate-matches` | Fetch top-K BGE + unit-compatible matches from `unit_rate_library` | Strict Fact-Lock: read-only suggestions, never mutates rows |
| `GET /api/tenders/:id/commercial/export` | Download A4 formula-driven `.xlsx` (`?variant=client` \| `internal`) | Default `variant=client` strips all internal cost/margin/WHT/vendor fields |
| `GET /api/commercial/rate-library` | Search/filter historical rates by text query, category, source type & staleness | Supports semantic + FTS/LIKE filtering |
| `POST /api/commercial/rate-library` | Create a new rate / vendor quote entry (computes BGE embedding) | Rejects missing `quoted_rate` or non-finite numbers |
| `PATCH /api/commercial/rate-library/:id` & `DELETE .../:id` | Update or remove a rate entry | Re-embeds on `item_name`/`unit` change |
| `POST /api/commercial/rate-library/import` | Bulk import vendor price list / historical rate sheet (CSV/XLSX) | Batch-inserts within SQLite transaction |
| `GET /api/commercial/guarantees` | List all CDRs / Pay Orders / Bank & Performance Guarantees + Cash Locked summary | Filterable by `status`, `tender_id`, `instrument_type`, `dueWithinDays` |
| `POST /api/commercial/guarantees` | Create a guarantee record (optionally prefilled from tender BOQ security calculation) | Validates dates (`YYYY-MM-DD`) and positive `amount` |
| `PATCH /api/commercial/guarantees/:id` & `DELETE .../:id` | Advance lifecycle status, update bank/instrument #, record release date, or delete | Recomputes Cash Locked KPI immediately |

---

## 8. UI & Daily Operations Design

### 8.1 Tender Detail `BOQ & Bid` Tab (`CommercialBidTab.tsx`)
Added as a 4th tab (`Overview` | `Gaps` | `Proposal Studio` | `BOQ & Bid`) inside `src/client/components/inbox/Detail.tsx`:
- **Header & Mode Switcher:** Toggle `Goods / Works BOQ` vs. `Consulting Schedule`, `PKR` / `USD` toggle, Lock/Freeze badge if `Submitted`, and action buttons (**Extract from Dossier**, **Import CSV/Excel**, **Download Client BOQ (.xlsx)**, **Download Internal Costing (.xlsx)**).
- **Commercial Settings Strip:** Tax jurisdiction selector (`FBR GST 18%`, `PRA 16%`, `SRB 15%`, `KPRA 15%`, `BRA 15%`, `ICT 15%`, `Exempt`, `Custom`), `Exclusive` / `Inclusive` toggle, default Overhead % & Margin %, WHT % preview, and Bid Security (% or fixed) button (**Create CDR / Guarantee Entry**).
- **Spreadsheet-Style BOQ Table (`BoqTableEditor.tsx`):** Grouped by section; displays public columns (`Sr #`, `Description`, `Unit`, `Qty`, `Quoted Rate`, `Tax %`, `Line Total`) and an expandable/toggleable private costing drawer (`Base Cost`, `OH %`, `Margin %`, `Rate Source`) plus **Suggest Rates** popover showing top-3 BGE Rate Library matches for one-click apply.
- **Sticky Totals Footer (`CommercialSummaryBar.tsx`):** Subtotal Excl. Tax, Sales Tax, Grand Total Incl. Tax, Unpriced Item Warning count, Required Bid Security, and Private Net Margin / After-WHT Cash preview.

### 8.2 `Commercial` Sidebar Section (`CommercialScreen.tsx`)
Added under **Pursuit** in `src/client/components/shell/SidebarNav.tsx` (with a badge showing guarantees expiring or awaiting release within 14 days):
- **Tab 1 — Guarantees Ledger (`GuaranteesLedgerPanel.tsx`):**
  - Summary KPIs: **Active Cash Locked (PKR)**, **Count Held by Agencies**, **Expiring $\le 14$ Days**, **Pending Release Follow-Up** (submitted tenders closed/lost $\ge 15$ days ago).
  - Quick status filter pills, inline lifecycle stage buttons (`Issue`, `Mark Submitted`, `Request Release`, `Mark Released`), bank/beneficiary/expiry tracking, and `+ Add Guarantee`.
- **Tab 2 — Unit-Rate Library (`RateLibraryPanel.tsx`):**
  - Search bar (semantic + keyword), category/source chips (`Won Bid`, `Submitted`, `Vendor Quote`, `Manual`), inline stale indicator (`> 180 days`), `+ Add Quote`, and `Bulk Import CSV/XLSX`.

### 8.3 `Today` KPI & Daily Digest Alerts
- **Today (`src/client/components/TodayScreen.tsx`):** Adds a clickable **Cash Locked in Guarantees** KPI card displaying active PKR locked across `issued`/`submitted`/`release_requested` instruments; clicking navigates directly to **Commercial → Guarantees Ledger**, plus an alert section for guarantees expiring within 14 days or overdue for release.
- **Daily Digest (`guaranteeAlerts.ts`):** Extends `getAlertsDigest` (`src/server/db/repositories/digestRepo.ts`) and SMTP/Webhook formatting (`src/server/services/smtpDigest.ts`) to append:
  - Guarantees expiring within `14` days (`CDR/BG #… — PKR … — <Agency> expires <Date>`).
  - Unreleased guarantees tied to closed/lost/submitted tenders overdue for release follow-up (`> 15` days post-closing or outcome).

---

## 9. Implementation Roadmap & Acceptance Gates

### 9.1 Phased Delivery Plan

| Phase | Scope | Key Deliverables & Tests |
|---|---|---|
| **1 — Schema `v12` & Math Core** | Types, SQLite migration, calculator & tax presets | `commercialTypes.ts`, `taxPresets.ts`, `commercialCalculator.ts`, `schemaCommercialMigrations.ts`, `commercialRepo.ts`, `rateLibraryRepo.ts`, `guaranteesRepo.ts`; unit + migration tests (`QA-3`). |
| **2 — Ingestion, BGE Matcher & Excel Engine** | CSV/XLSX import, dossier extractor, BGE rate matcher, client & internal `.xlsx` | `boqCsvExcelParser.ts`, `boqExtractor.ts`, `rateMatcherService.ts`, `commercialXlsx.ts`, updated `proposalXlsx.ts`; unit tests verifying formula parity and **zero private-cost leakage** into `variant=client` Excel buffers. |
| **3 — API Routes & Snapshot Freeze Hook** | REST endpoints, validation schemas, Snapshot freeze integration | `commercialSchemas.ts`, `commercial.routes.ts`, `rateLibraryRoutes.ts`, updated `proposals.routes.ts` & `proposalGenerator.ts`; API route tests (`supertest`) verifying 400 validation, 409 lock guard, and rate promotion on `Submitted`/`Won`. |
| **4 — Tender Detail `BOQ & Bid` Tab** | Detail pane tab, inline BOQ editor, Rate Match popover & Proposal Studio link | `CommercialBidTab.tsx`, `BoqTableEditor.tsx`, `CommercialSummaryBar.tsx`, `RateMatchPopover.tsx`, updated `Detail.tsx`; React Testing Library tests. |
| **5 — `Commercial` Screen, `Today` KPI & Alerts** | Sidebar section, Guarantees Ledger UI, Rate Library UI, Cash Locked KPI, Daily Digest & Today alerts | `CommercialScreen.tsx`, `GuaranteesLedgerPanel.tsx`, `RateLibraryPanel.tsx`, `guaranteeAlerts.ts`, updated `SidebarNav.tsx`, `TodayScreen.tsx`, `smtpDigest.ts`; UI + digest unit tests. |
| **6 — Docs Sync & Full Governance Gate** | Sync `docs/02`, `03`, `04`, `06`, `08`, `10`, `12`, `14`, and add Wave 1 rules to `13` (on explicit approval) | Full `npm run verify` (`oxlint --max-warnings=0`, typechecks, builds, Prettier, Vitest including `QA-4`), `npm run test:coverage` ($\ge$ `QA-2` floors), `GOV-4` SQL audit, `GOV-10` ($\le 500$ lines/file). |

### 9.2 Invariant Acceptance Gates
1. **Strict Fact-Lock Gate:** Automated test proves `boqExtractor.ts` never populates `quoted_unit_rate` from AI output or RFP estimates; every non-null quoted rate comes strictly from operator input, explicit Rate Library apply, or user CSV/XLSX import with a mapped rate column.
2. **Zero Cost/Margin Leakage Gate:** Automated test inspects the generated `.xlsx` workbook buffer (`exceljs.Workbook.xlsx.load`) for `variant=client` and proves zero private cost, margin, overhead, WHT, or supplier strings exist anywhere in sheets, cells, formulas, or metadata.
3. **Decimal & Formula Accuracy Gate:** Exclusive vs. Inclusive GST/PRA/SRB/KPRA calculations and WHT net-margin math match within $\le 0.01$ between server summary API and Excel workbook formulas.
4. **Offline Self-Contained Tests (`QA-3`):** All extractors, BGE matchers (mocked ONNX / fast fallback), Excel round-trips, routes, and UI flows pass 100% offline with zero external network calls.
5. **File Size & Architecture Hygiene:** All files $\le 500$ lines (`GOV-10`), 0 `db.prepare` calls outside `src/server/db/` (`GOV-4`), 0 explicit `any` (`GOV-11`).
