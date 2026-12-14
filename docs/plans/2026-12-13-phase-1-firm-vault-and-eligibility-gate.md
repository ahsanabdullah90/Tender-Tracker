# Phase 1: Activate Firm Vault & Automated RFP Eligibility / JV Gate (2026-12-13, approved plan)

**Status:** Part 1A built on `feat/phase-1a-vault-onboarding` (awaiting merge, 2026-12-14); Part 1B (Automated RFP Eligibility & JV Qualification Gate) next.

## Goal
Make **Firm Vault** effortless to populate and immediately valuable during Stage 1 **Decision-Making** (before tracking a tender into Pipeline), while establishing the verified company knowledge base that **Proposal Studio** will draw from in Stage 2.

---

## Part 1A — Firm Vault Activation & Bulk Onboarding

1. **OneDrive Vault Folder Bulk Import**
   - Allow pointing **Sources → Firm Vault** at a local or OneDrive folder (e.g. `<OneDrive>\DNK Work\Firm Vault\`) containing company profile docs: PEC certificate, NTN/STRN, provincial tax registrations (PRA/SRB/KPRA), audited financial statements, past-project completion certificates, and key staff CVs.
   - Batch-ingest documents through `vaultCardExtractor.ts` into a single **Review & Confirm** queue with duplicate card detection (`vaultCardMergeRepo.ts`), avoiding slow one-by-one uploads.

2. **Vault Readiness Checklist (`VaultTab.tsx`)**
   - Display a clear readiness meter across 5 pillars:
     1. Company profile (name, NTN, address, bank/signatory basics)
     2. Statutory registrations & expiry dates (PEC, PRA/SRB/KPRA, SECP)
     3. Audited financials & annual turnover history
     4. Past project credentials (client, value, sector, completion year)
     5. Key personnel CVs
   - Highlight missing or expired pillars so the operator knows exactly what is needed for accurate eligibility checks and future Proposal Studio drafts.

---

## Part 1B — Automated RFP Eligibility & JV Qualification Gate

### Why
In Pakistani procurement, a tender can match your sector (`fit_score >= 60`) yet fail on a knockout clause buried on page 47 (e.g., PEC C-2 minimum, PKR 200M average turnover, provincial registration, or JV prohibition). Checking this automatically turns Firm Vault into a fast Go/No-Go gate.

### Workflow
1. **Trigger**
   - Automatically queued by the background worker for open high-fit tenders (`fit_score >= 60`, aligned with `feat/fit-engine`) once clean RFP text (`>= 400` chars after `tenderSourceFilter.ts`) is available.
   - Also triggerable manually via **Check eligibility** in the tender Detail pane.

2. **Clause Extraction (Page-Cited)**
   - Read page-tagged RFP text (`(file p.N)` from `tenderChatCorpus.ts`) using Claude Haiku (with DeepSeek backup).
   - Extract structured knockout requirements:
     - Required registrations & PEC category / specialization codes
     - Minimum average annual turnover & financial standing
     - Similar-project count & minimum project value thresholds
     - Bid security % / amount & validity
     - JV / consortium rules (allowed, max partners, lead-partner share)
     - Local office / provincial registration requirements
   - Every extracted clause stores its exact `(file p.N)` source citation.

3. **Matching Against All Firm Vault Entities (Lead + JV Partners)**
   - Evaluate extracted clauses against **all companies** and **verified `knowledge_cards`** in `firmVaultRepo.ts` (including automatic expiry checks on `statutory_proof` cards).
   - Determine whether the Lead company qualifies solo, qualifies by pairing with an existing JV partner in Firm Vault, or hits a hard knockout gap.

4. **Verdict & UI**
   - Persist `eligibility_report` (new `PRAGMA user_version` migration) on `tenders`.
   - Surface one clear verdict badge on Inbox/Review rows and the Detail header:
     - **Eligible (Solo)**
     - **Eligible with JV (`<partner>`)**
     - **Knockout gap** *(e.g. "Needs PEC C-2; Vault holds C-4 — RFP p. 18")*
   - Expandable clause-by-clause breakdown in Detail Overview showing matched Vault cards and exact RFP page citations.
   - Reuse the stored `eligibility_report` inside `gapAnalyzer.ts` and Proposal Studio so analysis is never duplicated.

### Planned Touchpoints
- **Schema:** `PRAGMA user_version` migration adding `eligibility_report` (and `eligibility_status`, `eligibility_checked_at`) to `tenders`.
- **Domain & Services:** `src/server/domain/eligibilityGate.ts`, `src/server/services/eligibilityService.ts`, `src/server/services/vaultBulkImport.ts`, plus background worker integration in `schedulerTasks.ts` / `backgroundTasksService.ts`.
- **Routes:** `POST /api/tenders/:id/eligibility`, `POST /api/vault/import-folder`, `GET /api/vault/readiness`.
- **Client:** Verdict badge + cited breakdown in `TenderRow.tsx` / `DetailOverview.tsx`, and Bulk Import + Readiness Checklist in `VaultTab.tsx`.
- **Tests:** unit tests for deterministic registration/expiry/JV matching, DB migration/repo tests, API route tests, and UI tests.
- **Docs:** `docs/02`, `docs/03`, `docs/04`, `docs/08`, `docs/10`, `docs/12`, `docs/14`.
