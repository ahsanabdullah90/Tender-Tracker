# Tender Tracker status

The one-page answer to "what is built, what is planned, what is happening now". Every coding agent (Claude, Codex, Cursor, Antigravity) updates this file in the same commit or PR as its change (`AGENTS.md` Â§4). Details live in `docs/12` (changelog) and `docs/14` (backlog).

Last updated: 2026-12-17 (version 1.9.0)

## Built

- **Scanning:** 21 Pakistani and donor procurement portals (PPRA EPMS, Punjab, Sindh SPPRA, KPPRA, BPPRA, Gilgit, AJK, UNDP, UNGM Pakistan, AKRSP and others), quick and deep scans on a schedule, self-healing links, document download with OCR.
- **Matching:** keyword groups with ignore words, M&R and PKR 25M-or-less exclusions, re-published duplicate merge, long-past deadlines hidden.
- **AI fit check:** every listing scored for fit (daily AI spend ceiling of $3 until Ahsan changes it), 60 goes to Inbox, 40 to Review; learned priority, fit disagreements list, weekly suggested change to the line-of-work text.
- **Screens:** Today (incl. "Finding good fits" card and portal watch), Inbox with Top picks, Track/Pass log, EPADS `#/tenders/Epadtenders` + copy-ref launch links, and optional Pass reason chips/notes, Pipeline with centred tender popup, Alerts (corrigenda to accept, edit or reject; blocked/WAF screenshots skipped), Sources and Settings (landscape form dialogs).
- **Per tender:** 500-word Summary (with consolidated bid security, tender fee, method & registrations), document chat with citations, Proposal Studio (with 1-click export to OneDrive), OneDrive bid folders (five stages, two-way), and Phase 2 live bid checklist & milestones.
- **AI setup:** Claude, DeepSeek and Gemini connections, one AI per feature with backups; firm-private features (proposals, gap analysis, Firm Vault) use Claude only, enforced in AI Tools and the server (D-5, D-5b, merged 2026-12-16).
- **Data safety:** compact rotating backups (with your own uploaded files), restore that keeps newer tenders' folders 14 days and recovers from a crash mid-restore (D-2, merged 2026-12-16), safety copies (`npm run backup:safety`, kept 30 days, at most 5; merged 2026-12-16), weekly OneDrive copy, monthly VACUUM, and OneDrive machine-to-machine snapshot sync (Push/Pull with per-machine DPAPI secret isolation).
- **Agent work board:** every coding agent claims its folders before editing; two agents cannot hold the same files; mirrored to the Notion "Agents at work" table (`docs/11`).

## Planned

- **Priority Learner 2B & 2C (2026-12-17, branch `feat/priority-2b-2c`, awaiting merge):** adds the `"Why ranked here"` priority explanation strip in Inbox Detail Overview (`src/client/components/inbox/DetailOverview.tsx`, `explainPriorityRanking` in `src/shared/priorityModel.ts`) and independent learning of AI `fitScore` (`fitSlope`) plus shrunk `fitSectors` / `fitWorkTypes` affinities in `src/server/domain/priorityLearner.ts` and `src/server/db/repositories/triageDecisionsRepo.ts`.
- **Live track & keyword update (2026-12-17, applied after safety backup):** `Solar & Clean Energy` turned OFF, `School, college & university works` tightened to major capital works, and Education / ECE / TVET / LMS / AI keywords added across the five active education/tech tracks; Profile Tune-up is ready to run in Settings.
- **Follow-up plan 2 (`docs/plans/2026-12-16-followups.md`):** `F2-10` AJK restore of `AJKPPRA-6775` and star `"exam printing"` (needs the app running), `F2-11` / wide-net chunk 4 live re-score (cut-off 60, keep ignore words), and `F2-22` re-measure on 24 Dec.
- **Open decisions & deferred checks:** exempt manual safety backups from pruning (recommended yes), make the GitHub repo private (`F-12`, recommended yes), `punjab_eproc` live subject-text check (portal timed out on 16–17 Dec probes), rename `Applied` → `Submitted` in OneDrive + run first OneDrive sync Push, and check CI green on `main`.

## Now

Who is working on what is live on the agent board: `npm run board -- list`, or the "Agents at work" table on the Notion Tender Tracker page.
