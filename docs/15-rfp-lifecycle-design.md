# 15. RFP Lifecycle, Firm Vault & Proposal Studio — Design Specification

**Status:** `IMPLEMENTED (Phases 5a–5d + Upgrade 2.3)` · **Last updated:** 2026-12-13 · **Backlog entry:** Completed Workstream 5 in [`14-active-backlog.md`](./14-active-backlog.md)

This document is the design reference for expanding Tender Tracker from discovery and tracking into the complete RFP lifecycle (**Search → Triage → Evaluate → Create Proposal → Submit → Award**). It records operator decisions, scope boundaries, data model, generation rules, and acceptance criteria. Phases 5a–5d (plus Upgrade 2.3 bulk Vault extraction & post-award learning loop) are **implemented and verified**.

> [!NOTE]
> Scope expansion updates were synchronized across [`01-overview.md`](./01-overview.md), [`06-pipeline-and-workflow.md`](./06-pipeline-and-workflow.md), and [`12-decisions-and-changelog.md`](./12-decisions-and-changelog.md). [`13-north-star-quality-standard.md`](./13-north-star-quality-standard.md) remains governed by explicit operator decisions.

---

## 1. Operator Decisions (Locked 2026-11-23)

| #   | Topic                        | Decision                                                                                                                                                                                                                                               |
| --- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D1  | Text AI provider             | DeepSeek (`deepseek-chat`) via one OpenAI-compatible client (`base_url`, `model`, `api_key`). Every AI call carries a privacy class (`public_tender` or `firm_private`) so firm data can be routed to a different provider later without code changes. |
| D2  | RFP-prescribed forms         | Forms and formats already present in the RFP / EOI / PQ are detected and incorporated **as-is** into proposal documents. House templates are used only where the RFP prescribes nothing.                                                               |
| D3  | Financial proposal           | In scope as **structure and guidance only**: cost heads, quantities from the RFP, formulas, and filling guidance. The operator enters all rates and figures.                                                                                           |
| D4  | Output language              | English only.                                                                                                                                                                                                                                          |
| D5  | Revision workflow            | The operator revises in **Microsoft Word**. The app never edits a file the operator is revising.                                                                                                                                                       |
| D6  | Financial output format      | Excel (`.xlsx`), formatted for A4 printing.                                                                                                                                                                                                            |
| D7  | Letterheads                  | Operator supplies a Word letterhead per company; generated documents use it as the base.                                                                                                                                                               |
| D8  | Signatures & stamps          | Never embedded. Every signature/stamp location is a visible placeholder for manual signing.                                                                                                                                                            |
| D9  | Bidding entities             | Multiple companies supported; each bid selects one Lead Bidder and optional JV / Consortium partners.                                                                                                                                                  |
| D10 | Volume                       | About 5 bids per month; 1–5 past proposals kept as reference documents.                                                                                                                                                                                |
| D11 | Memory & Performance Profile | Generous local headroom: system can allocate up to 2 GB RAM for in-memory processing, vectorized dot-product ranking, multi-page PDF rendering, and document compilation to guarantee snappy desktop UI responsiveness without external daemons.       |

---

## 2. Scope Boundaries (Anti-Bloat)

**In scope:** Firm Vault, multi-company / JV selection, RFP forms inventory, 4 standard Word packs, financial Excel framework, custom outline-first documents, versioning with Word hand-off, submitted-bid snapshot.

**Explicitly out of scope:**

1. In-browser rich-text or Word-clone editor (Word is the editor).
2. Filling financial rates, prices, or totals.
3. Automated bid submission (unchanged Non-Goal).
4. Embedding signature or stamp images.
5. Non-English output.
6. Background or automatic proposal generation; every generation is an explicit operator click.
7. External vector databases or cloud storage.
8. Multi-user collaboration or approval workflows (single-operator system).

**UI placement rules:**

- Inbox stays a triage surface only (Track / Watch for extension / Pass / BidBrief).
- The **Proposal Studio** appears on tracked bids (`Under Review`, `Planned`, `Preparing Bid`, `Submitted`, `Won`, and `Lost`) as a section of the tender detail pane.
- The **Firm Vault** has its own sidebar entry (code in `src/client/components/sources/`, beside Portals, Keywords and Settings & data). The original design placed it as a tab of one Sources screen; UI/UX Phase 2 split that screen into separate sidebar entries.

---

## 3. Lifecycle Mapping

