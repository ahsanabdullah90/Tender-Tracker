# Tender Tracker status

The one-page answer to "what is built, what is planned, what is happening now". Every coding agent (Claude, Codex, Cursor, Antigravity) updates this file in the same commit or PR as its change (`AGENTS.md` Â§4). Details live in `docs/12` (changelog) and `docs/14` (backlog).

Last updated: 2026-12-16 (version 1.9.0)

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

- **Fit check unreadable reply (F2-24, merged 2026-12-17, live after a restart):** a cut-off AI reply is logged and retried in smaller pieces instead of pausing the check for 2 hours.
- **Stage folders (merged 2026-12-15, live after a restart):** Ahsan renames `Applied` to `Submitted` in OneDrive; the app already reads either.
- **Fable audit fixes (16 Dec, F-1 to F-12):** batch A (expired test dates, CI dependency audit) merged 2026-12-16, batch B1 (two-PC OneDrive sync made safe) merged 2026-12-16, live after a restart (a second PC can use sync once both PCs run this version); C1 (fewer UI freezes: queued post-scan push, hourly file check) merged 2026-12-16, live after a restart; D7-2 (documents download during a deep scan) merged 2026-12-16, live after a restart; C2 (Firm Vault folder import runs in the background with a cost preview and Cancel) merged 2026-12-16, live after a restart; F2-13 (test for the Claude backup model reading Firm Vault scans, never DeepSeek) merged 2026-12-16; F2-21 (Refresh skips documents the tender already has) merged 2026-12-17, live after a restart; B2 (Vault and proposal files saved relative to the data folder, so a Pull or restore on another PC finds them) merged 2026-12-16, live after a restart (migration v26 rewrites existing rows); rest of batch C later; plan `docs/plans/2026-12-16-fable-audit-fixes.md`.
- **Deeper audits (16 Dec):** D1-D6 done (dates, data safety, capture, speed, AI spend, new screens): 26 more findings, 8 high, now chunks D-1 to D-6 in the fix plan (D-1, "P.M." deadlines and "time not stated", merged 2026-12-16; D-3, generic references and bid security, merged 2026-12-16; M&R rule D3-3 waits for Ahsan's wording; D-7a portal parsers merged 2026-12-16; D7-1 scanned-PDF reading fixed, merged 2026-12-16; D-3b generic references merged 2026-12-16; D-3d narrower M&R rule and D-3c read-only value-filtered list (`npm run report:value-filtered`) merged 2026-12-16); D-7c live-portal fixes (GIZ e-tender list, PID retired, longer retry after a timeout, blocked pages told apart from empty ones, Punjab placeholder titles, KP-TEVTA old files, UNGM links) merged 2026-12-16; F2-14 (`npm run restore:value-filtered`, tenders hidden by the bid-security bug come back; only tender 41 qualified and was restored live 2026-12-16, 347 real small values stay filtered) merged 2026-12-16; F2-18/F2-19 (no-write recheck of all listings under PKR 3M, permanent restore, wording fixes; the recheck found no value over PKR 25M among 45 readable ones) merged 2026-12-17; F2-14c (`--only <id>` restores exactly one named listing; one no-value tender restored live) merged 2026-12-17. Results: `docs/plans/2026-12-16-deep-audits.md`. Until fixed, do not restore a backup without copying `data/dossiers/` aside first.
- **Claude-key note (F2-12, merged 2026-12-16):** Proposal Studio, Gap analysis and the Firm Vault say "needs a Claude key" when none is saved.
- **Bid-folder test (F2-6, merged 2026-12-16):** the flaky "retries its own move" test no longer fails on a busy PC.
- **Today portals card and AI-cap notice (D-6, F2-4, merged 2026-12-16):** the card no longer says "All portals are responding" for never-checked portals; Today says when the daily AI spend limit has paused AI.
- **No spend cap for Claude (F2-25, merged 2026-12-17, live after a restart):** the $3/day limit now applies only to DeepSeek and Gemini; Claude calls are never counted or held back.
- **Tidy-ups (C3, merged 2026-12-16):** checklist no longer skips a fee that only mentions "free", `npm run capture:fixture`, dev server ignores other agents' worktrees, unused exports trimmed. `jszip` is now declared as a devDependency (Ahsan said yes 16 Dec; the test fixture builder uses it, and it was already installed through `mammoth`).
- **Inbox speed (D-4, merged 2026-12-16):** the Inbox list loads lighter rows and fetches the Summary when a tender is opened; search fallback capped, and tenders with an empty reference or description can now be found (merged 2026-12-16).
- **17 Dec matching review** (wide-net chunk 4): calibrate the Inbox cut and drop soft ignore words. Touches live data, needs Ahsan's go.
- **Checks after the next restart:** AKRSP deep scan (closing dates and documents), EPADS duplicate shows once, 2023 KP-TEVTA tenders gone, Today fit card, weekly fit tune-up suggestion.
- **CI on GitHub:** the agent-board order and AI Tools contrast flakes are fixed (merged 2026-12-14); check CI goes green after the next push.
- **Follow-up plan 2 (`docs/plans/2026-12-16-followups.md`):** plans 1 and 3 are done. Open: F2-10 AJK restore of AJKPPRA-6775 and star "exam printing" (needs the app running), F2-11 re-score, F2-22 re-measure on 24 Dec, and the solar keep-words question for Ahsan.
- **Open question:** should hand-made safety backups be exempt from pruning (recommended yes).
- **Approved roadmap** (plans merged into `main` 2026-12-13; see `docs/14`): Phase 0A, Phase 0B, Phase 2, and Phase 1A (Firm Vault bulk import & 5-pillar readiness) merged 2026-12-14; Phase 1B (automated RFP eligibility & JV gate) merged 2026-12-16.

## Now

Who is working on what is live on the agent board: `npm run board -- list`, or the "Agents at work" table on the Notion Tender Tracker page.
