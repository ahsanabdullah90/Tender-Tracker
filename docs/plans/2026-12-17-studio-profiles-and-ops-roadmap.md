# Proposal Studio v2, Multi-Profile Firm Vault & Operations Roadmap

Date: 2026-12-17
Status: Roadmap. Split into chunks in `2026-12-17-plan5-roadmap-chunks.md`; decisions in `2026-12-17-roadmap-decisions.md`. Work starts only after the owner says so; the profile design (`2026-12-17-profile-data-model-R0.md`) is a draft awaiting review.

This roadmap captures the six prioritized workstreams designed with the operator on 2026-12-17.

---

## Workstream 1 (Priority #1) — Proposal Studio v2

### Gap Assessment (Current State)
- **Navigation & scope:** Proposal Studio (`src/client/components/inbox/ProposalStudioSection.tsx`) is buried as a sub-tab inside a Pipeline tender modal (`src/client/components/inbox/Detail.tsx`), with no top-level sidebar screen to view or work across all tracked opportunities.
- **Viewing generated files:** Draft rows (`src/client/components/inbox/ProposalStudioPanels.tsx`) only expose raw `.docx`/`.xlsx` download links — no in-app formatted preview, no **Open in Word / Excel**, and no **Reveal in folder**.
- **Default OneDrive saving:** Generated files only save to `data/proposals/`; OneDrive export (`src/server/services/proposalOneDriveExport.ts`) requires a manual click and has a UI bug where `financial_framework` `.xlsx` drafts have no export button because the button is nested inside `{d.docx_path && ...}`.
- **Bid Team & Vault pre-flight:** Generation proceeds without checking whether a Lead Bidder, verified Vault cards, or indexed RFP documents exist.
- **Draft management:** No delete-draft action, no inline section edit + rebuild, and no OneDrive sync indicator on draft rows.

### Target Design
1. **Top-level Sidebar Screen (`Proposal Studio` under `Work`, right below `Pipeline`):**
   - Left pane lists all **Tracked Opportunities** from the Pipeline (`Under Review`, `Planned`, `Preparing Bid`, `Submitted`, `Won`, `Lost`) with stage filter, deadline countdown, draft count badge, and folder status.
   - Right pane includes:
     - Per-opportunity **Main Bidder (Lead)** + **JV Partner(s)** selector (each opportunity can pick its own Lead Bidder to match its eligibility & registration requirements).
     - **Pre-flight readiness strip** (Lead company, JV partner(s), verified Vault cards, RFP docs indexed).
     - **Open Opportunity Folder** button + full Studio workflow (Prepare Bid, Prescribed RFP Forms, Generate Packs / Excel / Custom Doc, Drafts list, Section Redraft, Submission Snapshot).
2. **Locked 4-Subfolder Opportunity Standard** (created lazily when files exist; **Profile subfolder** added above Stage only when multiple profiles exist — **no** company subfolder inside the same profile):
   ```text
   <Opportunities Root>\[<Profile>]\<Stage>\<Opportunity Folder>\
   ├── 01 Tender Documents\      ← Client-issued files ONLY (RFP, EOI, PQ, BOQ, Corrigenda) [existing]
   ├── 02 Internal Analysis\     ← Internal understanding & bid decision (Go/No-Go, Pre-Bid Queries, internal briefs — never submitted)
   ├── 03 Reference Documents\   ← Files to read, sort, and cite (past proposals, CVs, partner docs, working extracts)
   └── 04 Submission Package\    ← Client-facing deliverables (RFP / EOI / PQ / RFQ) + Evidence\ subfolders:
       ├── 01 <Technical Proposal / EOI Proposal / PQ Dossier> - <BidderTag> - v1.docx (+ -WORKING.docx)
       ├── 02 Forms & Declarations - <BidderTag> - v1.docx
       ├── 03 Financial Framework - <BidderTag> - v1.xlsx
       ├── Evidence\
       │   ├── 01 Statutory & Tax\
       │   ├── 02 Financials & Audit\
       │   ├── 03 Past Experience\
       │   └── 04 Team CVs\
       └── Frozen-<YYYY-MM-DD>\  ← Immutable SHA-256 submission snapshot
   ```
3. **Procurement-Type-Aware Naming & Auto-Save:**
   - Detect or select procurement type (`RFP`, `EOI`, `PQ`, `RFQ`) and format filenames as `<NN> <Doc Label> - <BidderTag> - v<N>.<ext>` (Windows 260-char safe; never overwrites `-WORKING.docx`).
   - Save every generated file (`.docx`, `.xlsx`, custom docs, `-WORKING.docx`, redraft snippets) automatically into `02 Internal Analysis` or `04 Submission Package` inside the opportunity's active folder by default, fixing `.xlsx` export.