| Stage                  | Status                         | Proposal Studio capability                                                                                                                                                      |
| ---------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Search & Ingest     | `New Opportunity`              | Discovery pipeline + Sentinel-style "Paste Link" single opportunity extraction in `AddTenderModal`                                                                              |
| 2. Triage & Watch      | `New Opportunity` / `Watching` | None (Workstream 2)                                                                                                                                                             |
| 3. Evaluate & Clarify  | `Under Review`                 | Bid Team selection, RFP Forms Inventory, **Compliance Gap Analyzer** (interactive on-screen gap cards + `gap_report`), Pack 1 (Go/No-Go & Compliance), Pack 2 (Pre-Bid Queries) |
| 4. Create Proposal     | `Preparing Bid`                | Pack 3 (Technical Proposal), Pack 4 (Submission & Declarations), Financial Framework (`.xlsx`), Custom Documents                                                                |
| 5. Submit              | `Submitted`                    | Submitted snapshot (frozen final files) and post-bid clarification letters via Custom Documents                                                                                 |
| 6. Award & Post-Mortem | `Won` / `Lost` / `Passed`      | Win/loss reason note; optional promotion of reviewed content into Vault cards                                                                                                   |

Stages 5–6 deliberately reuse existing mechanisms (snapshot + Custom Documents + notes) instead of adding new modules.

---

## 4. Firm Vault (Hybrid Knowledge Model)

The Firm Vault combines **Sentinel-style overlapping text chunking** for narrative text with **typed Knowledge Cards** for exact numerical/statutory facts.

### 4.1 Layer 1 — Reference Documents

- Uploaded PDF / DOCX files stored under `data/firm-vault/<company>/` (git-ignored), each tagged with a company and a document kind: `past_proposal`, `company_profile`, `cv`, `work_order_or_certificate`, `statutory_certificate`, `letterhead`, `other`.
- Text is extracted with the existing extractor (`src/server/services/documentExtractor.ts`); Word heading structure is preserved so past proposals can be addressed by section.
- Given the expected volume (1–5 past proposals), past proposals remain reference documents. They are used for structure, voice, and methodology sections; they are not exhaustively converted into cards.

### 4.2 Layer 2A — Verified facts (Exact Facts)

Facts that must be exact are held as typed, schema-validated cards. Cards are created by a single structured AI extraction pass on upload (or entered manually) and are **unusable until the operator marks them `verified`**.

| Card type            | Required fields                                                                                                                                                   | Primary use                            |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `project_credential` | company, project title, client, sector, contract value (PKR), start/end dates, role (Lead / JV Partner / Sub-contractor), deliverables summary, evidence document | Experience tables, compliance evidence |
| `personnel_cv`       | company, full name, proposed role, highest degree, total and sector experience (years), certifications, key projects, bio summary                                 | Key-expert scoring, team composition   |
| `statutory_proof`    | company, credential type (NTN, GST/PST/SRB/KPRA, SECP, PEC, PSEB, audited accounts, bank certificate, ISO, other), reference number, valid until, summary metric  | Knock-out checks, declarations         |
| `methodology_block`  | company, section title, domain tag, body (split strictly on Heading 1 / Heading 2 boundaries)                                                                     | Approach & methodology drafting        |
| `boilerplate_block`  | company, block type (company background, organisation, quality policy, safeguarding / HSE), body                                                                  | Executive summary, firm background     |

**Card rules:**

1. **Verification gate:** only `verified` cards feed generation.
2. **Deduplication:** the same project or person extracted from several documents is proposed as a merge (same client + similar title + overlapping dates, or same full name); the operator confirms.
3. **Expiry:** `statutory_proof` cards with `valid_until` within 30 days raise a Vault warning; expired cards are flagged in every compliance table that uses them.
4. **Retrieval:** deterministic filters first (company in bid team, sector, minimum value, recency window from the RFP).

### 4.3 Layer 2B — Narrative Text Chunks (Methodologies & Boilerplate RAG)

- Narrative documents (past proposals, technical methodologies, company profiles) are also partitioned into overlapping chunks (1,500 characters, 150-character overlap) stored in SQLite with local 384-D `all-MiniLM-L6-v2` embeddings (`src/server/domain/embeddingService.ts`).
- With up to 2 GB RAM headroom allocated, dot-product cosine similarity rankings against thousands of chunks execute in-memory in under 15ms. Top-k narrative chunks are retrieved to ground Section 4 (Approach & Methodology) and the Compliance Gap Analyzer without requiring external vector databases.

### 4.4 Company Registry

Each company profile holds: legal name, short name, NTN, sales-tax registrations, SECP number, PEC / PSEB registrations, annual turnover (PKR), authorised signatory name and designation, registered address, letterhead document, and logo.

