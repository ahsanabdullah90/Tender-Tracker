# 06. Bid Pipeline & Opportunity Lifecycle

## Opportunity Lifecycle Stages

Every scraped tender moves through a deterministic, auditable state machine governed by the eight defined `TENDER_STATUSES` (`src/shared/types.ts`):

```mermaid
stateDiagram-v2
    [*] --> NewOpportunity: Crawler matches keyword track

    NewOpportunity --> Watching: Operator clicks "Watch for extension"
    Watching --> NewOpportunity: Operator stops watching
    Watching --> UnderReview: Operator clicks "Track this bid"
    Watching --> Passed: 7 days past closing date with no extension issued

    NewOpportunity --> UnderReview: Operator reviews in Inbox & clicks "Track this bid"
    NewOpportunity --> Passed: Operator passes (archived)

    UnderReview --> PreparingBid: Bid team assigned & specs validated
    UnderReview --> Passed: Operator disqualifies opportunity

    PreparingBid --> Submitted: Bid proposal submitted before deadline
    PreparingBid --> Passed: Cancelled / Non-responsive

    Submitted --> Won: Contract awarded
    Submitted --> Lost: Awarded to competitor (counts towards win rate)
    Submitted --> Passed: Withdrawn / rejected before evaluation

    Passed --> UnderReview: Operator reopens archived bid
    Won --> [*]
    Lost --> [*]
```

---

## Ingestion Status Lifecycle (`ingestion_status`)

Before a tender reaches the active pipeline, its intake is governed by `ingestion_status` (`src/server/db/schema.ts`):

```mermaid
stateDiagram-v2
    [*] --> Discovery: Scraped from Portal Listing

    Discovery --> Staging: Matches active track + undated + has candidate documents
    Discovery --> Ready: Matches active track + dated (docs queued) or no docs
    Discovery --> AwaitingScope: Generic title + no track match + has candidate documents
    Discovery --> [*]: No track match + no documents (discarded)

    Staging --> Ready: Upfront verification passes (or 20s budget expires & queued)
    Staging --> DeletedTenders: Extracted deadline in the past (Rule B6)

    AwaitingScope --> Ready: Background worker reads documents & matches active track
    AwaitingScope --> DeletedTenders: Background worker reads documents & no track matches
    AwaitingScope --> DeletedTenders: Unresolved after 3 days (Retention sweep)

    Ready --> FailedVerification: Permanent payload corruption or verification error
    FailedVerification --> Ready: Operator manually edits/re-verifies details
```

### Ingestion Status Rules & Invariants

1. **`staging`**:
   - Temporary holding status during upfront document downloading and deadline verification (max 20-second budget per tender).
   - Rows in `staging` are strictly hidden from the Inbox, Pipeline, and KPIs.
   - If upfront verification completes or times out, the row transitions to `ready` (with remaining documents deferred to `document_ingest_jobs`).
   - If the server process terminates mid-fetch, the retention daemon (`retention.ts`) automatically auto-releases any `staging` row older than 60 minutes to `ready` (`RET-8`).
2. **`awaiting_scope`**:
   - Used for notices with generic non-informative titles (e.g., _"Tender Notice"_, _"Corrigendum"_, _"Notice Inviting Tender"_) whose listing text matches no active domain track, but which contain attached PDF/Word documents.
   - Held invisibly while the background queue worker reads up to 2 documents via `applyDocumentScopeToTracks` (`MATCH-2`).
   - If document text matches a track, the row transitions to `ready` and surfaces in the Inbox.
   - If document text confirms no track match, the row is deleted with `reason = 'no-track-match'` and suppressed, unless the operator has opened, bookmarked, noted or tracked it; then it stays in the Inbox (`MATCH-6`). The removed listing keeps its title and reason on the **Filtered out** list (`MATCH-7`).
   - Any `awaiting_scope` record unresolved after 3 days is permanently purged by retention (`MATCH-4`).
3. **`ready`**:
   - The canonical visible status for all verified opportunities. Only tenders with `ingestion_status = 'ready'` appear in the Inbox and Pipeline.
4. **`failed_verification`**:
   - Retained for rare unrecoverable document payload corruptions or operator-quarantined notices.
