# P-2 design: profile context for requests, jobs, scan and fit check (23 Dec 2026)

Status: accepted by the Planner 23 Dec (split, membership rule, tray digest as the union, no back-fill without asking, PR-8). Built by Worker 1. Parent plan: `plans/2026-12-23-plan7.md` (P-2), rules PR-5 and PR-6, data model `2026-12-17-profile-data-model-R0.md`. One profile keeps behaving exactly as today (PR-3).

## Why P-2 splits in three
P-2 touches every entry point, so it is cut into three branches that each merge on their own, in this order. Each leaves a one-profile app unchanged.

| Chunk | What | Main files |
|---|---|---|
| P-2a | The profile of a request and of a job. A request names its profile in the `X-Profile-Id` header. With one profile a missing header means Profile 1; with two or more it is refused (PR-6). Each scheduled job runs once per profile through one helper `runForEachProfile`, or once for shared work (PR-5). | `routes/profileRequest.ts`, `runtime/profileJobs.ts`, `runtime/scheduler.ts`, `schedulerTasks.ts`, `bidFolderWorker.ts` |
| P-2b | Scan matching. A listing is matched against every profile's keyword groups; it is stored when any profile matches; a state row exists only for profiles that matched. Filtered-out and held listings stay shared and are filtered only when no profile matched. | `scrapers/ingestPipeline.ts`, `domain/trackMatcher.ts`, `tracksRepo.ts`, `profileView.ts`, `tenderIngestRepo.ts` |
| P-2c | Fit check per (listing, profile) pair that matched, using that profile's fit description and state row; fit spend counted per profile. | `services/tenderFit.ts`, `tenderFitRepo.ts`, `aiUsage` |

## P-2a rules
- **Header**: `X-Profile-Id`. Unknown id: 400 `PROFILE_UNKNOWN`. Missing with 2+ profiles: 400 `PROFILE_REQUIRED`. Missing with one profile: Profile 1 (the fallback). The client starts sending it in P-3.
- **Exempt routes** (no profile needed, nothing per-profile in them): `/api/health`, `/api/system/shutdown`, `/api/system/network*`, `/api/scan/status` and `/api/scan/start` (the scanner is shared), `/api/profiles` (the list the switcher reads), `/api/scan/stream` (an EventSource cannot send headers), `/api/dossiers/*`, `/api/backups*`, `/api/sync/*`, `/api/system/logs*` and `/api/system/digest` (the tray shows every profile). Per-profile links the browser opens itself (calendar export, proposal downloads, snippets) take `?profile=<id>` instead of the header (P2A-1, built in P-2b). Shared work started inside a request runs through `runWithoutProfile` (P2A-2).
- **Job rule (PR-5)**: shared jobs run once with no profile: scan, document queue, tender summaries, backups, portal health, embeddings. Per-profile jobs run once for each profile in turn: retention and expiry, eligibility checks, fit check, the Review/stage sweeps, bid-folder stage sync. `runForEachProfile` runs them one after another so they never overlap and a failure in one profile does not stop the next.
- **Tray and toasts** (built in P-2b, once a profile can differ in what it sees; until then the one profile is shown): the tray polls `/api/system/digest` and `/api/scan/status` with no profile. With 2+ profiles the digest is the union over every profile (a tender two profiles want counts once), so a toast never hides a deadline that matters to one profile. Recommended; the alternative is one toast per profile.
- **Bid folders**: the folder root and stage sync are per profile from P-4. Until then the stage sync runs for Profile 1 only; P-4 turns it into one pass per profile with its own root.

## P-2b and P-2c decisions the Planner should confirm before they start
1. **Who sees a tender (membership)**: a profile sees a tender only when it has a state row with a matched group, a manual add, or an AI rescue. P-1b seeds a state row for every profile on insert, so P-2b changes the trigger to seed only the matching profiles; `tenders_ps` then joins on the state row (a tender with no state row for the active profile is not listed). Ingest, dedup and suppression keep reading the shared `tenders` table. Recommended: this follows R-0 section 4.
2. **A second profile's first scan**: adding a profile does not back-fill old tenders on its own; P-3 asks (PR-8). A profile only gets state rows for new listings, plus the old ones it picks up in a deep scan if the operator accepts the back-fill.
3. **Fit check cost**: the fit check runs for each profile that matched, so a listing two profiles match is checked twice (R-0 section 7). The $1 per day per profile warning lands in P-4.

## Tests
- P-2a: header handling (known, unknown, missing with one profile and with two), exempt routes, `runForEachProfile` order and failure isolation, retention and eligibility run once per profile.
- P-2b: a listing matched only by profile 2 gets one state row for profile 2 and is invisible in profile 1; a listing matched by both gets two rows with their own groups; filtered listings stay shared.
- P-2c: a fit check writes each profile's score into its own state row and uses its own fit description.

## Review
Auditor before each merge (P-2a is lighter, P-2b is the risky one: it changes who sees a tender).