---

## 5. Bid Team (Lead + JV)

- Selected per tracked tender: one **Lead Bidder** and zero or more **JV / Consortium partners**, each with an optional role/share note.
- **Pooling with attribution:** experience and CV cards from all members are pooled; every row is tagged `[Lead: <ShortName>]` or `[JV Partner: <ShortName>]`.
- **Per-member statutory checks:** NTN, active-taxpayer status, and non-blacklisting are checked for every member.
- **Document adaptation:** cover pages read _"Submitted by <Lead> in Joint Venture / Consortium with <Partner(s)>"_; Pack 4 adds a JV intent letter and lead-member authorisation plus a non-blacklisting undertaking per member.
- The Lead Bidder's letterhead and logo are used for all generated documents.

---

## 6. RFP Prescribed Forms Inventory

Run on demand when a tender enters `Under Review` (or manually re-run after a corrigendum).

1. **Detection (deterministic first):** scan extracted tender documents page by page for form headings and references: `Form`, `Annex` / `Annexure`, `Appendix`, `Schedule`, `TECH-n`, `FIN-n`, `Bid Form`, `Bid Submission Form`, `Affidavit`, `Undertaking`, `Format of CV`, `Bill of Quantities`, `Standard Forms`, and the RFP table of contents.
2. **Confirmation:** one structured AI pass confirms the list, assigns each form a code, title, source document, page range, and target pack (technical, financial, declarations).
3. **Fidelity class per form:**
   - `exact` — source is DOCX; form text, tables, and numbering are carried over unchanged.
   - `rebuilt` — source is a digital PDF; text and table structure reproduced faithfully, layout approximated.
   - `manual` — source is scanned or unreadable; listed with page reference for the operator to attach manually.
4. **Operator review:** the inventory is shown as a checklist (include / skip / mark manual) before any pack is generated.
5. **Precedence rule:** where an RFP form exists for a section, the generator fills that form's fields and structure and does not substitute house wording. The original wording of statements, declarations, and undertakings is never paraphrased.

---

## 7. Output Catalog

| Output                             | Format                       | Stage             | Contents                                                                                                                                                                                                                                                             |
| ---------------------------------- | ---------------------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Compliance Gap Report              | On-screen interactive + JSON | Under Review      | Zero-shot compliance auditor checking RFP text against firm credentials; outputs validated array of `{"area", "description"}` gap cards in the tender detail pane and saves to `tenders.gap_report`                                                                  |
| Pack 1 — Go/No-Go & Compliance     | `.docx`                      | Under Review      | Bid brief (scope, key dates, bidding procedure, bid security, risks, recommendation); mandatory knock-out table per bid-team member with evidence and annex references; technical evaluation criteria mapped to available evidence and gaps                          |
| Pack 2 — Pre-Bid Queries Letter    | `.docx`                      | Under Review      | Letter to the procurement committee; table: Sr. # · RFP section / page / clause · existing text · clarification or amendment requested (contradictions, restrictive criteria, ambiguous specifications)                                                              |
| Pack 3 — Technical Proposal Draft  | `.docx`                      | Preparing Bid     | RFP technical forms (per §6) or house structure: cover, submission letter, executive summary, understanding of assignment, approach & methodology, work plan & deliverables schedule, team composition, relevant experience, QA & risk                               |
| Pack 4 — Submission & Declarations | `.docx`                      | Preparing Bid     | RFP declaration forms or house versions: non-blacklisting (per member), bid validity & conflict of interest, signatory / JV authorisation, financial bid cover letter, envelope labels, submission checklist (envelope method, bid security form, deadline, address) |
| Financial Framework                | `.xlsx`                      | Preparing Bid     | See §8                                                                                                                                                                                                                                                               |
| Custom Document                    | `.docx`                      | Any tracked stage | Outline-first builder (§9)                                                                                                                                                                                                                                           |

**Fact-Lock rule (all outputs):** registration numbers, project facts, values, and qualifications come only from verified cards and company profiles. Any requirement without evidence produces a highlighted `[ACTION REQUIRED: …]` callout instead of invented content.

---

## 8. Financial Framework Workbook (`.xlsx`)

**Purpose:** give the operator a correct, print-ready cost structure derived from the RFP; all rates and figures are entered by the operator.

**Sheets:**