5. **Re-scan Immutability**:
   - When a crawler re-visits an already-stored tender, it takes the **Re-scan Path**. An existing tender **NEVER** transitions back to `staging` or `awaiting_scope` (`ID-2`, `ID-3`).

### Stage Definitions

1. **`New Opportunity` (Inbox)**:
   Default stage for incoming tenders discovered by the scraper that matched at least one active domain track. The tender remains in the Inbox until the operator takes action.
2. **`Watching` (Hold / Extension Watch)**:
   Tenders with tight submission deadlines (e.g., $\le 5$ days) held in an Inbox sub-lane while monitoring for deadline extension notices or newspaper corrigenda. Retained for 7 days post-closing. If an extension arrives, marked amended (`has_corrigendum = 1, viewed = 0`) and surfaced in the notification bell and on Today; if no extension is issued within 7 days post-deadline, retired to `Passed` with reason `"No extension issued"`.
3. **`Under Review` (Pipeline)**:
   The operator has flagged the tender as commercially viable. The technical specifications, eligibility criteria, and delivery dates are undergoing evaluation.
4. **`Planned` (Pipeline)**:
   Decided to bid and scheduled, but proposal work has not started. Matches the `Planned` OneDrive stage folder.
5. **`Preparing Bid` (Pipeline)**:
   Active proposal drafting stage: procuring bid bonds, preparing technical envelopes, costing bill of quantities (BOQ), and completing compliance sheets.
6. **`Submitted` (Pipeline)**:
   The bid has been formally delivered (physically by courier or electronically via e-Procurement / EPMS). The tender awaits opening and technical evaluation.
7. **`Won` (Pipeline)**:
   Contract awarded to Ahsan Abdullah / operating entity. Successfully closed opportunity.
8. **`Lost` (Pipeline outcome)**:
   The bid was submitted but awarded to someone else. Shown with `Won` in the board's **Closed** column and kept as history like `Won` (never slimmed or purged by retention). Win rate is `Won / (Won + Lost)`; it shows a dash until at least one bid is decided.
9. **`Passed` (Archive)**:
   Tenders we chose not to bid on: disqualified, unviable, or cancelled by the procuring authority. Passed tenders are not bids, so they do not count towards win rate. Passed records are excluded from active board views but preserved with notes for historical intelligence.

---

## Kanban Board & Gantt Timeline Views

The **Pipeline** screen offers two complementary perspectives:

### 1. Board View (Kanban)

Displays active bids organized into columns by stage:

- **Elapsed Progress Bar**: Shows visual indicator of time elapsed between notice publication and closing deadline. Changes to a red danger bar when deadline is within 24 hours.
- **Corrigendum Badge**: "Change waiting in Alerts" marks tenders with a change waiting in **Alerts**.
- **Instant Actions**: One-click centred detail popup, stage progression, bookmarking, and notes entry.
- **Moving Cards**: Drag and drop between columns (Won, Lost and Cancelled are separate drop areas inside **Closed**; dropping on **Passed and archived** passes), a **Move to…** menu on each card, and Alt+Left/Right on a focused card. Every move offers **Undo**; Lost and Pass confirm first.

### 2. Gantt Timeline View

Plots tenders along a 5-, 8- or 12-week horizon (switcher in the header, remembered in `localStorage` `tt_gantt_weeks`) starting from the current Monday in PKT:

- **Closing Date Diamond**: Plots closing deadline directly against the time axis.
- **Result Expected Interval**: Displays projected milestone bar from notice discovery to anticipated award date (`result_expected_date`). A calendar icon at the end of each open row sets or changes that date inline; decided bids (Won, Lost) have none.
- **Vertical "Today" Line**: Real-time current day marker in Pakistan Standard Time.

---

## Corrigenda Detection, Provenance Badges & Operator Review Flags

When government agencies issue amendments or when documents are read during ingestion:

1. **Deadline Provenance Badges (`deadlineProvenance` in `src/client/components/inbox/detailHelpers.ts`)**:
   - Every tender card and detail panel in both the **Inbox** and **Pipeline** surfaces where its closing deadline came from:
     - `Verified from corrigendum` (`corrigendum_doc`)
     - `Verified from tender document` (`primary_doc`)
     - `Portal listing date` (`html_row` / `html_detail`)
     - `No deadline · Portal HTML only` (undated listing with no documents)
     - `Fetching documents in the background…` (`doc_fetch_status = 'pending'`)
