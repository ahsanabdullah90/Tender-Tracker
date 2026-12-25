# 04. API Reference

**Contents**

- [Error Responses & Runtime Validation](#error-responses--runtime-validation)
- [1. Tenders & Pipeline Management](#1-tenders--pipeline-management)
- [2. Hybrid AI Engines (Gemini Vision & DeepSeek Text)](#2-hybrid-ai-engines-gemini-vision--deepseek-text)
- [3. Alerts, Corrigenda & Amendments](#3-alerts-corrigenda--amendments)
- [4. Portals, Health & Authentication](#4-portals-health--authentication)
- [5. Crawling & Scanning](#5-crawling--scanning)
- [6. Domain Tracks & Keywords](#6-domain-tracks--keywords)
- [7. Storage, Dossiers & Backups](#7-storage-dossiers--backups)

All backend routes are mounted under the `/api` prefix via `src/server/routes/index.ts` and organized into seven domain route controllers under `src/server/routes/` (mount points: `/tenders`, `/portals`, `/tracks`, `/kpis`, `/corrigenda`, `/scan`, `/vault`, `/proposals`, and the system routes at the API root):

- `tenders.routes.ts` (the document and AI endpoints `POST /:id/analyze`, `POST /:id/refresh`, `POST /:id/fetch-documents`, `PATCH /:id/review`, `POST /:id/retry-documents` and `POST /:id/attachments` are registered from `tenderDocumentRoutes.ts`, in the same order)
- `portals.routes.ts`
- `tracks.routes.ts` (also exports the small `/kpis` and `/corrigenda` routers)
- `scan.routes.ts`
- `firmVault.routes.ts`
- `proposals.routes.ts`
- `system.routes.ts` (backup, digest, and export endpoints are registered from `systemBackupRoutes.ts`, `systemDigestRoutes.ts`, and `systemExportRoutes.ts`)

The server responds with `application/json` unless streaming files or Server-Sent Events.

**Same-origin loopback only (`SEC-6`).** Every request, including the SPA, `GET /api/backups/:filename/download` and the Firm Vault downloads, first passes `localOriginGuard` (`src/server/routes/localOriginGuard.ts`). It returns `403 FORBIDDEN` when the `Host` header is not `localhost`, `127.0.0.1` or `[::1]` (plus any `TT_ALLOWED_HOSTS`), when an `Origin` header differs from the console's own origin, or when `Sec-Fetch-Site` is `cross-site` or `same-site`. Local tools such as `curl` that send no browser headers keep working. There is no login: this is a single-operator console, and the guard is what stops other websites and other localhost ports from driving the API or downloading backups.

---

## Error Responses & Runtime Validation

- **Uniform Error Payload Envelope (`src/server/routes/httpErrors.ts`)**:
  All structured API errors conform to `ApiErrorEnvelope`:
  ```json
  {
    "success": false,
    "error": "Status is required",
    "message": "Status is required",
    "code": "VALIDATION_ERROR",
    "details": [{ "field": "status", "message": "Status is required" }]
  }
  ```
  - `details` (`FieldValidationIssue[]`) is included when field-level validation issues exist and omitted otherwise.
  - **`ApiErrorCode` Values**:
    - `VALIDATION_ERROR` (`400`): Request body or query schema validation failure (`AppHttpError.validation`).
    - `BAD_REQUEST` (`400` / `413`): Invalid request parameters, malformed JSON (`SyntaxError` / `entity.parse.failed` $\rightarrow$ `400 "Invalid JSON request body"`), or oversized request payload (`413` / `entity.too.large` $\rightarrow$ `413 "Request payload exceeds limit"`).
    - `FORBIDDEN` (`403`): Authorization or disabled-endpoint rejection (e.g., `POST /api/system/shutdown`).
    - `NOT_FOUND` (`404`): Missing tender, portal, log file, or unknown `/api/*` endpoint.
    - `UNPROCESSABLE_ENTITY` (`422`): Syntactically valid input whose content cannot be extracted/processed (e.g., `/api/ai/extract-file`).
    - `SERVICE_UNAVAILABLE` (`503`): Required runtime handler unavailable (e.g., shutdown handler unregistered).
    - `PROFILE_REQUIRED` / `PROFILE_UNKNOWN` (`400`): The profile of a request (P-2a). Every `/api` request is run for the profile named in the `X-Profile-Id` header (the client sends it from P-3). Unknown id: `PROFILE_UNKNOWN`. No header: Profile 1 while only one profile exists, else `PROFILE_REQUIRED` (PR-6). Exempt, because they hold nothing per profile: `/api/health`, `/api/profiles*`, `/api/scan/status`, `/api/scan/start`, `/api/scan/stream` (an EventSource cannot send headers), `/api/dossiers/*`, `/api/backups*`, `/api/sync/*`, `/api/system/logs*`, `/api/system/shutdown`, `/api/system/digest` (the tray shows every profile, naming each tender's profile once there are two or more) and `/api/system/network*`. Links the browser opens by itself (the calendar export, proposal draft downloads and snippets) name their profile as `?profile=<id>` instead; the header wins when both are given. Scans, document-queue drains and workers started from a request run with no profile (`runWithoutProfile`), never the request's.
    - `INTERNAL_ERROR` (`500`): Unexpected runtime or I/O failure.
- **Zero-Dependency Schema Validation & Centralized Error Middleware (`src/server/routes/validation.ts`, `routeUtils.ts`)**:
  - Composable `v.*` builders (`v.string`, `v.nonEmptyString`, `v.boolean`, `v.queryBoolean`, `v.number`, `v.oneOf`, `v.array`, `v.externalHttpUrl`, `v.isoOrParsableDate`, `v.optional`, `v.nullable`, `v.nullish`, `v.object`, `v.anyObject`) validate plain objects, strip unknown keys, reject stringified JSON booleans (`"false"`), guard numeric coercion (`NaN`/`Infinity`/empty strings), and enforce `SEC-5` SSRF checks via `validateExternalHttpUrl`.
  - Express middlewares `validateBody(schema)` (storing sanitized input on `res.locals.validatedBody` and `req.body`) and `validateQuery(schema)` (storing parsed query values on `res.locals.validatedQuery` without mutating `req.query`) forward failures to Express `errorHandler` via `AppHttpError.validation`, accessed inside handlers via `getValidatedBody` and `getValidatedQuery`.
- **Intentional Non-Envelope Domain Outcomes**:
  - **HTTP `200 OK` `{ success: false, message? }` domain results**: `POST /api/portals/:portalId/heal` (when auto-discovery finds no valid tender listing page), and `POST /api/portals/:portalId/credentials` (when automated portal login authentication rejects the credentials).
  - **Plain-text file-serving guard (`GET /api/dossiers/:tenderId/:filename`)**: Returns plain-text `400` (`Invalid dossier path`) on path-traversal rejections and `404` (`Dossier file not found on disk`) when the cached file is absent.

---

## 1. Tenders & Pipeline Management

### `GET /api/tenders`

Returns a list of all active opportunities.

- **Query Parameters**:
  - `status` _(optional)_: Filter by pipeline status (`New Opportunity`, `Watching`, `Under Review`, `Planned`, `Preparing Bid`, `Submitted`, `Won`, `Lost`, `Passed`, or comma-separated list e.g. `New Opportunity,Watching`).
  - `track` _(optional)_: Filter by matched domain track.
  - `portal` / `portalId` _(optional)_: Filter by originating portal identifier (`epms_ppra`, `punjab_eproc`, etc.).
  - `search` _(optional)_: matched in SQL by FTS5 prefix (title, organization, reference number, portal, description and extracted PDF/DOCX text) or a substring of the short fields; when that finds fewer than 5 tenders, a semantic check on title and organization adds close matches.
  - `bookmarkedOnly` _(optional, `true`\|`false`)_: Filter starred items.
  - `corrigendumOnly` _(optional, `true`\|`false`)_: Filter tenders with active unacknowledged amendments.
  - `unreadOnly` _(optional, `true`\|`false`)_: Filter unviewed opportunities.
  - `excludeExpired` _(optional, `true`\|`false`)_: Exclude tenders whose closing deadline is already in the past. _(Note: the Inbox's **Closing within 3 days** filter evaluates `closing_date` client-side, using the same 72-hour window as the `closingSoon` KPI.)_
  - `limit` _(optional, 1-1000)_: Return at most this many tenders (the command palette sends `5`).
  - `fields` _(optional, `full`\|`summary`)_: `summary` leaves out `bid_brief`, `structured_summary` and `gap_report` (`null`); `GET /api/tenders/:id` returns them. Today, Pipeline and the Inbox ask for `summary` and load the full tender when one is opened. The semantic fallback of `q` reads at most the 1000 newest unmatched rows.
- **Response**: `200 OK` array of tender objects (including parsed `bid_brief` when structured Go/No-Go brief fields are available, plus live per-tender queue job counts `doc_jobs_pending`, `doc_jobs_processing`, `doc_jobs_done`, `doc_jobs_failed`). Each carries the AI fit fields `fit_score`, `fit_reason`, `fit_sector`, `fit_work_type`, `fit_checked_at`, `fit_review` and `fit_rescued` (`MATCH-10`); Review tenders are included, and the Inbox splits them into its own tab.

### `GET /api/tenders/portal-summary`

Returns grouped non-expired active tender counts per portal (`getPortalTenderSummary()`).

- **Response**: `200 OK` array of `{ portal_id, portal_name, count }`.

### `GET /api/tenders/:id`

Retrieves a single tender by its unique identifier, whatever its pipeline stage or ingestion status (the client's stand-alone tender panel uses it for Agency History links and command palette results).

- **Response**: `200 OK` or `404 Not Found`.

### `GET /api/tenders/:id/agency-history`

Upgrade 5.2 agency intelligence from `getAgencyHistorySummary(organization, excludeTenderId)`. Prior tenders are grouped by `normalizeAgencyName`, looked up through the `agency_names` table (case, punctuation, `&`/`and`, a leading "The" and parenthesised acronyms ignored, so "Higher Education Commission (HEC)" matches "The Higher Education Commission"); staging / awaiting-scope rows and the tender itself are excluded.

- **Response**: `200 OK` with `{ organization, normalizedName, totalTenders, corrigendumCount, corrigendumRate (0..1), avgLeadTimeDays (publication — or first-seen when the publish date is missing or only an upload-folder bound — to closing, 1 decimal; null when no tender has both dates), outcomes: { "<pipeline status>": count, ... }, recent: [{ id, title, reference_no, pipeline_status, closing_date, has_corrigendum }] }` (`recent` is newest first by closing date or first-seen time, capped at 10), or `404 Not Found` (`code: "NOT_FOUND"`).

### `DELETE /api/tenders/:id`

Deletes a single tender record and adds it to `deleted_tenders` with `reason = 'user'` so future crawls do not re-import it. For `Under Review`, `Planned` and `Preparing Bid` the reason is also kept as a `drop` row in `triage_decisions`.

- **Request Body** _(optional for `New Opportunity` / `Watching` / `Under Review` / `Planned` / `Preparing Bid` / `Passed`; **required** for `Submitted`, `Won`, and `Lost`)_:
  ```json
  {
    "reason": "Duplicate record"
  }
  ```
  - `reason` _(string, trimmed, max 500 chars)_: recorded as the trailing column in `data/logs/removed-tenders.log`. Omitting or sending an empty `reason` for a `Submitted`, `Won`, or `Lost` bid returns `400 VALIDATION_ERROR`.
- **Response**: `200 OK` (`{"success": true, "deleted": 1, "id": "..."}`), `400 Bad Request`, or `404 Not Found`.

### `POST /api/tenders/extract-url`

SSRF-guarded single-opportunity extraction ("Paste Link"). Validates an external HTTP(S) URL (`SEC-5` via `validateExternalHttpUrl`), fetches the page HTML, rejects 404/removed pages, strips boilerplate tags, and extracts structured opportunity fields (`title`, `organization`, `referenceNo`, `closingDate`, `estimatedValue`, `summaryScope`, `bidBrief`, `attachmentUrls`) via the AI chosen for Tender Summary (Auto: DeepSeek, then OpenAI-compatible, then Gemini) and deterministic regex patterns.

- **Request Body**: `{"url": "https://example.org/tenders/rfp-notice"}`
- **Response**: `200 OK` (`{"success": true, "extracted": {...}}`), `400 Bad Request` (invalid/private URL), or `422 Unprocessable Entity` (404/unreadable page).

### `POST /api/tenders`

Creates a manual tender entry with automatic domain track matching and optional file attachment. Enforces `SEC-5` external HTTP(S) (or `'#'`) validation on `direct_url` and requires any non-empty `closing_date` to parse to a valid PKT deadline (`400 VALIDATION_ERROR` if unparseable).

- **Request Body**:
  ```json
  {
    "title": "Supply of IT Equipment",
    "organization": "National University of Technology",
    "reference_no": "NUTECH-2026-IT",
    "portal_name": "Newspaper Notice",
    "direct_url": "https://example.com/notice",
    "closing_date": "2026-11-20 14:00",
    "estimated_value": "PKR 15,000,000",
    "location": "Islamabad",
    "description": "Procurement of laptops, switches, and interactive displays.",
    "fileBase64": "data:image/jpeg;base64,...",
    "filename": "clipping.jpeg",
    "mimeType": "image/jpeg"
  }
  ```
  The file may also be sent as an `attachment` object (`{ "base64Data", "filename", "label", "mimeType" }`), which takes precedence over the flat `fileBase64` / `filename` / `mimeType` fields.
- **Response**: `201 Created` (`{"success": true, "tender": {...}}`).

### `PATCH /api/tenders/:id`

Updates editable fields on a tender record. Validates `direct_url` (`SEC-5` external HTTP(S) or `'#'`) and requires any non-empty `closing_date` to parse to a valid PKT deadline (`400 VALIDATION_ERROR` if unparseable).

- **Request Body**:
  ```json
  {
    "title": "Updated Tender Title",
    "organization": "Updated Org",
    "reference_no": "REF-001",
    "closing_date": "2026-12-01",
    "estimated_value": "PKR 25,000,000",
    "location": "Lahore",
    "description": "Updated scope details."
  }
  ```
- **Response**: `200 OK` (`{"success": true, "tender": {...}}`).

### `PATCH /api/tenders/:id/status`

Updates the pipeline status of a tender.

- **Request Body**:
  ```json
  {
    "status": "Under Review",
    "notes": "Reviewed specifications; viable commercial opportunity."
  }
  ```
- **Validation**: Must be one of the ten valid `TENDER_STATUSES` (board names in brackets, matching the OneDrive stage folders):
  - `New Opportunity`
  - `Watching`
  - `Under Review` (To Be Decided)
  - `Planned`
  - `Preparing Bid` (In Progress)
  - `Submitted`
  - `Won` (Closed)
  - `Lost` (Closed; submitted, not awarded; counts towards win rate)
  - `Cancelled` (Closed; the client cancelled the tender; not counted in win rate)
  - `Passed` (chose not to bid)
- **Response**: `200 OK` (`{"success": true, "status": "...", "status_notes": "..."}`) or `400 Bad Request` (`Submitted`, `Won`, `Lost` and `Cancelled` bids cannot be moved to `Passed` and return `400 BAD_REQUEST`; use `DELETE /api/tenders/:id` with a `reason` instead).
- **Optional Inbox & Pass context**: `source` (`inbox`, `dashboard`, `top_picks` or `bulk`; default `inbox`), `priority_score` (0-100), `was_top_pick` (boolean), and `pass_reason` (trimmed string up to 500 chars; when moving to `Passed` without an explicit `notes` body, appends `Passed reason: <pass_reason>` to `status_notes` without overwriting existing notes and records it in `pipeline_audit_logs.notes`). An invalid value is a `400`.
- **Optional `outcome_details`**: the scores and winner (fields under `PUT /api/tenders/:id/outcome` below), saved in `bid_outcomes` for the active profile when the new status is `Won`, `Lost` or `Cancelled`. Without it, details already saved for the same result are kept.
- **Side effects**: when OneDrive bid folders are on, the bid's folder follows the new stage in the background (a `Passed` status here is the operator's explicit Pass and sends the folder to the Recycle Bin) (see the bid folder endpoints below); a folder problem never fails this request. An Inbox Track, Pass, Watch or restore, and a tracked tender moved to `Passed` (`drop`), is also written to `triage_decisions` (`triageDecisionsRepo.ts`) with a snapshot of the tender; a logging failure is reported and never fails the request.

### OneDrive bid folders: `GET /api/tenders/bid-folders`, `PUT /api/tenders/bid-folders/settings`, `POST /api/tenders/bid-folders/sync`, `POST /api/tenders/bid-folders/browse`, `POST /api/tenders/bid-folders/open-root`, `POST /api/tenders/bid-folders/create-stage-folders`

Tracked bids (Under Review, Planned, In Progress, Submitted) get a folder in the matching stage folder (To Be Decided, Planned, In Progress, Submitted; Won, Lost and Cancelled map to Closed, New Opportunity and Watching to To Be Decided; a past deadline never moves a folder; an old `Applied` stage folder is read as Submitted until renamed and the app never creates one) with documents in `01 Tender Documents`. A stage change through `PATCH /:id/status` moves the folder; a sweep that finds a folder moved on OneDrive sets the bid's stage to match (audit note `Moved on OneDrive`; Closed is never guessed, a folder is never moved out of Closed, and a bid folder is never renamed: when the target stage already has a folder of that name it stays put and the bid says why). Only an explicit Pass (`PATCH /:id/status` to `Passed`) or `DELETE /:id` sends a folder to the Recycle Bin (`services/bidFolderSync.ts`, `services/bidFolderStageSync.ts`, rules in `docs/10`).

- `GET` returns `{settings: {enabled, root, rootExists, missingStageFolders}, folders, pending, errors: [BidFolderStatus], misplaced, duplicates}` (`errors` holds `error` and `mismatch` statuses; `misplaced` lists app folders not directly inside a stage folder and `duplicates` folders carrying a tender id another folder also carries, each `{path, name, tenderId}`).
- `PUT …/settings` body `{enabled?, root?, confirmOtherPc?}`; returns the same summary and starts a sweep when enabled. Turning bid folders on while the OneDrive sync snapshot shows them running on another PC returns `409` `{code: 'BID_FOLDERS_ON_OTHER_PC', message, hostname}` unless `confirmOtherPc: true`.
- `POST …/sync` runs a sweep now and returns `{checked, errors, ...summary}`. A sweep never removes a folder.
- `POST …/browse` opens the native Windows folder picker (`System.Windows.Forms.FolderBrowserDialog`) and returns `{path, cancelled, unsupported?}` (non-Windows hosts return `{path: null, cancelled: true, unsupported: true}`).
- `POST …/open-root` opens **only the currently saved** Opportunities folder in File Explorer (never accepts a path from the request body) and returns `{success: true, path}` (`404` when the saved folder does not exist on disk).
- `POST …/create-stage-folders` creates any missing fixed stage folders (`To Be Decided`, `Planned`, `In Progress`, `Submitted`, `Closed`; an existing `Applied` counts as `Submitted`) inside the currently saved Opportunities folder on explicit operator click and returns `{created, ...summary}` (`404` when the saved folder does not exist on disk).

### `GET /api/tenders/:id/bid-folder`, `POST /api/tenders/:id/bid-folder`, `POST /api/tenders/:id/bid-folder/link`, `GET /api/tenders/:id/bid-folder/candidates`, `POST /api/tenders/:id/bid-folder/open`

One folder holds one opportunity: its marker lists every portal listing (`listings`, marker version 2; version 1 markers read as one listing). Before making a folder, a listing with the same normalised reference (a short reference only from the same organisation), or one of whose documents is already copied into a folder, joins that folder instead (`services/bidFolderListings.ts`; a document copied into two folders is a standard form and proves nothing). Pass or Delete of one listing of a shared folder only removes its listing; the folder goes to the Recycle Bin with the last listing.

Per-bid folder: `GET` returns `{tenderId, state: 'none'|'ok'|'pending'|'error'|'mismatch'|'disabled', path, message, updatedAt, ownFiles?, sharedWith?, suggestion?}` (`ownFiles`: files outside `01 Tender Documents`, shown in the Pass dialog; `sharedWith`: other listings in the folder; `suggestion`: `{path, name}` of another folder already holding one of this bid's documents); `POST` makes the folder now (bids tracked before the feature); `/link` body `{path, copyDocuments?, replaceCurrent?}` links a folder inside the root: a hand-made folder gets the marker, another bid's folder gets this listing added; files already in its `01 Tender Documents` count as copied, and `copyDocuments: false` also counts today's documents as handled, so only later ones are copied. With `replaceCurrent: true` (**Use that folder**, **Use existing folder**) the bid first leaves its current folder: detached when shared, otherwise sent to the Recycle Bin, or refused when it holds the operator's own files. `400` for a folder outside the root, a bid already linked elsewhere (without `replaceCurrent`) or a refused move. `/candidates` returns `{folders: [{path, name, stage, listings: [{title, reference, portal}], suggested}]}`, suggested first (`suggested`: same organisation and the folder name ends in `(EOI)` or `(PQ)`). `/open` opens it in File Explorer (`404` without a folder). Unknown tenders return `404`.

### Filtered out list: `GET /api/tenders/filtered`, `POST /api/tenders/filtered/restore`

Scanned listings the keyword rules kept out of the Inbox (`MATCH-7`, table `filtered_tenders`).

- `GET` query: `search` (title, buyer or reference), `portal` (portal id), `reason` (`no_keyword` | `ignore_word` | `documents_no_match` | `documents_unread` | `keywords_changed`, else `400`), `wantedOnly=true`, `limit` (default 50, at most 200), `offset`. Returns `{items: [FilteredTender], total, summary: {total, hadWantedWord, portals: [{portal_id, portal_name, count}]}}`, rows that had a wanted word first, then by AI fit score, then newest. Each row carries `fit_score`, `fit_reason`, `fit_sector` and `fit_work_type`. `total` follows the filters; `summary` is the whole list.
- `POST …/restore` body `{ids: string[]}` (at most 200; ids not on the list are skipped) brings each listing back as a `New Opportunity`, queues its documents, lifts a `no-track-match` suppression and sets `tenders.restored_at`, so it is never filtered out again (`MATCH-6`). Returns `{success: true, restored: [Tender], suggestions: [FilteredRecoverySuggestion]}` where each suggestion names any blocking ignore word, best-matching active keyword group, and up to 6 candidate phrases (`positive` or `always_keep`).

### `POST /api/tenders/:id/fit-keep`

**Move to Inbox** on a Review tender (`MATCH-10`): clears `fit_review`, sets `restored_at` so it is not moved or filtered out again, and logs a `keep` decision. A tender that is not in Review is left as it is. Returns `{success: true, tender}`; `404` for an unknown id.

### RFP eligibility and JV gate: `POST /api/tenders/:id/eligibility`

- Body `{refresh?: boolean}`. Reads the tender's RFP knockout clauses with the `eligibility_check` AI (page-tagged text from the saved documents; falls back to the tender's bid brief when no AI is connected or the AI cannot read it), matches them against every company and verified Vault card (solo, then JV pairs) and saves the result on the tender. A tender that already holds clauses from the AI is only re-matched against the current Vault (no AI call) unless `refresh` is `true`. Returns `{success: true, eligibility_report, tender}`, where the report is `{generated_at, model, verdict: eligible_solo|eligible_jv|knockout_gap|unclear, summary, lead, partner, clauses: [{kind, requirement, citation, status: met|met_with_jv|gap|check, by, evidence, note}], rules}`. `404` for an unknown id; `422 UNPROCESSABLE_ENTITY` when the tender has no readable text and no brief. The list `GET /api/tenders` carries only `eligibility_status` and `eligibility_checked_at`; the full report comes with `GET /api/tenders/:id`.

### Tender document chat: `GET /api/tenders/:id/chat`, `POST /api/tenders/:id/chat`, `DELETE /api/tenders/:id/chat`

- `GET` returns `{messages: TenderChatMessage[], hasDocuments}`, oldest first. Each message is `{id, tender_id, question, answer, citations: [{file, page}], model, prompt_tokens, cache_hit_tokens, completion_tokens, mode: 'full'|'retrieval', created_at}`.
- `POST` body `{question}` (1–2,000 characters after trimming) answers from the tender's documents on the `tender_chat` AI, saves and returns `{message}`. Each question is sent alone (no earlier chat) with the documents as the cached prompt prefix; packs above about 90,000 tokens send only the 20 most relevant pages. It spends one call from the daily AI text budget. Errors: `400` invalid question, `404` unknown tender, `409` no readable documents, feature off or no Claude/DeepSeek key, `429` daily AI budget used up, `502` the AI gave no answer.
- `DELETE` clears the saved chat and returns `{success: true, deleted}`; the documents and corpus stay.

### `PATCH /api/tenders/:id/notes`

Saves operator notes on a specific tender.

- **Request Body**: `{"notes": "Follow up with procurement officer."}`
- **Response**: `200 OK`; `404` for an unknown tender.

### `GET /api/tenders/:id/outcome`, `PUT /api/tenders/:id/outcome`

The active profile's result of a bid (EX-1b).

- **Request Body** (`PUT`): `technical_score`, `technical_max`, `financial_score`, `financial_max`, `technical_weight_pct` (0-100), `combined_score`, `combined_max` and `winner` (up to 200 chars). All are optional and all are replaced, so a missing field is cleared. A score must be between 0 and its total; one sent without a total is kept with the total `null`.
- **Response**: `200 OK` (the same fields with `outcome` and `recorded_at`; `outcome` is `null` while the bid has no result). `PUT` returns `400` for a score above its total, and unless the bid is `Won`, `Lost` or `Cancelled`; `404` for an unknown tender.

### `PATCH /api/tenders/:id/result-date`

Sets or clears the expected award announcement date.

- **Request Body**: `{"date": "2026-06-30"}` (or `null` to clear).
- **Response**: `200 OK`.

### `PATCH /api/tenders/:id/bookmark`

Toggles the starred/bookmarked state.

- **Response**: `200 OK` with updated status; `404` for an unknown tender.

### `PATCH /api/tenders/:id/viewed`

Marks the tender as viewed/read.

- **Response**: `200 OK`.

### `POST /api/tenders/:id/refresh`

Re-fetches the live portal page in real-time, extracts updated text, detects new attachments, and runs AI re-summarization if the tender-summary AI (`tender_summary`, Claude Haiku by default) is connected.

- **Response**: `200 OK` (`{"success": true, "tender": {...}, "message": "..."}`). If the documents show the deadline has passed and the tender was auto-expired: `200 OK` (`{"success": true, "expired": true, "id": "...", "message": "..."}`); the Inbox removes the row. `404` only for an unknown tender.

### `POST /api/tenders/:id/analyze`

Triggers on-demand analysis of the tender's cached documents (read locally first; Vision AI only for scans and images) or text.

- **Response**: `200 OK` (`{"success": true, "tender": {...}, "message": "Tender summarized with AI."}`), the same `expired: true` response as `/refresh`, or `400 Bad Request` if no AI is connected for `tender_summary`.

### `POST /api/tenders/:id/fetch-documents`

Downloads the tender's documents from known `attachment_urls` and/or its portal detail page, reconciles matching `document_ingest_jobs` (`status = 'done'`) and `doc_fetch_status`, and reads the downloaded files.

- **Request Body** _(optional)_:
  - `forceRefresh` _(boolean, default `true`)_: When `false`, short-circuits immediately if `cached_dossiers` is already non-empty (reconciling pending queue jobs) and deduplicates concurrent in-flight requests for the same tender (`Detail.tsx` auto-fetch on view uses `forceRefresh: false`; clicking **Fetch Documents** forces a fresh portal check).
- **Response**: `200 OK` (`{"success": true, "tender": {...}, "dossiers": [...], "newlyFetched": n}`) or `{"success": true, "expired": true, "id": "..."}` when the documents show the deadline has passed.

### `PATCH /api/tenders/:id/review`

Confirms a tender flagged for review (`needs_review = 1`, e.g. a corrigendum moved the deadline earlier). Clears the flag.

- **Body**: `{"action": "confirm"}`.
- **Response**: `200 OK` (`{"success": true, "tender": {...}}`), `400` for any other action, `404` for an unknown tender.

### `POST /api/tenders/:id/retry-documents`

Re-queues the tender's failed document downloads (fresh attempts) and runs the background worker.

- **Response**: `200 OK` (`{"success": true, "requeued": n, "tender": {...}, "message": "..."}`).

### `POST /api/tenders/retry-missing-documents`

"Retry all missing" on a portal tile (DR-4). Re-queues, with fresh attempts and due now, the documents of that portal's open tenders whose stored document state is `failed` or `retrying` (not Passed, not closed). Only the portal id is read from the request; the server picks the tenders itself.

- **Request Body**: `{"portalId": "sppra"}`.
- **Response**: `200 OK` (`{"success": true, "tenders": n, "requeued": n, "message": "..."}`); `400` without a portal id; `404` for an unknown portal.

### `POST /api/tenders/:id/attachments`

Uploads a manual file attachment (PDF, image, document) to an existing tender and optionally runs AI OCR extraction.

- **Request Body**:
  ```json
  {
    "filename": "newspaper_advert.png",
    "mimeType": "image/png",
    "base64Data": "data:image/png;base64,...",
    "label": "Tender Notice Clipping",
    "runAi": true,
    "clientDocument": true
  }
  ```
- `clientDocument` _(boolean, default `true`)_: `false` stores the file with `clientDocument: false` in `cached_dossiers`, so it is never copied into the OneDrive `01 Tender Documents` folder (the **Client's document** tick).
- **Response**: `200 OK` (`{"success": true, "tender": {...}, "attachment": {...}, "aiExtracted": true}`).

### `POST /api/tenders/:id/gaps`

Runs the Sentinel Compliance Gap Analyzer (`src/server/services/gapAnalyzer.ts`) against the tender's RFP text, BidBrief, assigned Bid Team (`tender_bid_teams`), verified Knowledge Cards, and Hybrid SQLite RAG chunks, persisting `tenders.gap_report`.

### `GET /api/tenders/:id/bid-team` & `PUT /api/tenders/:id/bid-team`

Reads or assigns the Lead Bidder and JV Partner companies (`{ members: [{ company_id, role: 'lead' | 'jv_partner' }] }`) for a tender.

### `GET/POST/DELETE /api/vault/*`

Firm Vault endpoints (`src/server/routes/firmVault.routes.ts`):

- `GET /api/vault/companies`, `POST /api/vault/companies` (accepts `firm_role`, `entity_type`, and structured `registrations` alongside legacy fields), `POST /api/vault/companies/:id/share` (body `{ profile_id }`: also use a JV partner in another profile; 404 for an own firm), `DELETE /api/vault/companies/:id` (a JV partner only unlinks from the active profile until the last profile drops it). Every Vault list and record is limited to the profile in `X-Profile-Id`: its own firms and the JV partners linked to it; another profile's firm id gives 404
- `GET /api/vault/registration-types` & `POST /api/vault/registration-types` (body `{ label }`): List and save custom registration authorities (`vault_custom_reg_types`) for reuse across Firm Vault companies.
- `GET /api/vault/documents`, `POST /api/vault/documents`, `POST /api/vault/documents/:id/extract-cards` (`firm_private` AI / deterministic unverified Knowledge Card extraction), `DELETE /api/vault/documents/:id`
- `GET /api/vault/cards`, `POST /api/vault/cards`, `PATCH /api/vault/cards/:id/verify`, `DELETE /api/vault/cards/:id`
- `GET /api/vault/cards/duplicates` (Upgrade 4.4, optional `?companyId=`): Returns `{ pairs: [{ primary, duplicate, reason, similarity }] }` from `findDuplicateKnowledgeCardGroups` — `project_credential` / `personnel_cv` cards of the same company and type with equal normalised titles (`same_title`), title Dice similarity `>= 0.80` (`similar_title`), or the same `personnel_cv` `full_name` (`same_person`). The primary is the verified card, else the one with more filled fields, else the older one.
- `POST /api/vault/cards/merge` (Upgrade 4.4): Body `{ primaryId, duplicateId }` (`v.*` validated). `mergeKnowledgeCards` runs in one `db.transaction`: empty primary fields are filled from the duplicate (primary values win), the later `valid_until` is kept, `verified` stays as on the primary, and the duplicate is deleted. Returns `{ success, card }`; `400` for missing ids, unknown cards, self-merge, different card types, or cards from different companies.
- `GET /api/vault/projects` (V1, optional `?companyId=`): Returns `{ projects }`, the confirmed projects register (`firm_projects`), newest completion first.
- `GET /api/vault/projects/suggestions` (V1, optional `?companyId=`): Returns `{ suggestions: [{ source_card_id, card_title, draft, missing }] }`, a draft record for every `project_credential` card that has no confirmed record yet. Nothing is saved; `missing` names the facts the card did not hold.
- `GET /api/vault/projects/rank/:tenderId` (V1): Returns `{ best, considered, criteria }`: the best 3 to 5 confirmed projects of the bid team (all companies when no team is set) for the tender's similar-assignment criterion (the `similar_projects` clause of its eligibility report plus the tender title), each `{ project, score, qualifies, reasons }`. `404` for an unknown tender.
- `POST /api/vault/projects` (V1): Body `{ company_id, title, client?, funder?, sector?, province?, value_pkr?, start_date?, end_date?, role?, jv_share_pct?, reference_no?, description?, certificate_item_id?, source_card_id? }` (dates `YYYY-MM-DD`). Returns `201 { success, project }`; `404` for an unknown company, `400` for a bad value, date or certificate, `409` when the source card already has a record.
- `PUT /api/vault/projects/:id` (V1): Same body without `company_id` and `source_card_id`. `DELETE /api/vault/projects/:id` removes a record.
- `GET /api/vault/facts` (EX-1a, optional `?companyId=`): the fact register of this profile's firms, each fact with its owner, unit, year, completion status, proof file title and page. `POST /api/vault/facts` (`{ company_id, fact_key, value_number?, value_text?, period_year?, period_start?, completion?, proof_item_id?, proof_page? }`): `fact_key` is one of the fixed list (`legal_form`, `registration_date`, `years_in_business`, `professional_staff`, `students_assessed`, `assessment_sittings`, `certifications_held`), which sets the unit; legal name, turnover and signatory stay on the company record. Exactly one value; a number fact also reads words such as `60 million`; a yearly fact needs `period_year`; `completion` (`completed`/`ongoing`) is required for `students_assessed` and `assessment_sittings` and ignored for every other fact; pointers such as "see annex", impossible dates, negative numbers and a value written in another unit are refused; the proof must be a Vault file of that company. 201 with the fact; `400` for a bad value, `404` for an unknown company, `409` when the company already has a value for that fact and year (and status, for the two facts that have one). `PUT /api/vault/facts/:id` (same body without `company_id`) edits it; `DELETE /api/vault/facts/:id` removes it. `GET /api/vault/facts/project-counts` (optional `?companyId=`) returns, per company, the projects with a completion certificate (`with_certificate`) and all projects (`total`), which is what similar contracts are counted from. Facts are never sent to an AI.
- `GET /api/vault/blocks` (S4): Returns `{ blocks }`, the approved text library (`content_blocks`), approved or not. `POST /api/vault/blocks` (body `{ title, body, section_type, sector?, buyer?, company_id? }`; `400` for empty text or an unknown section, `404` for an unknown company) creates unapproved text. `PUT /api/vault/blocks/:id` (same body) edits it and withdraws any approval. `POST /api/vault/blocks/:id/approve` (body `{ approved_by }`) approves it, `POST /api/vault/blocks/:id/withdraw` withdraws the approval, `DELETE /api/vault/blocks/:id` removes it. Only approved blocks are offered to proposal drafting.
- `GET /api/vault/warnings` (30-day statutory certificate expiry alerts), `GET /api/vault/expiry-warnings` _(optional `?days=60`, validated integer `1..365`)_ returning `{ warnings, expiredCount, expiringSoonCount }` for expired and soon-to-expire company registrations across `companies[].registrations`, & `POST /api/vault/search` (384-D RAG semantic chunk retrieval)
- `GET /api/vault/readiness` (Phase 1A): Returns the 5-pillar Firm Vault readiness report (`company_profile`, `statutory_registrations`, `audited_financials`, `past_projects`, `key_personnel`) plus `defaultFolder`.
- `POST /api/vault/import-folder/preview`: Accepts `{ folderPath?, companyId? }` (default folder `<OneDrive>\DNK Work\Firm Vault`; with no OneDrive and no folder typed the answer is `400` saying so) and returns the counts without reading any file or calling an AI: `supportedFiles`, `alreadyImported`, `unreadable`, `newFiles`, `willImport` (new files up to the per-run `perRunCap` of 50), `remainingAfterRun`, `totalMegabytes`, `estimatedAiCalls`, `estimatedCostUsd` (rough, small model) and `aiConnected`.
- `POST /api/vault/import-folder` (Phase 1A, F-8): Same body. Starts the import as the `vault_import` background task and returns `202 { success, job }` at once; it ingests up to 50 new supported files, extracts unverified Knowledge Cards into the Review & Confirm queue and reports duplicate card groups. A second start while one runs returns `409 IMPORT_RUNNING`; a bad folder or missing company returns `400`.
- `GET /api/vault/import-folder/status`: Returns the live `VaultImportJobState` (`status` idle, running, cancelling, done, cancelled or error; `total`, `processed`, `importedFiles`, `extractedCards`, `failedFiles`; `result` once the run ends, including `remainingFiles` and `cancelled`).
- `POST /api/vault/import-folder/cancel`: Stops the running import after the file it is on and returns `{ success, cancelled, job }` (`cancelled: false` when nothing runs).

### `/api/compliance/*` (compliance matrix, S1)

- `GET /api/compliance/tender/:tenderId`: the matrix: every saved requirement with its computed status (`auto_status`), the active profile's own status when set (`status`), the draft proposal section that answers it, the Vault evidence (verified cards and confirmed people of the bid team that match the line), a `summary`, `reading` (how many parts and pages of the RFP were read, and whether the reading was complete) and whether a draft exists. Evidence alone never gives Covered and eligibility lines are never computed as Covered. 404 for an unknown tender.
- `POST /api/compliance/tender/:tenderId/extract` (`{ force? }`): reads the RFP's requirements and evaluation criteria (with their pages, whether each criterion is counted or judged, its marking bands with their unit and any per-item rule; bands it cannot read are kept as written and shown, EX-1a) using the firm-private AI (`gap_analysis` route, Claude only) from the tender's page-tagged document text, in at most three parts. Cached per document set unless `force`; a reading that lost a part is not cached (`reading.complete` is false) so the next call tries again. A re-read keeps the lines the operator typed and any line with a status or note (marked `from_earlier` when no longer listed). Returns the matrix, or 422 when there is no document text or the AI is off, not connected or over budget.
- `POST /api/compliance/tender/:tenderId/requirements`: adds a line by hand (`text`, optional `kind`, `category`, `mandatory`, `points`); 201 with the matrix.
- `PATCH /api/compliance/requirements/:id` (`{ status_override?: covered | partial | missing | null, note?, scoring?: counted | judged | null, score_unit?, band_lines? }`; the status and note are stored for the active profile; `scoring`, `score_unit` (what the bands count) and `band_lines` (one rule per line, such as `5-10 = 3`, `PKR 50 to 100 million = 3` or `2 per contract, up to 10`; `400` naming any line that cannot be read or goes past 12 bands; "under/less than" and "over/more than" leave the number itself out) describe the RFP line itself, are marked as typed by hand (the scoring and the rules separately; clearing one releases it) and are kept when the RFP is read again, even if it words the line differently, EX-1a) and `DELETE /api/compliance/requirements/:id`: return the matrix; 404 for an unknown line.
- `GET /api/compliance/tender/:tenderId/qualify` (EX-1b): the qualify page for the active profile, worked out from the matrix lines and the records of the bid team (the Primary company when no team is set); no AI call. Returns `team`, `conditions` (mandatory eligibility lines, each `pass`, `claimed`, `fail` or `check` with the claims behind it), `criteria` (marks `strict` and `accepted`, the band reached, the next step, flags and claims), `totals` (counted, judged, not set and not worked out marks, and the judged share), `pass_mark` (read from a matrix line, else null), `pass_mark_check` (a pass line that can be read two ways), `price_lines` left out, `verdict` (`bid`, `can_pass`, `partner`, `skip`, `check` or `unknown`) with `reasons`, `needs_judged` (with `can_pass`: `needed`, `of`, `thin` over 80%), `questions` about faulty bands and `earlier_lines` left out. 404 for an unknown tender.
- `POST /api/compliance/tender/:tenderId/export`: the matrix as an Excel file (Matrix and Summary sheets) in the response; computed statuses are labelled "(auto)". When OneDrive bid folders are on, a versioned copy is also saved in the bid folder's `02 Internal Analysis` and its path is returned in the `X-Saved-To` header. 400 when there are no lines.

### `/api/marking-review/*` (marking-scheme review, S2)

- `GET /api/marking-review/tender/:tenderId`: the review state for the active profile: how many evaluation criteria with marks the RFP reading found (`criteria_count`, `criteria_marks`, from the compliance matrix), whether a technical, declarations or custom draft exists (`has_draft`), the newest saved review (`latest`: marks per criterion with where marks are lost and what to add, `total_score`, `total_max`, `draft_label`, `truncated`), `current` (false when the draft versions or the criteria changed since), and earlier reviews (`history`). 404 for an unknown tender.
- `POST /api/marking-review/tender/:tenderId/run` (`{ force? }`): scores the latest draft against the marked criteria with the firm-private AI (`gap_analysis` route, Claude only) and saves the review with the draft versions it scored. The same drafts and criteria are not scored twice unless `force`. Returns the state, or 422 when there are no marked criteria, no draft, or the AI is off, not connected, over budget or unreadable; 404 for an unknown tender.

### `/api/profiles/*` (profiles, P-3)

The path needs no profile named (it is how the browser learns which one to name); every other call names its profile with the `X-Profile-Id` header (or `?profile=<id>` for links and downloads) and with two or more profiles a call that names none is refused (`PROFILE_REQUIRED`).

- `GET /api/profiles`: `{ profiles: [{ id, name, is_default, created_at, tender_count, backfill_pending }], default_id }`.
- `GET /api/profiles/new-defaults`: what "+ Add profile" starts from: Profile 1's rules (`excludeRepairMaintenance`, `minTenderValuePkr`) and the profiles whose keyword groups can be copied (`keyword_sources`).
- `GET /api/profiles/also-in`: `{ <tender id>: [profile names] }` for tenders the active profile holds that another profile still works on (not Passed there), for the "Also in" tag.
- `POST /api/profiles` (`{ name, fit_description?, opportunities_folder?, rules?, copy_keywords_from? }`): adds a profile with its own fit description, rules, folder and optionally a copy of another profile's keyword groups. It takes no old tenders. Returns `201 { id, profiles }`; 409 for a duplicate name, 400 for a missing or too long one.
- `PATCH /api/profiles/:id` (`{ name }`): renames a profile.
- `GET /api/profiles/:id/rules`, `PUT /api/profiles/:id/rules` (`{ excludeRepairMaintenance, minTenderValuePkr }`): the profile's own M&R and minimum-value rules.
- `GET /api/profiles/:id/backfill-preview`: how many open stored tenders the profile's keyword groups match and a rough fit-check cost (`group_count`, `open_listings`, `matching_listings`, `fit_checks`, `estimated_cost_usd`); changes nothing.
- `POST /api/profiles/:id/backfill` (`{ action: "apply" | "skip" }`): `apply` takes the matching old tenders up (the operator saw the preview first) and `skip` leaves them out for now; 409 once a profile has taken them up. The keyword re-score never adds old tenders to a profile that has not said yes. Once it has, a keyword save gives the active profile its own row for each new match (never changing the shared status of a tender another profile holds), and tenders restored from the filtered list go to the active profile only.

### `/api/personnel/*` (Firm Vault personnel and RFP key positions, V2)

- `GET /api/personnel?companyId=&confirmedOnly=`: people with their degrees, years and positions held.
- `GET /api/personnel/suggestions?companyId=` (required): drafts from the company's `personnel_cv` cards that are not yet people. Nothing is saved; the operator reviews each draft and saves it with `POST /api/personnel`.
- `POST /api/personnel`: create, or update when `id` is given. Body: `company_id`, `full_name`, `degrees[]` (`{title, level?}`; a missing level is read from the text), `total_years`, `languages[]`, `availability` (`available | partly | unavailable`), `cv_item_id`, `source_card_id`, `confirmed`, `notes`, `roles[]` (`{title, organization, project, start_date, end_date}`; empty end date means current). Returns 201 on create, 200 on update, 404 for an unknown company or person.
- `POST /api/personnel/:id/confirm` (`{ confirmed }`), `DELETE /api/personnel/:id`.
- `GET` / `PUT /api/personnel/tender/:tenderId/key-positions`: the key positions the RFP asks for (`{ id, title, min_years, min_degree, field, similar_roles }`); a `PUT` saves the operator's list (`source: 'manual'`).
- `POST /api/personnel/tender/:tenderId/key-positions/extract` (`{ force? }`): reads the positions from the RFP text with the firm-private AI (`gap_analysis` route, Claude only; `source: 'ai'`). A hand-typed list is kept unless `force` is true. Returns 422 when the RFP text is missing or the AI is off or over budget.
- `GET /api/personnel/tender/:tenderId/match`: matches the bid team's confirmed people to the saved positions (minimum years, degree and similar roles); each position returns ranked candidates, the assigned person and plain gap reasons. Draft people are never matched.

### `GET/POST/PATCH /api/proposals/*`

Proposal Studio endpoints (`src/server/routes/proposals.routes.ts`):

- `GET /api/proposals/draft-counts` (`{ counts: { [tenderId]: number } }`: saved draft documents per tender, for the Proposal Studio list badges; registered before `/:tenderId`)
- `GET /api/proposals/:tenderId` (forms inventory, draft versions, submitted snapshots, plus S-4 `bidTeam`, `companies`, and non-blocking `preflight: StudioPreflightSummary`)
- `PUT /api/proposals/:tenderId/bid-team` (S-4: body `{ leadCompanyId: string | null, jvPartnerIds?: string[] }`; rejects selecting a `jv_partner` company as solo Lead Bidder with `400 VALIDATION_ERROR`, verifies company IDs exist, deduplicates `jvPartnerIds` and excludes `leadCompanyId`, persists via `setTenderBidTeam`, marks active drafts stale, and returns `{ success, bidTeam, preflight }`)
- `POST /api/proposals/:tenderId/prepare-bid` (Phase 3 one-click workspace setup: `{ force?, includeTechnicalPack? }` assigns explicit `own_primary` Vault Lead if empty (never guesses `companies[0]`, `G-13`), runs `analyzeTenderComplianceGaps`, runs hybrid AI `detectRfpPrescribedFormsWithAi`, and generates Pack 1 Go/No-Go dossier; returns `{ success, tender, forms, drafts, gapReport, steps }`)
- `POST /api/proposals/:tenderId/forms/detect` (runs deterministic + `proposal_studio` hybrid AI prescribed form detection across up to 48k RFP chars, returning `{ success, forms, mode }`) & `PATCH /api/proposals/forms/:formId` (`include` | `skip` | `manual`)
- `POST /api/proposals/:tenderId/generate` (Word packs 1–4 or A4 Excel Financial Framework grounded in shared Firm Vault + 48k RFP digest prefix; approved text-library blocks (S4) are offered first and the response adds `reusedBlocks: [{ id, title }]`)
- `POST /api/proposals/drafts/:draftId/working-copy` (creates non-overwriting `-WORKING.docx`) & `POST /api/proposals/drafts/:draftId/promote-to-vault` (`cardType: "text_block"` (S4) saves the section as unapproved text in the approved text library and returns `{ block }` instead of a card; promotes `-WORKING.docx`/`.docx` draft into an unverified `methodology_block` or `project_credential` Knowledge Card)
- `POST /api/proposals/:tenderId/custom-outline` (generates an RFP-tailored custom outline with `proposal_studio` AI or deterministic fallback, returning `{ success, draft, mode }`) & `POST /api/proposals/drafts/:draftId/approve-outline`
- `POST /api/proposals/:tenderId/redraft-section` & `GET /api/proposals/:tenderId/snippets/:filename` (redrafts a single section grounded in verified Vault cards + RAG chunks as paste-in Markdown and a standalone `.docx` snippet without altering `-WORKING.docx`)
- `GET /api/proposals/drafts/:draftId/preview?kind=docx|working|xlsx` (S-2: `{success, preview: {kind, filename, format: 'docx'|'xlsx', html?, sheets?, truncated}}`; Word text is rebuilt from headings, paragraphs, lists, tables, bold and italic only, so nothing in a file can run in the page), `POST /api/proposals/drafts/:draftId/open` and `POST …/reveal` (body `{kind?}`; open the file in Word or Excel, or show it selected in File Explorer, on the PC that runs the app), `DELETE /api/proposals/drafts/:draftId` (sends the draft's files, and unchanged copies in the OneDrive bid folder's `Proposal Drafts/`, to the Recycle Bin, then removes the draft; returns `{success, removedLocal, removedOneDrive}`). These routes take only a draft id: the file path always comes from the draft and must lie inside `data/proposals/` (`400` otherwise); `404` for an unknown draft or missing file; delete answers `409 {code: 'DRAFT_FROZEN'}` for a submitted draft or a file held by a frozen snapshot. Also `GET /api/proposals/drafts/:draftId/download?kind=docx|working|xlsx` & `POST /api/proposals/:tenderId/snapshot` (rejects empty packs with `400 Bad Request`; `submitted` drafts are immutable)

### `POST /api/tenders/clear`

Clears unreviewed opportunities or performs a full wipe (`clearAllTenders` in `systemRepo.ts`).

- **Request Body**:
  ```json
  {
    "unreviewedOnly": true
  }
  ```
  - When `unreviewedOnly: true`: Deletes every `New Opportunity` and `Passed` tender that is not bookmarked, with its saved documents, and records each as a `user` suppression so a re-scan does not bring it back. `Watching`, `Under Review`, `Planned`, `Preparing Bid`, `Submitted`, `Won`, `Lost` and all bookmarked tenders are kept.
  - When `unreviewedOnly: false` (or omitted): Deletes all tenders and empties the `deleted_tenders` suppression list, so the next scan starts from a clean slate.
- **Response**: `200 OK` with confirmation message.

### `GET /api/export/csv`

Downloads a CSV export formatted with UTF-8 BOM for Microsoft Excel, prefixing leading formula characters (`=`, `+`, `-`, `@`, `\t`, `\r`) with `'` to neutralize spreadsheet formula injection.

- **Query Parameters**:
  - `scope` _(optional)_: `'inbox'` (`New Opportunity` & `Watching`), `'pipeline'` (active bids in work), or omit/`'all'` for all.
  - `track`, `status`, `search`, `bookmarkedOnly`, `corrigendumOnly`, `unreadOnly`, `watchingOnly`.
- The CSV and calendar exports share one scope rule: the Inbox scope leaves out tenders in Review, and the Pipeline scope is every stage after the Inbox except `Passed` (so `Watching` is never in it).
- **Response**: `200 OK` with `Content-Type: text/csv; charset=utf-8`.

---

## 2. AI connections, feature routing and Vision OCR

### `GET /api/ai/status`

Returns every AI connection (`connections`, the same map as `GET /api/storage` → `ai_connections`), the per-feature choices (`toolModels`) and scanned-document readiness (`claude_vision`, `openai_vision`). Keys are only ever masked.

- **Response**: `200 OK`
  ```json
  {
    "connections": {
      "deepseek": {
        "provider": "deepseek",
        "configured": true,
        "maskedKey": "sk-1••••abcd",
        "keySource": "own",
        "model": "deepseek-flash",
        "baseUrl": "https://api.deepseek.com/v1",
        "status": "connected"
      },
      "claude": {
        "provider": "claude",
        "configured": true,
        "maskedKey": "sk-a••••4321",
        "keySource": "own",
        "model": "claude-sonnet-5-5",
        "baseUrl": "https://api.anthropic.com/v1",
        "status": "connected"
      },
      "gemini": {
        "provider": "gemini",
        "configured": false,
        "maskedKey": null,
        "keySource": null,
        "model": "",
        "baseUrl": "",
        "status": "not_connected"
      },
      "openai_compat": {
        "provider": "openai_compat",
        "configured": false,
        "maskedKey": null,
        "keySource": null,
        "model": "",
        "baseUrl": "",
        "status": "not_connected"
      }
    },
    "toolModels": { "proposal_studio": { "provider": "claude" } },
    "claude_vision": { "configured": true, "available": true },
    "openai_vision": { "configured": false, "available": false, "model": "deepseek-flash" }
  }
  ```
- `status` is `connected`, `not_connected` or `cooling_down` (resting after a rate limit or server error); `keySource` is `own` (saved in the app) or `env`.

### `POST /api/ai/connection`

Saves one connection's key, model, (OpenAI-compatible only) base URL and (Claude only) workspace ID.

- **Request Body**: `{"provider": "deepseek" | "claude" | "gemini" | "openai_compat", "apiKey": "...", "model": "...", "baseUrl": "https://openrouter.ai/api/v1", "workspaceId": "wrkspc_…"}`. All but `provider` are optional; `workspaceId` (Claude only, `wrkspc_` plus letters and digits, `""` removes it) is sent as the `anthropic-workspace-id` header to anthropic.com; `apiKey: ""` removes the saved key, `model: ""` resets the default. `baseUrl` must pass `SEC-5` and is ignored for the fixed DeepSeek and Anthropic endpoints.
- **Response**: `200 OK` (`{"success": true, "connection": {...}, "message": "Anthropic Claude connected."}`); the key itself is never returned. `400` on a malformed body, a malformed workspace ID, or an OpenAI-compatible key with no base URL.

### `POST /api/ai/tool-models`

Saves "Which AI each feature uses" (`text_ai_tool_models`), validating every `AiToolId`.

- **Request Body**: `{"toolModels": {"proposal_studio": {"provider": "claude"}, "auto_brief": {"enabled": false}}}` (`null` clears saved choices, so the recommended routing applies). Each entry is `{enabled, model, fallbackModel, fallbackProvider: deepseek|claude|gemini|openai_compat, provider: auto|deepseek|claude|gemini|openai_compat, protocol: auto|openai|anthropic}`; an explicit `provider: "auto"` is kept, `fallbackProvider` names a backup connection (firm-private features keep only `claude`), and `protocol` applies to the OpenAI-compatible connection only. The reply's `toolModels` is the routing in effect: saved choices plus `RECOMMENDED_TOOL_ROUTING` for unsaved features whose main connection has a key.
- **Response**: `200 OK` (`{"success": true, "toolModels": {...}, "message": "Feature choices saved."}`).
- Auto sends text to DeepSeek, else the OpenAI-compatible connection, then Gemini where the feature allows it; Claude runs only where chosen, except that the firm-private features (`proposal_studio`, `gap_analysis`, `vault_extract`, `vault_ocr`) run on Claude only: an entry that sets one to another `provider` or `fallbackProvider` is refused with `400 BAD_REQUEST`, and an older saved entry of that kind reads as Claude with no backup. A model ID is used only on the connection it fits (`claude-*` on Claude, `deepseek*` on DeepSeek).

### `PUT /api/ai/fit` & `POST /api/ai/fit/recheck` & `GET /api/ai/fit/disagreements` & `/api/ai/fit/suggestion`

The AI tender fit check (`MATCH-10`). `PUT` body `{profile?}`: the line-of-work text (at most 3000 characters; blank restores the built-in text). The fit check has no budget of its own; an old `monthlyCapUsd` field is ignored. `recheck` clears any failure backoff, marks every open tender and filtered-out listing for a fresh score (when `state === 'ok'`), and starts a run respecting **AI processing windows** (`always` runs immediately, `custom` runs in the chosen PKT windows, and `deepseek_offpeak` runs Claude any time while DeepSeek waits for off-peak hours). Both return the `ai_fit` object of `GET /api/storage`. `GET /api/ai/fit/disagreements` (optional `?kind=false_negative|false_positive`, `?limit=50` up to 200) compares the latest non-restore, not-undone `triage_decisions` against the fit saved with the decision (the tender's current `fit_score` for rows before `v23`) and returns `{totalEvaluated, agreed, agreementRate, falseNegatives, falsePositives, topSectors, items}`; each item has `fitChanged` (the current verdict differs from the saved one).

`GET /api/ai/fit/suggestion` returns `{suggestion}`: the weekly suggested line of work (`{text, reasons, created_at, based_on_decision_count}`) or `null`. `POST /api/ai/fit/suggestion` body `{created_at}` (**Use this**) saves that text, marks every open tender and filtered-out listing for a fresh score, starts a run and returns `ai_fit`; `404` when that suggestion is no longer pending. `POST /api/ai/fit/suggestion/dismiss` body `{created_at}` drops it and returns `{suggestion}`. A `PUT` that changes the text also drops it.

### `GET /api/ai/usage`

Returns aggregated Phase 4 AI token consumption, prefix-cache hit rates, and estimated USD spend from `ai_usage_logs` (`?days=30`, `1..365`), along with `dailySpendCapUsd`, `dailyCappedSpendUsd` (today's spend without Claude, which the cap counts), `offPeakBatchOnly`, `autoPrepareOnTrack`, `isOffPeakNow`, `processingWindowMode`, `processingWindows`, `isProcessingWindowOpen`, and `nextProcessingWindowLabel`.

### `GET /api/ai/fit-spend`

Each profile's AI fit-check spend today (Pakistan date) from `ai_usage_logs.profile_id`, with a warning flag over $1 a day (P-4a). It only reports and never stops a check. Response: `{ "date", "warningUsd": 1, "activeProfileId", "profiles": [{ "profileId", "profileName", "todayUsd", "overWarning" }] }`.

### `GET /api/profile-rules`

The active profile's own exclusion rules (P-4a, `X-Profile-Id`): `{ "profileId", "rules": { "excludeRepairMaintenance": true, "minTenderValuePkr": 25000000 } }`. An unset rule is the default, so Profile 1 behaves as before.

### `PUT /api/profile-rules`

Saves the active profile's rules; only the fields sent change. **Request Body**: `{ "excludeRepairMaintenance"?: boolean, "minTenderValuePkr"?: integer 0..1e12 }` (`0` turns the value rule off). Returns `{ success, profileId, rules, message }`. The rules apply to new listings and the next retention clean-up; a listing goes to Filtered out only when every profile excludes it.

### `POST /api/ai/models`

Lists model IDs from `<baseUrl>/models` with the connection's saved key (`SEC-5` SSRF check on an overridden `baseUrl`).

- **Request Body**: `{"provider": "openai_compat", "baseUrl": "https://opencode.ai/zen/go/v1"}` (`provider` is `deepseek` or `openai_compat`, default `openai_compat`; `baseUrl` optional and OpenAI-compatible only).
- **Response**: `200 OK` (`{"success": true, "baseUrl": "...", "models": [...]}`) or `400 Bad Request` with the provider's reason.

### `POST /api/ai/test`

Sends a tiny text probe ("Reply with OK.") or, with `mode: "vision"`, a 16x16 image to one connection with its saved key. Anthropic probes never send `temperature`, allow `max_tokens` 1024 (Claude 5-family models think first) with `output_config.effort: "low"`, and read only `text` blocks.

- **Request Body**: `{"provider": "claude", "model": "claude-sonnet-5-5", "mode": "text", "protocol": "auto"}` (`model` defaults to the connection's model; `protocol` is for the OpenAI-compatible connection).
- **Response**: `200 OK` (`{"success": true, "ok": true, "provider": "claude", "model": "...", "protocol": "anthropic", "latencyMs": 420, "message": "OK · 420ms"}`). On failure `ok` is `false` and `message` carries the provider's own reason, e.g. `Test failed: claude-sonnet-5-5: HTTP 401: invalid x-api-key` (keys are redacted, `SEC-4`).

### `POST /api/ai/extract-file`

Extracts structured tender fields (organization, title, reference number, closing date, scope summary, corrigendum flag) from an uploaded image or PDF document using any configured Vision engine (assigned OpenAI-compatible Vision model such as `deepseek-flash`, Gemini Vision, or Anthropic Claude Vision fallback, within the daily Vision budget). Returns `400` only when no Vision engine is configured. The same routing applies to `POST /api/tenders/:id/attachments` with `runAi`.

- **Request Body**:
  ```json
  {
    "base64Data": "data:image/jpeg;base64,...",
    "mimeType": "image/jpeg"
  }
  ```
- **Response**: `200 OK` (`{"success": true, "extracted": {...}}`) or `422 Unprocessable Entity`.

---

## 3. Alerts, Corrigenda & Amendments

Each detected corrigendum or addendum is an alert (`corrigendum_logs`, see `docs/03`). Routes: `src/server/routes/alerts.routes.ts`; the background refresh after an addendum is `src/server/runtime/alertRefresh.ts`.

### `GET /api/alerts`

- **Query**: `status` = `pending` (default), `done` (accepted and rejected) or `all`; optional `tenderId`.
- **Response**: `200 OK` `{ alerts: TenderAlert[], pendingCount }`. A `TenderAlert` (`src/shared/alerts.ts`) carries the tender's title, portal, link and deadline, the `changes` (each `field`, `label`, `old_value`, `new_value`; `field` is `closing_date`, `estimated_value`, `reference_no`, or a history-only `bid_opening`, `pre_bid_meeting`, `bid_security`, `other_changes` read from a corrigendum file), `status`, `decided_at`, `decision_note`, `applied_at_detection`, `notice_files` (the tender's corrigendum documents, newest first) and `screenshot_url` (set only when there is no notice file and a portal screenshot was taken). Newest first; at most 500.

### `GET /api/alerts/:id`

- **Response**: `200 OK` `TenderAlert`, or `404`.

### `GET /api/alerts/:id/screenshot`

The portal page screenshot taken when the alert was found (`src/server/runtime/alertScreenshots.ts`), kept in the tender's documents folder.

- **Response**: `200 OK` `image/png`, or `404` when the alert or its screenshot does not exist.

### `POST /api/alerts/:id/accept`

Writes the proposed changes into the tender in one transaction: a deadline sets `closing_date`, `closing_date_formatted`, `deadline_source = 'corrigendum_doc'`, `deadline_confidence = 'high'` and clears a deadline review flag; `estimated_value` and `reference_no` are written as given; proposal drafts are marked stale. An addendum (`scope_revision`, `attachment_update`) also queues a background refresh: re-download the documents (and the AI summary when an AI is connected), re-run the fit check, and re-run the compliance gaps and RFP forms only when the tender already has them.

- **Body** (optional): `{ changes?: [{ field, value?, apply? }] }`: `value` corrects the new value (Edit), `apply: false` leaves that line out.
- **Response**: `200 OK` `{ success, alert, tender, refreshQueued, pendingCount }`; `400` when an edited date cannot be read; `404`; `409` when the alert was already decided.

### `POST /api/alerts/:id/reject`

Leaves the tender unchanged, except that a later deadline applied at scan time by an older alert (`applied_at_detection`) is put back to the previous one (`deadline_source = 'manual'`); new alerts never apply a deadline before Accept. A rejected deadline is not proposed or written again by later scans.

- **Response**: `200 OK` `{ success, alert, tender, pendingCount }`; `404`; `409`.

### `GET /api/corrigenda`

Returns the pending alerts as `CorrigendumLog` records (`is_acknowledged = 0`), used for the sidebar badge and the tender markers.

- **Response**: `200 OK` array of `CorrigendumLog` records.

### `POST /api/corrigenda/:id/acknowledge`

Older clients: accepts the alert as proposed (same writes as `/api/alerts/:id/accept` without a refresh).

- **Response**: `200 OK` (`{"success": true}`) or `404 Not Found`.

---

## 4. Portals, Health & Authentication

### `GET /api/portals`

Returns health metrics, access modes, and configuration for all active procurement portals, including `is_builtin` (`true` when `portal_id` belongs to the canonical `PORTAL_DEFINITIONS` catalog, `false` for user-added custom portals). Sensitive credential fields (`session_cookies`, `auth_password`) are omitted from the response. All `:portalId` path parameters must match `/^[a-zA-Z0-9_-]+$/`.

- **Response**: `200 OK` array of `PortalHealth` records.

### `GET /api/portals/activity`

Portal health view: per portal, the listing activity and one health state (`buildPortalActivity` in `services/portalWatch.ts`, rules in `src/shared/portalHealth.ts`).

- **Response**: `200 OK` `{ generatedAt, portals: PortalActivity[] }`. Each entry has the `portal_health` scan fields plus `listedLastScan`, `lastGoodScanAt`, `newThisWeek` (first seen in 7 days, kept or filtered out), `relevantOpen` (open New Opportunity tenders in the Inbox), `relevantWithDocuments`, `recentRelevantOpen` / `recentMissingDocuments` (last 14 days), `lastNewListingAt`, `activeDays` (PKT days with a first-seen listing, last 60 days) and `health` (`{ state, tone, label, line, quietAfterDays, usualGapDays }`; states `not_checked`, `blocked`, `page_empty`, `layout_changed` (UP-3 "Layout changed?"), `incomplete`, `documents_failing`, `quiet`, `healthy`, worst wins).

### `GET /api/health/report`

The Health page (UP-2). Returns `{ generatedAt, overall, sections, portals, aiConnections }`. `sections` always holds `portals`, `documents`, `ai`, `backup`, `sync`, `disk`, `database`, `stops` (UP-10: the last unexpected stop), `clients` (EX-4a: clients gone quiet) and `restore` (UP-8: the last monthly restore drill), each `{ id, title, tone, line }` with `tone` `ok`, `warn`, `danger` or `muted` (nothing to judge yet). `portals` rows are `{ id, name, tone, label, line, lastGoodScanAt, layoutAlarm }`, worst first; `layoutAlarm` is true while the portal's "Layout changed?" alarm is raised (UP-3b). `aiConnections` rows are `{ id, name, hasKey }`: no key is returned, not even masked. The limits are `HEALTH_LIMITS` in `src/shared/healthReport.ts`.

### `POST /api/health/notice/claim`

The tray calls this before it shows the Health notice. Returns `{ claimed: true }` once per Pakistan day, then `{ claimed: false }`; the day is saved, so a restart cannot show a second notice.

### `GET /api/fit/scorecard`

Read-only numbers for the Today **Finding good fits** card (`getFitScorecard`).

- **Response**: `200 OK` `{ tracked: { keywords, aiOnly, manual }, inbox: { passed, tracked }, newPerDay }`. `tracked` counts distinct tenders with a Track or Move to Inbox decision in the last 30 days, or first seen in that time and now in the Pipeline: added by hand (`portal_id = 'manual'`), found only by the AI (`fit_rescued = 1`) or found by keywords. `inbox` counts Pass and Track / Move to Inbox decisions of the last 30 days, without bulk or undone ones. `newPerDay` is the 7-day average of tenders that arrived in the Inbox (by `created_at`, which a rescue from Filtered out resets), without hand-added, hidden and Review ones.

### `POST /api/portals/:portalId/layout-ack`

The operator checked the page and accepts it: lowers the "Layout changed?" alarm, deletes its saved page and starts the portal's baseline afresh from now (older scans are ignored). `404` for an unknown portal. When no alarm is up it changes nothing.

- **Response**: `200 OK` `{ success: true, cleared }` (`cleared` is `false` when no alarm was up).

### `GET /api/portals/:portalId/layout-snapshot`

The page saved when the alarm was raised, as a plain-text download only (`text/plain`, `Content-Disposition: attachment`, `nosniff`): it is a portal's own HTML and is never rendered in the app. `404` when the portal has no saved page.

### `GET /api/dates-to-check`

UP-6: `{ items }`, the active profile`s open tenders whose closing date is missing (`problem: "no_date"`) or disputed (`"sources_differ"`), followed tenders first. Each item: `tenderId`, `title`, `organization`, `portalName`, `pipelineStatus`, `closingDate`, `problem`, `readings`.

### `GET /api/dates-to-check/:id` & `POST /api/dates-to-check/:id/confirm`

One tender`s `{ readings, problem }`, and the operator`s "this date is right" (`{ success: true }`). 404 for an unknown tender.

### `GET /api/clients`

The client list (EX-4a). First call adds any client that was ever tracked, submitted or dropped after tracking (names only), and pre-fills unconfirmed portal sources from where each client's tenders were found.

- **Response**: `200 OK` `{ clients: Client[], quietDays, summary: { total, covered, quiet }, prompts: FoundViaPrompt[] }`. A client is `covered` with a confirmed source or "newspaper only", `quiet` with a confirmed source and no new listing for `quietDays` (default 60). `prompts` are tracked tenders with no answer yet that were added by hand or whose client has no source at all. The last-listing date, and so `quiet`, ignores tenders added by hand.

### `PUT /api/clients/:clientId`

Saves the operator's answer for one client: `{ newspaper_only: boolean, sources: [{ kind: 'portal' | 'own_site', portal_id?, url? }] }` (at most 20; every source is stored confirmed). `400` for an unknown portal or a missing address, `404` for an unknown client. Returns the same body as `GET /api/clients`.

### `DELETE /api/clients/:clientId`

Takes a client off the list (its tenders stay); the automatic listing does not add it back, but a later "where did you find it?" answer about it does, with the sources it had. `404` for an unknown client. Returns the same body as `GET /api/clients`.

### `POST /api/clients/confirm-suggested`

Confirms the suggested sources of every client that has no confirmed one yet. Returns `{ success, confirmed }` plus the body of `GET /api/clients`.

### `PUT /api/clients/quiet-days`

`{ days }` (7 to 365): how long a client with a source may go without a new listing before it counts as quiet (stored per profile as `client_quiet_days`). Response `{ success, quietDays }`.

### `POST /api/clients/found-via`

The "where did you find it?" answer for a tender: `{ tender_id, answer: 'portal' | 'own_site' | 'newspaper' | 'other', portal_id?, url?, note? }`. A portal or website answer becomes a confirmed source of the tender's client; "newspaper" marks a client that has no source at all, and a portal or website answer lifts that mark. `400` for a portal answer without a known portal or a website answer without an address, `404` for an unknown tender. Returns the same body as `GET /api/clients`.
### `GET /api/portals/:portalId/runs`

Scan history from `portal_scan_runs`, oldest first. Query `days` (`1..90`, default `14`).

- **Response**: `200 OK` `{ runs: PortalScanRun[] }`.

### `POST /api/portals`

Adds a new custom procurement portal to SQLite. URLs are validated by `validateExternalHttpUrl` (`urlSafety.ts`, `SEC-5`), rejecting non-`http:`/`https:` schemes, embedded credentials, loopback (`localhost`, `127.0.0.1`), RFC1918 private IPs, and link-local/metadata ranges (`400 Bad Request`).

- **Request Body**:
  ```json
  {
    "portal_name": "Punjab Municipal Development Fund",
    "tenders_url": "https://pmdfc.punjab.gov.pk/tenders",
    "base_url": "https://pmdfc.punjab.gov.pk",
    "category": "Regulatory",
    "tier": "http",
    "access_mode": "public"
  }
  ```
- **Response**: `201 Created` (`{"success": true, "portal": {...}}`) or `400 Bad Request`.

### `DELETE /api/portals/:portalId`

Deletes a procurement portal from active monitoring, records it in `deleted_portals` so it is not re-seeded, cancels any pending/processing `document_ingest_jobs` for that portal's tenders, and optionally removes unreviewed `New Opportunity` inbox tenders (`removeUnreviewedTenders: true`) while always preserving bookmarked tenders and active pipeline stages.

- **Request Body** _(optional)_:
  ```json
  {
    "removeUnreviewedTenders": true
  }
  ```
- **Response**: `200 OK` (`{"success": true, "portal_id": "...", "removedTenders": n, "cancelledJobs": m, "message": "..."}`) or `404 Not Found`.

### `PUT /api/portals/:portalId`

Updates portal settings (name, website URL, base URL, tier, access mode, and `quiet_after_days`: `1..90` days without a new listing before the portal shows Quiet, or `null` to learn it from history). Enforces strict origin normalization on `base_url` and `SEC-5` external URL safety (`validateExternalHttpUrl`). When `portal_name` changes, propagates the updated display name across all existing `tenders.portal_name` rows for that `portal_id`.

- **Request Body**:
  ```json
  {
    "portal_name": "Updated Portal Name",
    "tenders_url": "https://example.gov.pk/tenders",
    "base_url": "https://example.gov.pk"
  }
  ```
- **Response**: `200 OK` (`{"success": true, "message": "Portal updated successfully"}`), `400 Bad Request`, or `404 Not Found`.

### `POST /api/portals/:portalId/reset-default`

Resets a modified portal's URL, access mode, and tier back to canonical baseline values in `PORTAL_DEFINITIONS`.

- **Response**: `200 OK` (`{"success": true, "message": "Reset ... to official default URL"}`).

### `POST /api/portals/:portalId/heal`

Triggers operator-requested autonomous URL healing (`healPortalConnection`) on a portal to rediscover its tenders page.

- **Response**: `200 OK` (`{"success": true, "baseUrl": "...", "tendersUrl": "...", "itemsFound": n}`).

### `GET /api/portals/:portalId/credentials`

Retrieves saved credentials metadata for a portal (e.g., `tender_services`).

- **Response**: `200 OK` (`{"username": "...", "loginUrl": "...", "hasPassword": true}`).

### `POST /api/portals/:portalId/credentials`

Submits credentials and attempts immediate portal authentication. Session cookies are persisted internally and never returned in the API response.

- **Request Body**:
  ```json
  {
    "username": "operator@company.com",
    "password": "secretPassword123",
    "loginUrl": "https://tenderservice.pk/permits/login.php"
  }
  ```
- **Response**: `200 OK`. A login the portal rejects is still `200 OK` with `{"success": false, "message": "..."}`; `404` for an unknown portal.

### `POST /api/portals/:portalId/hitl-launch`

Launches an interactive, headed Playwright browser window allowing the operator to solve Cloudflare Turnstile or portal bot checks.

- **Response**: `200 OK` (`{"success": true, "message": "Browser session launched"}`).

### `POST /api/portals/:portalId/hitl-verify`

Validates whether active session cookies exist in `data/sessions/` after HITL completion and marks the portal online.

- **Response**: `200 OK` (`{"success": true}`).

---

## 5. Crawling & Scanning

### `POST /api/scan/start`

Initiates a crawl across all portals or a targeted portal. Multi-portal scans follow Two-Phase Scan Execution: Phase 1 crawls the 7-board statutory regulatory backbone to completion before Phase 2 crawls individual procurement agencies (within each phase, HTTP portals run concurrently with pool of 3 and Playwright portals sequentially with pool of 1).

- **Request Body**:
  - `portalId` _(optional)_: Scan a single portal rather than all active portals.
  - `depth` _(optional, `'quick' | 'deep'`, default `'quick'`)_: Controls pagination budgets (`quickMaxPages` with DB early-stop vs `deepMaxPages`).
- **Response**: `200 OK` snapshot of initial scan status (`activePortals`, `scanDepth`, `currentPortal`, etc.).

### `GET /api/scan/status`

Returns immediate snapshot of crawler status. Its `alerts` block (tray toasts) also carries `portalWatch`: portals that turned Blocked or Quiet in the last 6 hours (`{ id, portalName, line }`, one toast per `id`); the daily digest summary carries the last 24 hours of them as `portalWatch`. `alerts.health` is `{ day, line }` while something on the Health page is red and today's notice is not claimed yet, else `null` (also `null` for the first 10 minutes after a start).

- **Response**: `200 OK`
  ```json
  {
    "isScanning": true,
    "currentPortal": "Federal PPRA (EPMS)",
    "activePortals": ["Federal PPRA (EPMS)", "Punjab PPRA (eproc.punjab.gov.pk)"],
    "scanDepth": "quick",
    "progressPercent": 45,
    "completedPortals": 8,
    "totalPortals": 22,
    "newTendersFound": 12,
    "corrigendaFound": 2,
    "heldForScope": 3,
    "lastScanTimestamp": "2026-11-13T09:00:00+05:00",
    "lastFullScanTimestamp": "2026-11-13T08:00:00+05:00",
    "pausedReason": null,
    "docQueue": {
      "isFetching": true,
      "readyPending": 14,
      "readyTenders": 9,
      "awaitingScopePending": 120,
      "awaitingScopeTenders": 65,
      "totalPending": 134,
      "processing": 2,
      "processingTenders": 2,
      "activeTenderIds": ["tender-punjab_eproc-abc123", "tender-epms_ppra-def456"],
      "completedInRun": 8,
      "lastUpdatedAt": "2026-11-19T14:40:00.000Z"
    }
  }
  ```
  - `pausedReason` _(optional `string | null`)_: Explains why a requested scan was paused or deferred (for example, offline or slow network connectivity).
  - `docQueue` _(optional `DocumentQueueStatus`)_: Live background document queue telemetry (`isFetching`, `readyPending` / `readyTenders`, `awaitingScopePending` / `awaitingScopeTenders`, `totalPending`, active `processing` / `processingTenders`, `activeTenderIds`, `completedInRun`, and `lastUpdatedAt`).
  - `alerts` _(optional `DesktopAlertSummary`, Upgrade 4.3)_: Tray toast summary from `getDesktopAlertSummary()`: `{ enabled, minMatchScore, highMatchNewCount, urgent24hCount, unacknowledgedCorrigendaCount, highMatch: [{ id, title, matchScore }], urgent24h: [{ id, title, closingDate }] }`. `highMatchNewCount` counts unread `New Opportunity` tenders created in the last 24h with `match_score >= toast_min_match_score`; `urgent24hCount` counts `Under Review` / `Preparing Bid` / `Watching` tenders closing within 24h. Item lists are capped at 10 so `scripts/tray-app.ps1` can dedupe toasts per tender ID.

### `GET /api/scan/progress` & `GET /api/scan/stream`

Server-Sent Events (SSE) connection streaming real-time scan and background document queue telemetry to connected clients.

- Event envelope: `data: {"type": "<eventType>", "status": {...}}` where `<eventType>` is:
  - `"scan_progress"`: Crawler scan progress updates and scan start/completion transitions; the `status` also carries the `alerts` toast summary (Upgrade 4.3).
  - `"doc_queue_progress"`: Live `docQueue` counter updates while `drainDocumentQueue()` is running.
  - `"documents_updated"`: Emitted after a worker batch completes or expires tenders so connected clients reload tenders, KPIs, and corrigenda immediately.
  - `"data_restored"` (follow-up F2): Emitted once after `POST /api/backups/:filename/restore` or `POST /api/backups/restore-upload` succeeds (`ScanStateStore.announceDataRestored`), so every other open tab and the desktop window offer a reload; rejected restores send nothing. A restore brings back every profile with its tender state, companies, keyword groups and per-profile settings (P-5); a backup from before Profiles is migrated at the restore and lands as Profile 1.

---

## 6. Domain Tracks & Keywords

### `GET /api/tracks`

Returns all business domain tracking rules.

### `POST /api/tracks`

Creates or updates one keyword group through the change engine, so it is recorded in the history and can be undone (`MATCH-8`).

- **Request Body**:
  ```json
  {
    "id": "track-solar",
    "name": "Solar & Clean Energy",
    "positive_keywords": ["solar", "photovoltaic", "net metering"],
    "negative_keywords": ["solar geyser"],
    "buyer_keywords": [],
    "required_keywords": [],
    "always_keep_keywords": ["solarization"],
    "use_common_ignore": 1,
    "is_active": 1
  }
  ```
  `id` is omitted to create a group. Each list holds at most 500 words of up to 120 characters. `buyer_keywords`, `required_keywords`, `always_keep_keywords`, `use_common_ignore` and `is_active` keep their stored values when left out (a new group starts switched on). The rules themselves are `MATCH-9` in `docs/13`.
- **Response**: `200 OK` with `{success: true, id, changeId, ids, hidden, returned}`, where `hidden` and `returned` count Inbox tenders the change moved; `409 Conflict` (`VALIDATION_ERROR`) if another group has the same name (case-insensitive).

### Keyword changes: `POST /api/tracks/preview`, `POST /api/tracks/apply`, `GET /api/tracks/history`, `POST /api/tracks/history/:id/undo`

Registered from `trackChangeRoutes.ts`; data access in `trackChangesRepo.ts` (`MATCH-8`).

- `preview` and `apply` take `{changes: [{type: "save", track: {...group fields above}} | {type: "delete", id} | {type: "common_ignore", words: string[]}]}` (at most 50 changes; `400` when a change lacks its group, id or words).
- `preview` runs the changes in a transaction that is always rolled back and returns `{leaving: {count, items}, returning: {count, items}, keptEngaged}`: Inbox tenders that would be hidden or brought back (up to a sample of items each), and how many engaged tenders stay regardless (`MATCH-6`).
- `apply` saves the changes and records one history entry (`source` `import` when more than one change) in one transaction, then re-scores once in chunks that yield to the server (DA-2); saves, undos and the embedding-refresh re-score run one at a time on one queue. Returns `{success: true, changeId, ids, hidden, returned}`.
- `GET /history?limit=N` (default 30) returns `{items: [{id, changed_at, source, summary, changes, hidden_count, returned_count, undone_at, canUndo}]}`, newest first.
- `POST /history/:id/undo` restores every group (and the common ignore list) to its state before that change and records the undo as a new entry. `404` for an unknown id; `409` when it was already undone or a later change touched the same groups; these checks run again when the undo's turn on the queue comes, so a save queued ahead of it makes it `409` instead of being overwritten.

### `GET /api/tracks/common-ignore` & `GET /api/tracks/health`

- `common-ignore` returns `{words: string[]}`, the shared list stored in `common_ignore_keywords`. Change it with `preview`/`apply` and `{type: "common_ignore", words}`.
- `health` returns `{quietGroups, dominantWords: [{word, count}], unreviewedInbox, filteredHadWantedWord}` for the Keywords page warnings (`MATCH-11`, `keywordHealthRepo.ts`): active groups with no new match in 14 days (groups created in that time are skipped), words matching more than half of an unreviewed Inbox of at least 20 tenders, and Filtered out counts.

### `POST /api/tracks/suggest`

AI keyword suggestions for the domain dialog (`keywordAssistant.ts`) on the `keyword_assist` AI (recommended Claude Haiku with a DeepSeek Flash backup); on Gemini it uses only the Flash-Lite entries of `GEMINI_CANDIDATE_MODELS`. The AI only suggests; nothing is saved. Sends the domain name, its words, an optional starter sentence (`description`), and public tender titles (`public_tender`), never Firm Vault or document content. One call per request, cached for 30 days by a hash of the prompt inputs, capped by `ai_keyword_calls_per_day` and `ingest_ai_text_calls_per_day`.

- **Request Body**: `{"mode": "words" | "ignore" | "missed" | "starter", "name"?: "Solar", "description"?: "...", "positive_keywords": ["solar"], "negative_keywords": [], "track_id": "track-solar"}` (`name` required 1..120 chars for `words`/`ignore`/`missed`; `description` required 5..400 chars for `starter`; `track_id` optional; each list at most 500 words).
  - `words`: new synonyms, abbreviations, spellings and tender phrasing, using up to 20 titles already tagged with the domain.
  - `missed`: up to 12 exact keywords/phrases drawn from up to 25 non-Passed tenders in the domain that were caught only by semantic similarity (`✨ Semantic`), so deterministic keyword matching catches similar tenders directly.
  - `ignore`: ignore words drawn from up to 40 tenders in the domain marked **Passed**, contrasted with up to 15 still of interest.
  - `starter`: turns a plain-English `description` into a suggested domain `suggestedName`, up to 12 positive `suggestions`, and up to 8 `ignoreSuggestions`.
- **Response**: always `200 OK` (`400` only for validation): `{"success": true, "status": "ok" | "no_key" | "disabled" | "limit_reached" | "unavailable" | "no_passed" | "no_missed", "message"?: "...", "suggestedName"?: "School Solar", "suggestions": [{"word": "photovoltaic", "reason": "...", "matches": 4, "keptHidden"?: 0}], "ignoreSuggestions"?: [{"word": "streetlight", "reason": "...", "matches": 2}], "cached": false, "model": "Gemini Flash-Lite", "usage": {"used": 1, "limit": 30}}`. `model` names the model that answered (its model ID on a text connection). `matches` is counted locally with `containsKeyword` (words/starter: tenders whose listing contains the word; missed: semantic-only tenders caught; ignore: Passed tenders it covers). `keptHidden` (ignore only) is the number of other tenders in the domain the word would also hide. Words already in either list (including plurals) are dropped.

### `GET /api/kpis`

Returns live operational KPI summary counts (`totalTracked`, `closingSoon`, `inPipeline`, `unreadInbox`, `unackCorrigenda`, `totalPortals`, `onlinePortals`, `hitlRequiredCount`) via `getKpiStats()`, plus `usdToPkrRate` (Upgrade 4.2) so Pipeline Analytics can value USD bids, `filteredOut: {total, hadWantedWord, today}` for the Inbox **Filtered out** button and the Today screen line (`today` counts rows filtered since PKT midnight), and `fitCheck: {active, review}` (whether the AI fit check can run, and how many tenders wait in Review), and `aiSpend: {capUsd, spentUsd, capReached}` (today's AI spend against the daily cap; Today shows a notice when `capReached`). Review tenders are left out of `unreadInbox` and `closingSoon`.

### `DELETE /api/tracks/:id`

Deletes a keyword group through the change engine (recorded and undoable). Returns `{success: true, changeId, ids, hidden, returned}`.

---

## 7. Storage, Dossiers & Backups

- `GET /api/export/ics`: Exports closing deadlines as an RFC 5545 iCalendar (`.ics`) file with 48h & 24h `VALARM` reminders (`?tenderId=<id>` for a single tender, or `?scope=pipeline|inbox|all`).
- `GET /api/backups`: Lists the backups in `data/backups/` (bundles and any older loose `.db`) and the zips in `data/backups/safety/`, each with `kind`: `daily`, `weekly`, `monthly` (what the rotation keeps it for), `safety` or `older` (loose `.db`, or a file not named `tender_tracker_*`; these are never cleaned automatically).
- `GET /api/backups/safety/:filename/download`, `POST /api/backups/safety/:filename/restore` and `DELETE /api/backups/safety/:filename`: the same download and restore for a zip in `data/backups/safety/` (a bundle, or an early hand-made zip holding one `.db`, which restores the database only), and Delete, which exists only here. The name must be a plain `.zip` file name (`400` for separators, `..`, drive letters or other extensions, `404` if missing); delete returns `{ success, deleted }`.
- `GET /api/backups/:filename/download`: Downloads a validated `.db` or `.zip` backup file from `data/backups/` (`400` on traversal/invalid filename, `404` if missing).
- `POST /api/backups`: Creates an immediate manual backup as one verified `tender_tracker_YYYYMMDD_HHMMSS_manual_bundle.zip` (the response `name` and `bundle_name` are that bundle; `500` if the copy or its checks fail).
- `POST /api/backups/:filename/restore` (Upgrade 4.1): Restores the database, `data/firm-vault/` and `data/proposals/` from a `*_bundle.zip` inside `data/backups/`. The bundle is verified first (CRC-32, `manifest.json` SHA-256 digests, Zip-Slip rejection, SQLite `integrity_check`) and a `pre-restore-<stamp>.zip` safety copy is written to `data/backups/safety/` before live data changes (`safetyBackup` and `safetyBundle` are its name); any failure rolls back. The search index is recreated and rebuilt after the database is copied in. Returns `200 { success, restoredFrom, safetyBackup, safetyBundle, vaultFiles, proposalFiles, dossierFiles, manifestCreatedAt }` (`dossierFiles`: own uploaded tender files found in the bundle; files already on this PC are not replaced), `400 BAD_REQUEST` for non-`.zip`/traversal names or a corrupted/tampered bundle, and `404` when the file is missing. A successful restore makes the next OneDrive bid folder sweep change nothing, and also sends the SSE `data_restored` event to every connected client.
- `POST /api/backups/restore-upload` (Upgrade 4.1): Same restore from a JSON body `{ base64Data }` (decoded size capped at 10 MB by `RESTORE_UPLOAD_MAX_BYTES`); the upload is kept in `data/backups/` as `tender_tracker_upload_<ms>_bundle.zip`. `400` on empty, oversized or invalid bundles.

### `GET /api/storage`

Reports `backup_status: { offsite: { lastCopyAt, lastCopyFile, outcome, reason }, lastVacuumAt }` (the weekly OneDrive backup copy and the monthly database tidy-up), disk usage for dossiers, databases, passed tenders, every AI connection with masked keys (`ai_connections`, as in `GET /api/ai/status`), the per-feature AI choices (`ai_tool_models`), `session_logs`, `failed_doc_jobs` (up to 50 failed document ingest jobs), automated retention status, current document ingest budgets (`ingest_budgets`), 30-day token/cache/spend telemetry (`ai_usage`), the bid-value FX rate `usd_to_pkr_rate` (Upgrade 4.2), `toast_alerts`, `digest: { settings, summary }` (the same data as `GET /api/system/digest`), `claude_vision: { configured, available }` (the Vision tool's Engine is Claude, or a Claude key is saved and Engine is Auto, and it is not in its 429/5xx cooldown, so Claude can read scanned documents when Gemini Vision is unconfigured or cooling down) `openai_vision: { configured, available, model }`, and `ai_fit: { state: ok|off|not_connected, model, profile, monthSpendUsd, pending, reviewCount, offPeakNow, nextOffPeakLabel, lastRun }` for the **Tender fit check** card.

### `GET /api/system/toast-alerts` & `POST /api/system/toast-alerts` (Upgrade 4.3)

Reads or updates the Windows tray toast settings `{ enabled, minMatchScore }` (`toast_alerts_enabled`, `toast_min_match_score`; also returned as `toast_alerts` in `GET /api/storage`). `minMatchScore` must be an integer `50..100` and `enabled` a boolean, otherwise `400 VALIDATION_ERROR`. Returns `{ success, settings }`.

### `GET /api/system/fx-rate` & `POST /api/system/fx-rate` (Upgrade 4.2)

Reads or sets the `usd_to_pkr_rate` `app_settings` value used by Pipeline Analytics to convert USD estimates (`undp`, `worldbank`) to approximate PKR. Body `{ usdToPkrRate: number | null }` (`1..10000`; `null` resets to the default `278`). Returns `{ success, usdToPkrRate }`; `400 VALIDATION_ERROR` when out of range or not a number.

### `GET /api/system/ingest-jobs/failed`, `POST /api/system/ingest-jobs/:jobId/retry` & `DELETE /api/system/ingest-jobs/:jobId`

- `GET /api/system/ingest-jobs/failed`: Lists failed `document_ingest_jobs` joined with tender title/portal metadata and error diagnostics (`{ jobs, totalFailed }`).
- `POST /api/system/ingest-jobs/:jobId/retry`: Re-queues a failed document job (`status = 'pending'`, `attempts = 0`), refreshes `doc_fetch_status`, and kicks off a background worker pass (`404` if not found/not failed).
- `DELETE /api/system/ingest-jobs/:jobId`: Dismisses/removes a failed job from the queue and refreshes `doc_fetch_status` (`404` if not found/not failed).

### `GET /api/system/ingest-budgets` & `POST /api/system/ingest-budgets`

Reads or updates the document ingestion and Gemini Vision / text cost caps (`upfrontTimeBudgetSec`, `maxFileMb`, `visionCallsPerScan`, `visionCallsPerDay`, `aiTextCallsPerDay`) persisted in `app_settings`, the Keywords-tab AI suggestion switch and cap (`keywordAssistEnabled` boolean, `keywordCallsPerDay` integer `0..500`; `ai_keyword_assist_enabled`, `ai_keyword_calls_per_day`), plus automation, schedule & spend guardrails (`dailySpendCapUsd` float `0..1000`, `offPeakBatchOnly` boolean, `processingWindowMode` `'always' | 'deepseek_offpeak' | 'custom'`, `processingWindows` array of up to 6 PKT schedules, `autoPrepareOnTrack` boolean; `ai_daily_spend_cap_usd`, `ai_offpeak_batch_only`, `ai_processing_window_mode`, `ai_processing_windows`, `ai_auto_prepare_on_track`). Responses also include today's usage counters and live schedule state (`dailyVisionUsed`, `dailyAiTextUsed`, `dailyKeywordUsed`, `dailySpendUsd`, `isOffPeakNow`, `isProcessingWindowOpen`, `nextProcessingWindowLabel`). The same object is `ingest_budgets` in `GET /api/storage`.

### `GET /api/system/retention`, `POST /api/system/retention/run`, & `POST /api/system/retention/settings`

Inspects retention status, triggers an immediate retention and cleanup sweep (`?dryRun=true` optional), or updates `autoClean`, `graceDays`, and `passedDays`.

### `POST /api/dossiers/prune-passed` & `POST /api/system/dossiers/reconcile`

`prune-passed` deletes downloaded documents for tenders marked `Passed`. `reconcile` audits `data/dossiers/` against `cached_dossiers` in SQLite, parking orphan folders in `data/dossiers/.trash` (kept 14 days, put back when their tender returns) and pruning missing file references.

### `GET /api/dossiers/:tenderId/:filename`

Serves a cached local bidding document from `src/server/routes/system.routes.ts` with strict path-traversal protection (`!filePath.startsWith(resolvedRoot + path.sep)`). Pass `?download=true` to force an attachment download. Every response carries `X-Content-Type-Options: nosniff`, and only `.pdf`, `.png`, `.jpg`/`.jpeg`, `.gif`, `.webp` and `.txt` render inline; any other type (for example `.html`, `.svg`, `.xml`, `.docx`) is always sent as an attachment (`SEC-9`).

### `GET /api/system/embedding-status`

Returns the local `all-MiniLM-L6-v2` semantic embedding engine status and counts of total, indexed, and model-space-indexed tenders.

### `GET /api/system/logs` & `GET /api/system/logs/:filename`

Lists the last 3 retained session execution logs or retrieves/downloads (`?download=true`) a specific log file.

### `GET /api/system/support-desk` & `PUT /api/system/support-desk`

"Contact the Support Desk" (DR-6). `GET` returns `{"contact": "...", "problems": [{"portalId", "portalName", "total", "items": [{"tenderId", "reference", "title", "state", "detail", "since"}]}]}`: open tenders whose documents the app cannot fix itself (`failed` after all retries, `portal_blocked`, `needs_sign_in`), grouped by portal, most affected first, at most 10 listed per portal; `detail` is the last error with web-address queries and credentials removed. `PUT {"contact": "..."}` saves the contact text (up to 300 characters; empty clears it) and returns `{"success": true, "contact": "..."}`.

### `GET /api/system/digest`

- `GET /api/system/digest` _(optional `?hours=48`)_: Returns the proactive closing-alerts summary (`closingSoon`, `closingSoonCount`, `unacknowledgedCorrigendaCount`, `newMatchesLast24hCount`) consumed by the Windows tray toast host (`scripts/tray-app.ps1`) and Settings summary chips. SMTP/webhook digest delivery routes were retired in Phase 0A.

### `GET /api/system/tasks` & `POST /api/system/tasks/:taskId/run`

- `GET /api/system/tasks`: Returns a `BackgroundTasksDashboardSnapshot` aggregating live status, progress, metrics, and runtime state across all 10 background subsystems (`portal_scan`, `document_queue`, `tender_summaries`, `tender_fit`, `eligibility_check`, `embedding_backfill`, `bid_folders`, `vault_import`, `alerts_background`, `maintenance`), active/waiting document jobs (`activeDocumentJobs`), failed document jobs (`failedDocumentJobs`), and the 30-entry `recentActivity` ring buffer.
- `POST /api/system/tasks/:taskId/run`: Manually triggers a runnable background task (`document_queue`, `tender_summaries`, `tender_fit`, `embedding_backfill`, `bid_folders`, or `maintenance`), records an activity entry, and returns `{ success: true, started, reason?, snapshot }`. Unknown or event/header-only task IDs (such as `portal_scan` or `alerts_background`) return `400 VALIDATION_ERROR`.
- `POST /api/system/tasks/:taskId/cancel`: Stops a cancellable task (only `vault_import`, the Firm Vault folder import) after the item it is on and returns `{ success: true, cancelled, reason?, snapshot }`; any other task ID returns `400 VALIDATION_ERROR`.

### `GET /api/system/schedule-power` & `PUT /api/system/schedule-power`

Reads and updates machine-local **Settings → General** auto-start and auto-close schedules (`app_auto_start_enabled`, `app_auto_start_time`, `app_auto_close_enabled`, `app_auto_close_time` in `HH:MM` PKT):

- `GET /api/system/schedule-power`: Returns `{ autoStartEnabled, autoStartTime, autoCloseEnabled, autoCloseTime }`.
- `PUT /api/system/schedule-power`: Accepts `{ autoStartEnabled?: boolean, autoStartTime?: string, autoCloseEnabled?: boolean, autoCloseTime?: string }` (validated as 24-hour `HH:MM`). When `autoStartEnabled` changes (or `autoStartTime` changes while enabled), registers or removes the per-user Windows Task Scheduler daily task (`TenderTrackerAutoStart`) launching `scripts/launch.cmd --minimized` and returns `{ success: true, ...settings, taskSync }`.

### `POST /api/system/shutdown`

Token-guarded graceful shutdown endpoint used by the standalone Windows system tray host (`TENDER_SHUTDOWN_TOKEN`).

- **Headers**: `X-Shutdown-Token: <token>` (compared in constant time via `crypto.timingSafeEqual`).
- **Responses**:
  - `200 OK`: Flushes HTTP response (`Connection: close`), stops the scheduler, terminates local OCR worker, truncates/checkpoints SQLite WAL, closes the database cleanly, and exits.
  - `403 Forbidden`: Returned when `TENDER_SHUTDOWN_TOKEN` is unset (disabled by default in standard `npm run dev` / `npm start` runs) or when the header token is missing/invalid.
  - `503 Service Unavailable`: Returned if no shutdown handler is registered.

### Update-needed mode (UP-9)

When the database is from a newer version of the app, the server reads and writes nothing: every page is the fix steps, `GET /api/scan/status` returns `{ isScanning: false, blocked: "newer_database" }` (the tray's health probe), `POST /api/system/shutdown` works with the tray's token, and every other `/api` call returns `503`.

### `GET /api/system/network` & `POST /api/system/network/check`

Reports current network connectivity health (`online`, `degraded`, `offline`), measured probe latency, whether heavy network tasks are paused (`heavyTasksPaused`), and deferred queue/scan counts (`deferredHeavyTasks`).

- `GET /api/system/network`: Returns cached status (refreshed automatically every 45s).
- `POST /api/system/network/check`: Forces an immediate re-probe across lightweight connectivity endpoints.

### `GET /api/system/priority-model` & `PUT /api/system/priority-model`

Returns and updates the offline learned priority ranking model (`PriorityModelStatus`, trained from `triage_decisions` via `priorityLearner.ts`):

- `GET /api/system/priority-model`: Returns whether learning is `enabled` and `active`, `confidence`, decision counts, 5-fold cross-validation metrics (`cvAuc`, `cvAccuracy`), learned `weights`, `affinities`, and `topBoosts` / `topPenalties`.
- `PUT /api/system/priority-model`: Accepts `{ enabled?: boolean, reset?: boolean }` to toggle learned ranking or set `priority_ml_reset_at` without deleting stored `triage_decisions`.

### `GET /api/sync/onedrive/status`, `PUT /api/sync/onedrive/settings`, `POST /api/sync/onedrive/browse`, `POST /api/sync/onedrive/open-folder`, `POST /api/sync/onedrive/push`, `POST /api/sync/onedrive/pull`

`otherPcOpen` (`{ hostname, openedAt, seenAt }` or null) says another PC has the app open (UP-9); each PC that has pushed or pulled keeps its own note in the sync folder (named from its host name and database id), refreshed every 10 minutes, removed on a clean close and ignored after 3 days. Notes from this PC's own host name are ignored.

Machine-to-machine snapshot sync via `<OneDrive>\DNK Work\Tender Tracker Sync\` (or a machine-local `sync_dir` override). The snapshot carries every profile (state, companies, per-profile settings); a Pull keeps this PC's sync folder and each profile's bid folder paths (P-5):

- `GET /api/sync/onedrive/status`: Returns `OneDriveSyncStatus` (`machineId`, `autoPushOnScan`, `lastPushAt`, `lastPullAt`, `syncDir`, `syncDirExists`, `remoteManifest`, `remoteMarker`, `updateAvailable`, `localChangesSinceSync` (the operator changed something here since the last Push or Pull; any successful write request counts except sync, scans, scheduled jobs, opening, viewing, previews, tests and this PC's own settings), `pushWouldReplaceNewer` (the snapshot or `sync-marker.json` is from another PC and this PC has not pulled it), `bothChanged` (both OneDrive and this PC changed), `bidFoldersOnOtherPc` (that PC's host name when its snapshot had bid folders on)).
- `PUT /api/sync/onedrive/settings`: Accepts `{ autoPushOnScan?: boolean, syncDir?: string, syncFolder?: string }` (storing `syncDir`/`syncFolder` in the machine-local `sync_dir` setting; blank resets to default) and returns updated `OneDriveSyncStatus`.
- `POST /api/sync/onedrive/browse`: Opens the native Windows folder picker (`System.Windows.Forms.FolderBrowserDialog`) and returns `{ path, cancelled, unsupported? }`.
- `POST /api/sync/onedrive/open-folder`: Opens **only the currently saved/resolved** Sync folder in File Explorer (never accepts a path from the request body) and returns `{ success: true, path }` (`404` when the folder does not exist on disk).
- `POST /api/sync/onedrive/push`: Verifies `PRAGMA integrity_check` and `tenderCount > 0`, builds a compact `VACUUM INTO` snapshot bundle outside OneDrive, atomically places the single copy (`tender_tracker_sync_*_bundle.zip`, removing older copies) alongside `sync-manifest.json` (with `lastChangedAt`) and `sync-marker.json` (`hostname`, `pushedAt`, `lastChangedAt`, `sha256`), updates `sync_last_push_at` and `sync_last_marker_sha256`, and clears the local-change record. Body `{ force?: boolean }`: without `force`, returns `409` `{ code: 'SYNC_REMOTE_NEWER', needsConfirmation: true, message, manifest, status }` when the snapshot or marker in OneDrive changed since this PC's last sync; fails while a restore is running or on an empty/corrupt DB.
- `POST /api/sync/onedrive/pull`: Takes a `pre-sync` safety backup outside OneDrive, verifies `PRAGMA integrity_check` and `tenderCount > 0` on the downloaded copy, and restores the remote snapshot while preserving local DPAPI-sealed secrets, `sync_machine_id`, `sync_dir`, `sync_auto_push_on_scan`, `bid_folders_root`, `bid_folders_enabled`, the bid folder memory keys, `sync_last_push_at`, `sync_last_pull_at`, `sync_last_marker_sha256`, and `portal_health` credentials. Documents that are not on this PC stay in the list, flagged `onOtherPc`. Refuses a snapshot from a newer schema version or an empty/corrupt DB. Returns `409 Conflict` with `{ code: 'CONFLICT', needsConfirmation: true, confirmReason: 'local_changes' | 'older_snapshot', manifest, status }` if the operator changed something here since the last Push or Pull or the snapshot is older than this PC's last push, unless `{ force: true }` is sent. Launch/close auto-sync (`syncOnLaunch` / `syncOnClose`) pulls on launch when remote is newer and local is unchanged, and pushes on close when anything here is new since the last sync (what scans found included) and OneDrive has no newer copy.

### Phase 2 Bid Control Center: Checklist, Milestones & OneDrive Studio Export

- `GET /api/tenders/milestones/upcoming` _(optional `?days=30`)_: Lists upcoming uncompleted bid milestones across active tenders for **Today** and **Pipeline Gantt**.
- `GET /api/tenders/:id/checklist`, `POST /api/tenders/:id/checklist`, `PATCH /api/tenders/:id/checklist/:itemId`, `DELETE /api/tenders/:id/checklist/:itemId`: Read, add, update (`status`, `title`, `linked_file`, `due_at`), or delete submission checklist items. `GET /:id/checklist` also includes `expiryWarnings` (`{ warnings, expiredCount, expiringSoonCount }`) for the tender's assigned bid team companies (falling back to the primary own company when unassigned).
- `POST /api/tenders/:id/checklist/seed` & `POST /api/tenders/:id/checklist/sync-onedrive`: Auto-seed checklist items from prescribed RFP forms, `gap_report`, and `SUM-1` fields, and match/link files from the tender's OneDrive bid folder (`bidChecklistService.ts`).
- `GET /api/tenders/:id/milestones`, `POST /api/tenders/:id/milestones`, `POST /api/tenders/:id/milestones/seed`, `PATCH /api/tenders/:id/milestones/:milestoneId`, `DELETE /api/tenders/:id/milestones/:milestoneId`: Read, detect, create, complete/update, or delete intermediate bid milestones (`pre_bid_meeting`, `clarification_deadline`, `bid_security_due`, `bid_opening`, `custom`).
- `POST /api/proposals/drafts/:draftId/export-onedrive`: Copies the draft's `-WORKING.docx` (or `.docx`) and `.xlsx` into `<bid-folder>\Proposal Drafts\` using non-overwriting `- v1`, `- v2` filenames (`proposalOneDriveExport.ts`).