1. **Guide** — how to complete each sheet, RFP-specific financial instructions (currency, tax inclusion, validity, evaluation method such as QCBS / least cost), and a checklist of the RFP's financial forms.
2. **Summary** — totals linked by formula to all cost sheets; tax lines driven by input cells.
3. **Remuneration** — one row per key / non-key expert from the bid team (role, person-months, rate input, amount formula).
4. **Reimbursables** — standard heads (travel, accommodation, DSA, communication, printing, venue / training logistics, equipment) filtered to what the ToR implies.
5. **BOQ** — items and quantities copied from the RFP BOQ when present (rate cells blank, amount formulas set).
6. **RFP Financial Forms** — reproduced per §6 fidelity rules.

**Rules:**

- Rate and price cells are empty, visually marked as input cells; tax rates are input cells with a "verify current rate" note (never assumed).
- **A4 print standard:** paper size A4, orientation per sheet (BOQ and Remuneration landscape), fit to one page wide, repeated header rows, defined print area, header with Lead Bidder name and tender reference, footer with page X of Y, gridlines hidden, PKR number format, consistent fonts matching the Word packs.

---

## 9. Custom Document Builder (Outline-First)

1. **Choose preset and sources:** preset (Formal Letter, Technical Section / Report, Tabular Matrix / Work Plan, Legal Agreement / JV MoU) and which tender documents, cards, and reference documents to ground on.
2. **Approve outline:** the AI proposes sections with a one-line guideline each; the operator edits, reorders, adds, or removes sections.
3. **Generate:** content is produced as structured blocks (heading, paragraph, bullet list, table, callout) and compiled to `.docx` on the Lead Bidder letterhead.

---

## 10. Versioning, Word Hand-Off & Regeneration

Designed around decision D5: **the operator's Word file is the master once revision starts.**

### 10.1 File roles

| Role               | Naming                                                    | Mutability                                  |
| ------------------ | --------------------------------------------------------- | ------------------------------------------- |
| Generated version  | `{PORTAL}_{Ref}_{DocType}-v{K}.docx` / `.xlsx`            | Immutable; never overwritten                |
| Working copy       | `{PORTAL}_{Ref}_{DocType}-WORKING.docx` / `.xlsx`         | Edited only by the operator in Word / Excel |
| Section redraft    | `{PORTAL}_{Ref}_{DocType}-v{K}-Section-{Name}.docx`       | Immutable snippet for copy-paste            |
| Submitted snapshot | `submitted/` folder inside the tender's dossier directory | Frozen; exempt from retention and slimming  |

### 10.2 Flow

1. **Generate** → creates `v{K}` and stores its structured sections plus an input snapshot (cards used, tender document hashes, forms inventory, outline, model, prompt version).
2. **Start revising in Word** → copies the chosen version to the working copy and opens it locally in Word. From then on the app only reads the working copy's last-modified time ("last edited in Word 2 h ago").
3. **Regenerate** → always creates `v{K+1}`; it never touches the working copy. The operator decides whether to adopt it.
4. **Section redraft** → regenerates one section (optionally with an instruction) as a small standalone `.docx` to paste into the working copy. This avoids whole-document regeneration after manual edits.
5. **Stale flags** → when a corrigendum arrives, a deadline changes, the bid team changes, or a card used by a version is edited, affected versions and working copies show _"Stale: <reason>"_. Nothing regenerates automatically.
6. **Submit** → moving the tender to `Submitted` copies the current working copies (or latest versions where no working copy exists) into the submitted snapshot with SHA-256 hashes recorded.

### 10.3 Retention

Keep the latest 3 generated versions per document type; working copies and submitted snapshots are never purged automatically.

---

## 11. Document Formatting Standard

- **Base:** the Lead Bidder's Word letterhead (header/footer, logo, address block preserved); house styles are applied to the body only. Without a letterhead, a neutral house header/footer is used.
- **Page:** A4; margins 1 inch top / bottom / right and 1.15 inch left (binding).
- **Typography:** Calibri; cover title 22 pt bold; Heading 1 14 pt bold with bottom rule; Heading 2 12 pt bold; body 10.5 pt, 1.15 line spacing, 6 pt after; real Word heading styles so the operator can insert a table of contents.
- **Tables:** full width, dark header row with bold white 10 pt text, light zebra rows, thin light-grey borders, comfortable cell padding, header row repeated across pages.
- **Footer:** "Confidential — Prepared for <Procuring Agency>" and page X of Y (unless overridden by the letterhead).
- **Callouts:** `[ACTION REQUIRED: …]` and signature / stamp placeholders use a consistent highlighted style that is easy to find with Word's search.

---

## 12. Data, Privacy & Operations