2. **Corrigenda Extension Logging**:
   - When a later deadline is discovered on a re-scan or in a corrigendum document, a pending alert is written to `corrigendum_logs` and `has_corrigendum` is set to `1`; the deadline changes only when the operator accepts it in Alerts. A corrigendum document's other changes (bid opening, pre-bid meeting, bid security, other revisions) join the same alert (`services/corrigendumAlerts.ts`). A primary document's later date is still applied at once and logged as an alert to confirm.
3. **Operator Review Flags (`needs_review = 1`)**:
   - When a corrigendum or re-scan moves a deadline to an earlier calendar day (`deadline_moved_earlier`), cancels a tender (`corrigendum_cancelled`) or suggests an uncertain past deadline (`uncertain_past_deadline`), the tender is flagged with `needs_review = 1`.
   - Flagged tenders sort to the top of both the **Inbox** and their **Pipeline** stage column, display a red `Check change` chip (the word "Review" is kept for the AI fit Review tab), and are protected from automatic retention expiry until the operator clicks **Confirm** (`PATCH /api/tenders/:id/review`) or **Pass** / **Pass as cancelled**.

---

## Ingestion Order, Deduplication & Pipeline Safety Invariants

### 1. Re-scan Identity Path & Two-Phase Statutory Priority (`src/server/scrapers/crawlerEngine.ts`, `ingestPipeline.ts`, `ingest/ingestRescan.ts`)

Multi-portal scans enforce **Two-Phase Scan Execution** (`isStatutoryPortal`): Phase 1 completes all 7 Federal & Provincial statutory boards (`epms_ppra`, `punjab_eproc`, `sppra`, `bppra`, `kppra`, `gilgit`, `ajk_ppra`) before Phase 2 scans individual agency portals, ensuring canonical statutory cards are indexed first. Whenever a crawler visits a portal:

1. It calculates the deterministic `tenderId`.
2. It checks if the tender already exists in SQLite:
   - If it exists: It takes the **Re-scan Path**. It NEVER switches the row to `staging`, NEVER deletes the row, and NEVER overwrites pipeline statuses (`Watching`, `Under Review`, `Planned`, `Preparing Bid`, `Submitted`, `Won`, `Lost`, `Passed`) or operator `status_notes`.
   - Deadline updates are evaluated exclusively by `applyRescannedDeadline` (`src/server/scrapers/ingest/ingestRescan.ts`):
     - Extended deadline (later PKT day) → keeps `closing_date`, sets `has_corrigendum = 1`, and writes a pending `deadline_extension` alert that changes the deadline only when accepted (`proposeLaterDeadline`; not repeated for a date already proposed or rejected).
     - Earlier deadline (earlier PKT day) → preserves current deadline, sets `needs_review = 1` with reason `deadline_moved_earlier`.
     - Same calendar day → no deadline change.
   - Newly discovered document links (excluding URLs already cached in `cached_dossiers`) are appended to `attachment_urls` and queued for download; dedicated detail pages (`epms_ppra` and `fde`) with no cached documents queue a `DETAIL_DISCOVER_LABEL` discovery job.

### 2. Automatic Document Fetching & Queue Priority Tiers (`src/server/db/repositories/ingestJobsRepo.ts` & `src/server/runtime/ingestWorker.ts`)

- **Non-Blocking Scan Intake**: Only undated matched notices (`!closingDate`) block during the crawl (`staging`) to verify Rule `B6`. Dated tenders insert immediately as `ready` with their documents queued so scans never stall on large PDF batches.
- **Strict Priority Order (`claimDueJobs`)**:
  1. **Tier 0**: Bookmarked or actively tracked `ready` tenders (`Pipeline` stages or `is_bookmarked = 1`).
  2. **Tier 1**: Open `ready` Inbox tenders ordered by **soonest open closing deadline** (`closing_date ASC`), then per-document priority (`corrigendum` $\rightarrow$ `primary`/URLs containing `BiddingDocuments` $\rightarrow$ `other`).
  3. **Tier 2**: Hidden `awaiting_scope` listings awaiting track classification.