4. **In-App Viewer & Draft Actions:**
   - **Preview in app** (formatted reader for sections, tables, citations right after generation), **Open in Word / Excel**, **Reveal in folder**, **Download**, and **Delete draft** (disabled for locked `submitted` drafts).

---

## Workstream 2A — Firm Vault: Dynamic Registrations, Claude Certificate Reading & Company Roles

- Replace the 4 fixed registration boxes in `src/client/components/sources/vault/CompanyFormDialog.tsx` with:
  - **Role selector:** `Own company — Primary`, `Own company — Sister`, `JV Partner`.
  - **Entity type dropdown:** `Private Limited (Pvt. Ltd.)`, `Public Limited`, `Sole Proprietorship`, `Partnership / AOP`, `Section 42 / NGO / Trust`, `University / Institute`, `Other`.
  - **Dynamic `+ Add registration` list:** grouped authority dropdown (`NTN`, `STRN/GST`, `PRA`, `SRB`, `KPRA`, `BRA`, `ATL`, `SECP`, `Form C`, `PEC` with Category + Codes, `PSEB`, `P@SHA`, `EPADS/PPRA`, `NAVTTC/TEVTA/PSDF`, `ISO`, `PCP/EAD`) + **`Other` (custom label, saved & reusable in the app)** + optional expiry date.
  - **Optional certificate upload per registration row:** stored in Firm Vault and read by **Claude** (firm-private) to auto-extract registration number, expiry date, and PEC category/codes, creating/linking the verified statutory card.
- Update `src/server/domain/eligibilityGate.ts` and `src/server/domain/vaultReadiness.ts` so:
  - **JV Partners never qualify solo** and never pair without an Own Company.
  - **Primary Own Company** is explicit (never guessed alphabetically as `companies[0]`).
  - All structured registrations and expiry dates are evaluated uniformly, with backward-compatible sync to legacy columns.

---

## Workstream 2B — Solid Multi-Profile Workspaces

- Add a top-left **Profile Switcher** + **`+ Add Profile`** in the sidebar (`src/client/components/AppShell.tsx`).
- **Profile isolation:** each Profile owns its own AI Line-of-Work (`fit_profile`), active keyword groups, AI fit scores, triage log & Priority Learner, Own Companies (`1` Primary + `0..N` Sister), linked JV Partners (from a shared pool), and optional Profile subfolder inside the Opportunities folder (`<Opportunities Root>\<Profile>\<Stage>\<Opportunity>\` when `> 1` profile exists).
- **Shared app layer:** all 21 portal scrapers, downloaded tender documents, AI connections/budgets, and general app settings stay shared once underneath (zero duplicate scraping).

---

## Workstream 3 — BPPRA "Documents failing" Fix

- **Confirmed root cause:** BPPRA's `:9446` JSON report API succeeds and extracts ~2,200–3,100 chars of `extracted_text` on open tenders, but notices without separate PDF attachments leave `cached_dossiers = '[]'` and `doc_fetch_status = 'none'` — causing `src/shared/portalHealth.ts` to count them as missing documents and raise a false **"Documents failing"** alert.
- **Fix:** audit `src/server/scrapers/bppra/bppraReportParsers.ts` for any unparsed attachment fields, save BPPRA's fetched official bidding-document report as a clean cached document (so `01 Tender Documents` receives it too), and mark `doc_fetch_status = 'complete'` so BPPRA only alerts on real fetch failures.

---

## Workstream 4 — Opportunities & Machine Sync Folders + Scheduled Single-Copy Sync

- Add native Windows **`Browse…`** folder picker + **`Open folder`** to **Opportunities folder** (`src/client/components/sources/BidFoldersPanel.tsx`, with optional 1-click stage-folder initialization) AND make **Sync folder** editable with **`Browse…`** (`src/client/components/sources/OneDriveSyncSection.tsx`) — supporting OneDrive or any local/other drive.
- Sync: Pull at launch, Push at close, exactly 1 OneDrive copy with 5 safeguards (see Plan 5 R-2).

---

## Workstream 5 — Settings → Storage & Logs Redesign

- Redesign **Settings & data → Storage & logs** (`src/client/components/sources/DataTab.tsx`) around plain-English, status-first cards for **Storage & automatic clean-up** and **Backups**, hiding internal jargon (`waiting to slim`, `Reconcile files on disk`, `Aged-out Passed`), zero-filled stat boxes, and noisy `.zip` filenames inside collapsible **Details & maintenance** and **Backup history** panels.

---

## Workstream 6 — Settings → General (Auto Wake-Up & Auto Shutdown)

- Add a **General** settings section with independent toggles and **PKT time pickers** for:
  - **Auto wake-up:** scheduled daily launch via Windows Task Scheduler (per-user task).
  - **Auto shutdown:** scheduled daily clean exit (gracefully waiting for active scans, syncs, or backups to finish before closing window, tray, and server).
