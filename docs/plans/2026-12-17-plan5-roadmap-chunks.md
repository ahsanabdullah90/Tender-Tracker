# Plan 5: Studio, Profiles and Ops roadmap, in chunks

Source: repo `docs/plans/2026-12-17-studio-profiles-and-ops-roadmap.md` (commit 2277889, on the PC's main, not on GitHub yet). Gap review: Planner project file 2026-12-17-plans-gap-review (G-ids). Decisions: `docs/plans/2026-12-17-roadmap-decisions.md`. Queue lines: the Planner's worker queue (project files).

Rules for every chunk: own worktree and board claim; targeted tests while building, one `npm run verify` at the end, `test:visual` + `test:a11y` for UI chunks; docs rows per AGENTS.md section 4; report to the Planner. **H** = heavy (Worker 1, or an Auditor review before merge). **Always-ask** items are named; the Planner approves them (live data: Auditor pass + safety copy first; PC settings, pushes and paid AI also need Ahsan's own word in the worker's thread).

## Gates
- **R-0 Profile data model design** (Approved 2026-12-17 in `docs/plans/2026-12-17-profile-data-model-R0.md`; unblocks `S-3`, `S-4`, `V-1`, `P-1`..). No code. Answers G-1, G-2, G-3: independent rules per profile (no inheritance), `"Also in <profile>"` tag, and independent Opportunities folder path per new profile.
- **R-1 Folder rules investigation** (Done 2026-12-17 — see `docs/plans/2026-12-17-folder-rules-R1.md`). Confirmed `Applied → Submitted` is already renamed on OneDrive and locked the aligned rule: keep the current OneDrive structure untouched for Profile 1; new profiles ask for an independent Opportunities path; `02`–`04` subfolders are lazy and ignored by the DNK update.

## Chunks ready now (no gate)
| Id | What | W | H/N | Main files | Tests | Always-ask |
|---|---|---|---|---|---|---|
| R-2 *(Merged 2026-12-17)* | Sync on launch and close (G-18, G-19). Write a last-changed time on every DB write and into each snapshot. Launch: remote newer and local unchanged since last sync -> Pull. Close: local newer -> Push. Both changed -> do nothing, ask. Exactly 1 sync copy on OneDrive (Ahsan, 17 Dec 08:39: "On Onedrive we need 1. So there is no confusion"). Safeguards: (1) before every Pull, a local safety copy outside OneDrive (kept by the normal backup rules); (2) integrity check (`PRAGMA integrity_check`, tender count > 0) before Push and on the downloaded copy before Pull; refuse a damaged or empty DB; (3) write the temp file outside OneDrive, then rename into place in one step (if the folder is on another drive: copy as `.partial` inside the folder, then rename); (4) a small marker beside the copy: which PC pushed, when, last-changed time, sha256; Push refuses if the marker changed since this PC's last sync (another PC pushed) and asks; (5) OneDrive version history is the last resort, named in the UI help. Replaces the roadmap's "scheduled sync". Safeguards approved by Ahsan 17 Dec 08:40 UTC ("This plan is good. Update it."). | 1 | H | `services/onedriveSync.ts`, `routes/systemSyncRoutes.ts`, `sources/OneDriveSyncSection.tsx`, `src/shared/onedriveSyncTypes.ts`, `runtime/` start/stop hooks, `scripts/tray-app.ps1` close path | `unit/onedrive-sync*`, `api/onedrive-sync-routes*`, `ui/onedrive-sync*` | schema/setting migration on live data; first real Pull/Push |
| BP-1 *(Merged 2026-12-17)* | BPPRA "Documents failing" + D7-12 NIT notice as one chunk (G-17). Save the report as a cached file labelled "Portal notice", not as a client document; mark complete only when BPPRA lists no attachments; real fetch failures still alert. | 2 | N | `scrapers/bppra/`, `src/shared/portalHealth.ts` | `scraper/bppra*`, `unit/portal-health*` | none (code only) |
| ST-1 *(Merged 2026-12-17)* | Storage & logs redesign (W5, G-20): status-first cards, jargon and noisy names behind "Details & maintenance" and "Backup history"; every maintenance action stays reachable. | 3 | N | `sources/DataTab.tsx` and parts under `sources/` | `ui/` DataTab tests, visual + a11y | none |
| R-3a *(Merged 2026-12-17)* | Missed jobs at launch (G-21): on start, run the scan, fit check and daily backup that were due while the app was closed. | 3 | N | `runtime/scheduler.ts`, `runtime/schedulerTasks.ts` | `scraper/scheduler*` | none |
| S-1 *(Merged 2026-12-17)* | Proposal Studio as a top-level screen under Work, below Pipeline: left list of tracked opportunities (stage filter, deadline, draft count), right pane hosts the existing Studio section. No bidder selector yet (S-4). | 3 | N | new `ProposalStudioScreen.tsx`, `studio/`, `AppShell.tsx` nav | `ui/proposal-studio*`, visual + a11y | none |
| S-2 *(Merged 2026-12-17)* | Draft actions: preview in app, Open in Word/Excel, Reveal in folder, Delete draft (G-8: endpoints take a draft id only, never a path; G-10: delete goes to the Recycle Bin, removes the OneDrive copy too, blocked for submitted drafts or files in a Frozen snapshot). | 1 | H | `inbox/ProposalStudioPanels.tsx`, `routes/proposals.routes.ts`, `services/proposal/` | `unit/proposal-studio*`, new api test | new dependency for preview (if any); deleting files |
| R-3b *(Merged 2026-12-17)* | General settings: auto start the app at a time (Windows Task Scheduler, per-user) and auto close the app (not Windows) at a time, waiting up to 15 min for a running scan, sync or backup (G-22). | 3 | N | new General section under `sources/`, `scripts/tray-app.ps1`, `routes/system.routes.ts` | `unit/tray*`, ui test | creating a Windows scheduled task (Ahsan's word on the PC) |
| O-1 *(Merged 2026-12-17)* | Browse... and Open folder for the Opportunities and Sync folders (W4). The server opens only the saved folders, never a path from the request (G-8). | 3 | N | `sources/BidFoldersPanel.tsx`, `sources/OneDriveSyncSection.tsx`, matching routes | `ui/bid-folders*`, `ui/onedrive-sync*` | changing the live folder setting |

## Chunks after a gate
| Id | What | W | H/N | Waits for | Always-ask |
|---|---|---|---|---|---|
| S-3 | 4-subfolder layout, procurement-type naming, version rule (G-9: never overwrite `-WORKING.docx`; regenerate makes v+1), auto-save with fallback to `data/proposals/` copied later when OneDrive is off or this PC has bid folders off (G-7). Fixes .xlsx export together with P4-4's change. | 1 | H | R-0, R-1, S-2 | migration (procurement type); moving live OneDrive folders |
| V-1 | Company role (Primary/Sister/JV), entity type, registrations table with + Add and Other; gate asks "choose your primary company" until set (G-13); legacy columns dropped on a set date (G-16). | 1 | H | R-0 | migration on live data |
| V-2 | Certificate upload per registration, read by Claude; read values shown for Ahsan to confirm before the card is verified (G-14). | 2 | N | V-1 | Claude spend (small, per certificate) |
| V-3 | Expiry warnings on Today and the bid checklist (G-15). | 3 | N | V-1 | none |
| S-4 | Per-opportunity Lead bidder + JV partners and the pre-flight strip; uses the Phase 1B gate; warns, does not block (G-11). | 1 | H | R-0, V-1, S-1 | migration |
| P-1.. | Profiles (2B): chunked from the approved R-0 design. | - | H | R-0 approved | live migration into a first profile |

## Order per worker
- Worker 1: P4-7, P4-4, R-1, R-2, S-2, then S-3/V-1/S-4 once gates open.
- Worker 2: P4-2, P4-5, P4-8, BP-1, then V-2.
- Worker 3: ST-1, R-3a, S-1, R-3b, O-1 (after R-2 merges: same file), V-3; P4-9 runs 18-20 Dec alongside.
- Same-file order: R-2 before O-1 (`OneDriveSyncSection.tsx`); S-1 before P-1 (`AppShell.tsx`); P4-4 before S-2/S-3 (`ProposalStudioPanels.tsx`).