**Implemented SQLite tables & columns (migrations `v8`–`v10` in `src/server/db/schema.ts`):**
`companies`, `knowledge_base_items`, `knowledge_base_chunks`, `knowledge_cards`, `tender_bid_teams`, `rfp_forms`, `proposal_drafts`, `proposal_snapshots`, and `tenders.gap_report`.

**Privacy:**

- Every AI call is tagged `public_tender` or `firm_private`; `firm_private` work runs only on Claude, with Claude-only backups, and never falls back to Gemini.
- Firm content is never written to logs (`SEC-4`); only IDs, counts, and durations are logged.
- `data/firm-vault/` and `data/proposals/` are git-ignored.

**Backups:** the daily SQLite WAL backup (`backupDatabase` in `src/server/db/repositories/backupRepo.ts`, surfaced in `storage` / `backups` endpoints) preserves all Vault cards, RAG chunks, forms, drafts, and submitted snapshot records with 15-day retention alongside on-disk Vault & Proposal assets (`FIRM_VAULT_DIR`, `PROPOSALS_DIR`).

**Memory & Processing Headroom:**

- The Node.js application process runs locally with up to 2 GB RAM headroom allocated for in-memory operations, ensuring fast and snappy UI responsiveness.
- Vector dot-product scoring across thousands of 384-D chunk embeddings executes completely in-memory in Node.js (<15ms), avoiding external vector daemons (ChromaDB) while preserving the clean, single-file SQLite backup architecture.
- Multi-page PDF text extraction and rasterization operate within this 2 GB budget without swapping or process termination.

**AI cost control:** generation and card-extraction calls count against the dedicated daily text budget in `src/server/services/ingestBudget.ts` (`ingest_ai_text_calls_per_day`), preventing runaway retries.

---

## 13. Delivery Phases & Acceptance Criteria

Prerequisite: Workstream 3 (Hybrid AI engine) complete.

| Phase                          | Scope                                                                                                                                                                                                                                                                                                                          | Acceptance criteria                                                                                                                                                                       | Status      |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| 5a — Foundation & Gap Analysis | Company registry, letterhead upload, Vault reference documents, Knowledge Cards with verification / dedup / expiry, narrative chunk embeddings in SQLite (up to 2 GB RAM headroom), bid team selector, privacy tagging, and interactive Compliance Gap Analyzer (`src/server/services/gapAnalyzer.ts` + `tenders.gap_report`). | Cards unusable until verified; duplicate detection & expiry warnings verified; gap analysis renders interactive risk cards.                                                               | Implemented |
| 5b — Evaluate                  | RFP Forms Inventory (`src/server/services/rfpFormsDetector.ts`), Pack 1, Pack 2, versioning (generate / `-WORKING.docx` copy / stale flags).                                                                                                                                                                                   | Forms detected with page ranges; Pack 1 rows cite verified cards or action callouts; regenerating never overwrites a `-WORKING.docx` copy.                                                | Implemented |
| 5c — Propose                   | Pack 3, Pack 4, A4 Excel Financial Framework, section redraft, submitted snapshot, plus Upgrade 2.3 bulk card extraction & post-award Vault promotion (`src/server/services/vaultCardExtractor.ts`).                                                                                                                           | Letterhead `.docx` and A4 `.xlsx` generation (`src/server/services/proposalGenerator.ts`); JV attribution preserved; zero pre-filled rate cells; SHA-256 snapshots frozen on `Submitted`. | Implemented |
| 5d — Custom                    | Outline-first Custom Document Builder.                                                                                                                                                                                                                                                                                         | Outline must be approved before generation; output uses letterhead and formatting standard.                                                                                               | Implemented |

Each phase shipped with automated tests mirroring the `src/` layout and synchronized documentation per the `AGENTS.md` matrix.

---

## 14. Resolved Design Items (Implemented)

1. **Letterhead-Based `.docx` & A4 `.xlsx` Generation**: Implemented cleanly in `src/server/services/proposalGenerator.ts` using `docx` and the zero-dependency OOXML writer in `src/server/services/proposal/proposalXlsx.ts` with safe `-WORKING.docx` copies that generated packs never overwrite.
2. **Financial Framework Cost Heads**: Implemented as structured summary, pricing schedule, and reimbursable sheets with guidance/formulas and empty operator rate cells.
3. **Acceptance Fixtures & Verification**: Proven offline across `tests/unit/firm-vault-and-gaps.test.ts`, `tests/unit/proposal-studio.test.ts`, `tests/unit/vault-card-extractor.test.ts`, `tests/api/routes.test.ts`, and `tests/ui/vault-and-proposal-studio.test.tsx`.
