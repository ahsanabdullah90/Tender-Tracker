# Phase 2: Live Bid Checklist, Milestones & OneDrive / Proposal Studio Bridge (2026-12-13, approved plan)

**Status:** Approved by owner (2026-12-13). Builds after Phase 1 so active bids flow cleanly from decision-making into submission and Proposal Studio.

## Goal
Turn tracked tenders (`Planned` / `Preparing Bid`) from static snapshots into a live submission control center — linking compliance gaps, prescribed RFP forms, intermediate milestones (pre-bid, clarifications, CDR), OneDrive bid folders, and Proposal Studio exports.

---

## Part 2A — Interactive Bid Submission Checklist

1. **Data Model**
   - New `tender_checklist_items` table (`id`, `tender_id`, `category`, `title`, `source_ref`, `status` [`needed` | `in_progress` | `ready` | `na`], `linked_file`, `due_at`, `sort_order`, `updated_at`).

2. **Auto-Seeding**
   - Automatically seeded when a tender enters `Planned` or `Preparing Bid` (or when **Prepare Bid** runs in `bidPrepService.ts`) from:
     - Detected RFP prescribed forms (`rfp_prescribed_forms`, e.g. `TECH-1`, `FIN-1`, `BOQ`, `Affidavit`)
     - High/medium items from `gap_report` and Phase 1 `eligibility_report`
     - Bid security / CDR and tender fee items from `SUM-1`

3. **UI**
   - Interactive checklist inside the tender Detail pane (`Needed` / `In progress` / `Ready` / `N/A` toggles, add custom item, link file).
   - Compact readiness pill (`6/9 ready`) on each Pipeline Kanban card (`PipelineBoard.tsx`).

---

## Part 2B — Intermediate Bid Milestones

1. **Data Model**
   - New `tender_milestones` table (`id`, `tender_id`, `kind` [`pre_bid_meeting` | `clarification_deadline` | `bid_security_due` | `bid_opening` | `custom`], `title`, `due_at`, `location_or_note`, `source`, `completed_at`).

2. **Auto-Population & Corrigendum Sync**
   - Seeded from extracted RFP / summary fields and updated automatically whenever an accepted Alert corrigendum (`corrigendumFieldExtractor.ts` / `alertDecisionsRepo.ts`) revises a pre-bid meeting, bid opening, or bid security deadline.

3. **Surfacing**
   - Show upcoming milestones on **Today** alongside closing tenders.
   - Render milestone markers on each tender's bar in **Pipeline Gantt** (`PipelineGantt.tsx`).
   - Include milestones in **`.ics` calendar export** (`calendarExport.ts`).

---

## Part 2C — Two-Way OneDrive Bid Folder & Proposal Studio Bridge

1. **OneDrive Deliverable Detection (`bidFolderSync.ts`)**
   - Scan files already present in each tracked tender's OneDrive bid folder and match them by filename/code (`TECH-1`, `FIN-1`, `BOQ`, `CDR`, `Affidavit`, etc.) to `tender_checklist_items.linked_file` so you immediately see what is already prepared vs missing.

2. **1-Click Export from Proposal Studio to OneDrive**
   - Add **Save Pack to OneDrive Folder** in `ProposalStudioSection.tsx` (`POST /api/proposals/:draftId/export-onedrive`).
   - Writes versioned `.docx` / `.xlsx` drafts directly into the tender's active OneDrive stage folder without overwriting operator-edited files.

### Planned Touchpoints
- **Schema:** `PRAGMA user_version` migration adding `tender_checklist_items` and `tender_milestones`.
- **Services & Routes:** `bidChecklistService.ts`, `bidMilestonesService.ts`, `bidFolderSync.ts` extensions, `calendarExport.ts` milestone events, `proposals.routes.ts` OneDrive export endpoint, and checklist/milestone endpoints.
- **Client:** Checklist panel in Detail, readiness pill on `PipelineBoard.tsx`, milestone markers in `PipelineGantt.tsx`, upcoming milestones on `TodayScreen.tsx`, and **Save Pack to OneDrive Folder** in `ProposalStudioSection.tsx`.
- **Tests:** unit/DB tests for checklist seeding & milestone corrigendum updates, OneDrive deliverable matching, API tests, and UI tests.
- **Docs:** `docs/02`, `docs/03`, `docs/04`, `docs/08`, `docs/10`, `docs/12`, `docs/14`.