- **Fast Post-Scan Drain & Smart Throttle (`drainDocumentQueue`)**: Runs automatically as soon as any crawl finishes (plus 4s after startup following `releaseExpiredLeases()`, and every 2 minutes), processing up to 3 distinct tenders concurrently (sequential within each tender) across 12-job batches with local-only digital extraction (`allowAiCrossCheck: false`) until all visible `ready` Inbox/Pipeline documents are cached, broadcasting live `doc_queue_progress` and `documents_updated` SSE frames, then letting remaining `awaiting_scope` jobs trickle gently in the background.
- **On-View Auto-Fetch**: Opening a tender in the Inbox/Pipeline detail pane with `0` saved documents and a fetchable attachment or detail page automatically calls `POST /api/tenders/:id/fetch-documents` (`forceRefresh: false`) so urgent tenders appear immediately even before the background queue reaches them.
- **Unified Canonical Naming & Heading Reclassification (`dossierStore.ts` & `documentExtractor.ts`)**: Every portal download, background fetch, and manual upload uses the hash-free naming rule `{PORTAL}_{Ref_or_Title}_{DocType}-{N}{-vK}.{ext}` (`saveTenderDocument`, `generateCanonicalFilename`), infers initial document type from URL segments (`/BiddingDocuments/`, `/BOQManual/`, `/Tenders/`), upgrades `docType` and renames the file on disk via `renameDossierToCanonical` when PDF heading text identifies a `corrigendum`, `boq`, `rfp`, `tor`, or `bidding-document`, and supports startup migration (`migrateDossierFilenames`, `reclassifyExistingDossiersFromText`) plus `recheckEarlierDeadlineReviewTenders`.

### 3. "Hold for Scope" (`awaiting_scope` in `src/server/scrapers/ingest/ingestScope.ts`, called from `ingestPipeline.ts`)

- Listings whose listing title/text matches no active domain track, but which contain document candidates and have a generic title (`isGenericListing`, e.g. _"Tender Notice"_ or _"Corrigendum"_ with attached PDFs), are inserted as `ingestion_status = 'awaiting_scope'` (hidden from Inbox, Pipeline, and KPIs). An unmatched listing with a specific title only goes on the **Filtered out** list: its documents could never add a track, so nothing is held or downloaded, and a re-scan queues no new documents for one already held.
- The background worker reads up to 2 documents using `applyDocumentScopeToTracks`.
- If the document text matches a track and the listing names no line of work (`isGenericListing` in `trackMatcher.ts`: fewer than three words beyond tender boilerplate such as "Tender Notice", "General Works" or a code), the status is promoted to `'ready'` (appearing in the Inbox). A listing that does name its work never gains a track from its documents, whose boilerplate and BOQs mention incidental items ("solar" street lights, "curriculum" vitae).
- If no track matches, the tender is deleted with `reason = 'no-track-match'` and suppressed (never one the operator opened, bookmarked, noted or tracked: `MATCH-6`). Every removal is logged with its title in `data/logs/removed-tenders.log`. Unresolved `awaiting_scope` rows older than 3 days are cleaned up by retention.
- **Filtered out list (`MATCH-7`)**: every listing kept out of the Inbox by the keyword rules is recorded in `filtered_tenders` with a reason: a listing with no documents (`no_keyword`, or `ignore_word` when a wanted word matched but an ignore word stopped it), a held listing, one whose documents did not match (`documents_no_match`) or could not be read in 3 days (`documents_unread`), and a tender hidden by a keyword change (`keywords_changed`). Listings already closed or too old are not recorded. **Bring back** (`restoreFilteredTender`) returns one to the Inbox for good; saving a keyword group returns every open filtered listing that now matches (`returnMatchingFilteredTenders`), with no new scan. Rows expire 7 days after closing, or after 90 days when undated.
- **Keyword group rules (`MATCH-9`)**: wanted words are looked for in the title, description, reference and documents (documents only for a listing that names no work), never the buyer name, and never right after "non-" ("non-consultancy services"); a group's buyers list looks only at the buyer name; an "only together with" list must also match in the listing or buyer name (document text never satisfies it); ignore words are exact phrases in the title only, and a starred always-keep word beats every ignore word (so a solar tender stays even if "medical" is in its title). A match on similarity alone also needs the "only together with" list and no ignore word in the title. Groups can also use the shared common ignore list. Matching forgives common spelling variants (`src/shared/keywordVariants.ts`: upgradation, solarisation, solariazation, maintainance, const., M & R, rehab, photo voltaic, elearning) and word order in plain phrases, while phrases with a joining word (of, for, and) keep their order.
- **Keyword changes (`MATCH-8`)**: every save, delete and common ignore list change is previewed first (how many Inbox tenders would leave or come back), recorded in `keyword_changes` and can be undone from **Recent changes** or the toast.
- **AI fit check (`MATCH-10`)**: `runTenderFitCheck` (after each scan, shortly after start-up and from the 30-minute scheduler tick) scores every unscored open `New Opportunity`, then every unscored open Filtered out listing, 0-100 on the `tender_fit` AI (recommended Claude Haiku, backup DeepSeek Flash), 25 per call. Calls that would go to DeepSeek wait for its off-peak hours (`planFitCall`); a failed Claude batch in DeepSeek's peak hours waits for an off-peak run. Each is sent as labelled fields (title, organisation, detected type, location, value, one cleaned scope sentence) with the operator's line-of-work text, group names, the titles in the Pipeline and of recent Track and Pass choices, and the names of the operator's own bid folders. A score of 60 or more belongs in the Inbox. Below that, a keyword-matched tender moves to the Inbox's **Review** list (never to Filtered out), while a Filtered out listing comes back to Review from 40 and stays filtered below it; keyword changes do not remove a tender the check brought back. Tenders the operator has acted on are never moved, and groups built only on buyer names and always-keep words stay in the Inbox. Until scored, a tender shows in the Inbox as **AI check pending**. A failed reply moves nothing and pauses the check for 2 hours. An unreadable reply (cut off, not JSON) is logged, asked again once in pieces of up to 8, and any piece still unreadable waits for a later run; the check pauses only when two batches in a row cannot be read at all.

### 4. Deduplication & Provenance Rules (`src/server/services/deduplicator.ts`)

- **Tier 1 (Strict Reference)**: Match on `reference_norm`. Requires corroborating signals (organization similarity $\ge 0.5$, title similarity $\ge 0.5$, or closing dates within 1.5 days) unless the reference is long and structured ($\ge 12$ chars with $\ge 2$ segments).
- **Tier 2 (Title Dice Similarity & Undated-vs-Dated Matching)**: Evaluated only against different portals (own portal is strictly excluded from duplicate candidate search). Same-date-status matches require Dice $\ge 0.85$ within 1.5 days (or undated recent). Mixed undated-vs-dated cross-portal candidates (`findDedupCandidates` in `tendersRepo.ts`) match strictly when `Dice >= 0.90` with `orgSim >= 0.50`, or `Dice >= 0.94` regardless of `orgSim`, provided `!titlesAreDistinguishable`. Both matched and pre-hold (`awaiting_scope`) paths run duplicate detection before creating new rows so agency listings merge cleanly under `secondary_sources`. The `titlesAreDistinguishable` check prevents merging distinct procurement packages that differ by 1–2 key nouns (e.g., "Laptops" vs "Printers" or distinct lots).
- **Secondary Sources**: The tender's own originating portal is never recorded under `secondary_sources`. Secondary source entries are unique by `direct_url`.

### 5. Slimming, Suppression & Ageing Invariants (`src/server/services/retention.ts`)

- **Slimming Passed Tenders**: Dossiers are purged from disk 2 minutes after a tender enters `Passed`. Tenders passed directly from Inbox have descriptions cleared while retaining `status_notes`. Tenders that have ever been in the Pipeline (`pipeline_audit_logs`) preserve their description, full history, and corrigenda permanently.
- **Suppression Expiry**: Undated suppressions expire after 120 days. Auto-expired suppressions are automatically lifted if a subsequent scan finds a new future closing date. User suppressions (`reason = 'user'`) are permanent.
- **Undated Ageing Limit**: Standardized to **90 days** (`UNDATED_MAX_AGE_DAYS = 90`) across ingest, retention, and Inbox UI. Publication dates inferred from upload folder paths (`publish_date_source = 'upload_folder'`) are not used to age a stored tender (discovery timestamp `created_at` is used instead); only an unmatched listing about to be held for its documents is skipped when that folder date is more than twice the limit (`UPLOAD_FOLDER_HOLD_MAX_AGE_DAYS`, 180 days), since none of its documents has been read yet. A failed hold is recorded on the Filtered out list instead of stopping the scan.
